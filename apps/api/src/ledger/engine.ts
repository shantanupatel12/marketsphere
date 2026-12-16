// The ledger engine. Every movement of money goes through postEntry(), inside one DB transaction.
//
// Concurrency decisions (also written up in docs/assessments/07):
//  * Pessimistic row locks. Both accounts are locked with SELECT ... FOR UPDATE, always in id order,
//    so two transfers that touch the same accounts queue up and can never deadlock each other.
//  * The balance check happens AFTER the lock, so two concurrent debits cannot both pass the check.
//  * The database is the last line of defence: wallets have CHECK (balance >= 0), ledger entries are
//    append-only, and a deferred trigger rejects any transaction whose debits and credits differ.
//  * Idempotency: (user, key) is a primary key. A concurrent duplicate blocks on that index until the
//    first request commits, then returns the stored response instead of moving money twice.
import crypto from 'node:crypto';
import { withTx } from '../lib/db.js';
import { AppError, conflict, forbidden, notFound, unprocessable, badRequest } from '../lib/errors.js';

const AMOUNT_RE = /^\d{1,16}(\.\d{1,4})?$/;
const LARGE_AMOUNT = '100000.0000';

// Accept amounts only as decimal strings or integers. JSON numbers like 0.1 are refused:
// they have already lost precision before we see them.
export function parseAmount(value: any): string {
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !AMOUNT_RE.test(text)) {
    throw badRequest('INVALID_AMOUNT', 'Amount must be a decimal string with at most 4 decimals, e.g. "250.50"');
  }
  const [whole, frac = ''] = text.split('.');
  const normalized = `${BigInt(whole)}.${frac.padEnd(4, '0')}`;
  if (/^0+\.0+$/.test(normalized)) throw badRequest('INVALID_AMOUNT', 'Amount must be greater than zero');
  return normalized;
}

export const hashRequest = (obj) => crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');

export async function audit(client: any, { actorId = null, action, entityType, entityId = null, metadata = {}, requestId = null }: { actorId?: string | null; action: string; entityType: string; entityId?: string | null; metadata?: any; requestId?: string | null }) {
  await client.query(
    `INSERT INTO audit_log(actor_id, action, entity_type, entity_id, metadata, request_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [actorId, action, entityType, entityId, JSON.stringify(metadata), requestId],
  );
}

async function lockAccounts(client: any, ids: string[]): Promise<Map<string, any>> {
  const unique = [...new Set(ids)].sort();
  const { rows } = await client.query(
    'SELECT * FROM accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [unique],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

async function idempotent(client: any, userId: string, key: any, hash: string, run: () => Promise<any>) {
  if (!key || typeof key !== 'string' || key.length < 8 || key.length > 128) {
    throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8 to 128 characters)');
  }
  const ins = await client.query(
    `INSERT INTO idempotency_keys(user_id, key, request_hash) VALUES ($1,$2,$3)
     ON CONFLICT DO NOTHING RETURNING key`,
    [userId, key, hash],
  );
  if (ins.rowCount === 0) {
    const { rows } = await client.query(
      'SELECT request_hash, response FROM idempotency_keys WHERE user_id=$1 AND key=$2',
      [userId, key],
    );
    const existing = rows[0];
    if (existing.request_hash !== hash) {
      throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request');
    }
    if (!existing.response) throw conflict('REQUEST_IN_PROGRESS', 'The original request is still being processed');
    return { ...existing.response, replayed: true };
  }
  const result = await run();
  await client.query(
    'UPDATE idempotency_keys SET response=$3, transaction_id=$4 WHERE user_id=$1 AND key=$2',
    [userId, key, JSON.stringify(result), result.transaction?.id ?? null],
  );
  return { ...result, replayed: false };
}

// The one place where entries are written. Callers must already be inside a transaction.
export async function postEntry(client: any, { kind, fromId, toId, amount, actor, reference = null, reversesId = null,
  paymentIntentId = null, enforceOwner = false, requestId = null }: { kind: string; fromId: string; toId: string; amount: string; actor: any; reference?: string | null; reversesId?: string | null; paymentIntentId?: string | null; enforceOwner?: boolean; requestId?: string | null }) {
  const accounts = await lockAccounts(client, [fromId, toId]);
  const from = accounts.get(fromId);
  const to = accounts.get(toId);
  if (!from || !to) throw notFound('Account');
  if (from.id === to.id) throw badRequest('SAME_ACCOUNT', 'Source and destination must be different accounts');
  if (enforceOwner && actor && from.owner_user_id !== actor.id) {
    // 404 rather than 403: do not reveal that someone else's account id exists.
    throw notFound('Account');
  }
  if (from.status !== 'active' || to.status !== 'active') {
    throw unprocessable('ACCOUNT_NOT_ACTIVE', 'Both accounts must be active');
  }
  if (from.currency !== to.currency) throw unprocessable('CURRENCY_MISMATCH', 'Accounts use different currencies');

  const { rows: ok } = await client.query('SELECT ($1::numeric <= $2::numeric) AS enough', [amount, from.balance]);
  if (from.kind === 'wallet' && !ok[0].enough) {
    throw unprocessable('INSUFFICIENT_FUNDS', 'Insufficient funds in the source wallet');
  }

  let tx;
  try {
    ({ rows: [tx] } = await client.query(
      `INSERT INTO ledger_transactions
         (kind, state, amount, currency, from_account_id, to_account_id, reference,
          reverses_transaction_id, payment_intent_id, created_by)
       VALUES ($1,'completed',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [kind, amount, from.currency, fromId, toId, reference, reversesId, paymentIntentId, actor?.id ?? null],
    ));
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'uq_one_reversal') {
      throw conflict('ALREADY_REVERSED', 'This transaction has already been reversed');
    }
    throw err;
  }
  await client.query(
    `INSERT INTO ledger_entries(transaction_id, account_id, direction, amount, currency)
     VALUES ($1,$2,'debit',$3,$5), ($1,$4,'credit',$3,$5)`,
    [tx.id, fromId, amount, toId, from.currency],
  );
  await client.query('UPDATE accounts SET balance = balance - $2, version = version + 1 WHERE id = $1', [fromId, amount]);
  await client.query('UPDATE accounts SET balance = balance + $2, version = version + 1 WHERE id = $1', [toId, amount]);
  await audit(client, {
    actorId: actor?.id ?? null, action: `ledger.${kind}`, entityType: 'ledger_transaction', entityId: tx.id,
    metadata: { amount, from: fromId, to: toId, reference }, requestId,
  });
  return tx;
}

// Risk rules are decision support, not proof of fraud. They never block a transfer; they raise alerts for review.
async function raiseRiskAlerts(client: any, tx: any) {
  const alerts: [string, string, number][] = [];
  const { rows: big } = await client.query('SELECT ($1::numeric >= $2::numeric) AS large', [tx.amount, LARGE_AMOUNT]);
  if (big[0].large) alerts.push(['large_amount', `Transfer of ${tx.amount} is at or above ${LARGE_AMOUNT}`, 60]);
  const { rows: v } = await client.query(
    `SELECT count(*)::int AS n FROM ledger_transactions
      WHERE from_account_id = $1 AND kind = 'transfer' AND created_at > now() - interval '60 seconds'`,
    [tx.from_account_id],
  );
  if (v[0].n >= 5) alerts.push(['velocity', `${v[0].n} transfers from this account within 60 seconds`, 75]);
  for (const [rule, detail, score] of alerts) {
    const { rowCount } = await client.query(
      `SELECT 1 FROM risk_alerts WHERE account_id=$1 AND rule=$2 AND status='open' AND created_at > now() - interval '5 minutes'`,
      [tx.from_account_id, rule],
    );
    if (rowCount === 0) {
      await client.query('INSERT INTO risk_alerts(account_id, rule, detail, score) VALUES ($1,$2,$3,$4)',
        [tx.from_account_id, rule, detail, score]);
    }
  }
}

const runIn = (client, fn) => (client ? fn(client) : withTx(fn));

export async function transfer({ actor, fromAccountId, toAccountId, amount, idempotencyKey, reference, requestId }: { actor: any; fromAccountId: string; toAccountId: string; amount: string; idempotencyKey?: any; reference?: string; requestId?: string }) {
  const amt = parseAmount(amount);
  const hash = hashRequest({ op: 'transfer', fromAccountId, toAccountId, amt, reference: reference ?? null });
  return withTx((client) => idempotent(client, actor.id, idempotencyKey, hash, async () => {
    const tx = await postEntry(client, {
      kind: 'transfer', fromId: fromAccountId, toId: toAccountId, amount: amt, actor,
      reference, enforceOwner: actor.role === 'customer', requestId,
    });
    await raiseRiskAlerts(client, tx);
    return { transaction: tx };
  }));
}

export async function reverseTransaction({ actor, transactionId, reason, idempotencyKey, requestId, client: outer }: { actor: any; transactionId: string; reason?: string; idempotencyKey?: any; requestId?: string; client?: any }) {
  const hash = hashRequest({ op: 'reverse', transactionId, reason: reason ?? null });
  return runIn(outer, (client) => idempotent(client, actor.id, idempotencyKey, hash, async () => {
    const { rows } = await client.query('SELECT * FROM ledger_transactions WHERE id=$1 FOR UPDATE', [transactionId]);
    const original = rows[0];
    if (!original) throw notFound('Transaction');
    if (original.kind === 'reversal') throw unprocessable('CANNOT_REVERSE_REVERSAL', 'A reversal cannot itself be reversed');
    if (original.state === 'reversed') throw conflict('ALREADY_REVERSED', 'This transaction has already been reversed');
    if (original.state !== 'completed') throw unprocessable('NOT_REVERSIBLE', `A ${original.state} transaction cannot be reversed`);

    let reversal;
    try {
      reversal = await postEntry(client, {
        kind: 'reversal', fromId: original.to_account_id, toId: original.from_account_id, amount: original.amount,
        actor, reference: reason ?? `Reversal of ${original.id}`, reversesId: original.id,
        paymentIntentId: original.payment_intent_id, requestId,
      });
    } catch (err) {
      if (err instanceof AppError && err.code === 'INSUFFICIENT_FUNDS') {
        throw unprocessable('REVERSAL_INSUFFICIENT_FUNDS',
          'The receiving wallet no longer has enough funds to reverse this transaction');
      }
      throw err;
    }
    await client.query("UPDATE ledger_transactions SET state='reversed' WHERE id=$1", [original.id]);
    return { transaction: reversal, reversed: { ...original, state: 'reversed' } };
  }));
}

export async function refundPayment({ actor, paymentIntentId, amount, idempotencyKey, requestId }: { actor: any; paymentIntentId: string; amount: string; idempotencyKey?: any; requestId?: string }) {
  const amt = parseAmount(amount);
  const hash = hashRequest({ op: 'refund', paymentIntentId, amt });
  return withTx((client) => idempotent(client, actor.id, idempotencyKey, hash, async () => {
    const { rows } = await client.query('SELECT * FROM payment_intents WHERE id=$1 FOR UPDATE', [paymentIntentId]);
    const intent = rows[0];
    if (!intent) throw notFound('Payment intent');
    if (!['succeeded', 'partially_refunded'].includes(intent.status)) {
      throw unprocessable('NOT_REFUNDABLE', `A payment in status "${intent.status}" cannot be refunded`);
    }
    const { rows: chk } = await client.query(
      'SELECT ($1::numeric <= ($2::numeric - $3::numeric)) AS ok, ($2::numeric - $3::numeric) AS remaining',
      [amt, intent.amount, intent.refunded_amount],
    );
    if (!chk[0].ok) {
      throw unprocessable('REFUND_EXCEEDS_PAYMENT', `Only ${chk[0].remaining} is still refundable`);
    }
    const { rows: ext } = await client.query("SELECT id FROM accounts WHERE kind='external' AND currency=$1 LIMIT 1", [intent.currency]);
    const tx = await postEntry(client, {
      kind: 'refund', fromId: intent.account_id, toId: ext[0].id, amount: amt, actor,
      reference: `Refund for payment ${intent.provider_ref}`, paymentIntentId: intent.id, requestId,
    });
    const { rows: upd } = await client.query(
      `UPDATE payment_intents SET refunded_amount = refunded_amount + $2,
         status = CASE WHEN refunded_amount + $2 = amount THEN 'refunded' ELSE 'partially_refunded' END
       WHERE id=$1 RETURNING *`,
      [intent.id, amt],
    );
    return { transaction: tx, paymentIntent: upd[0] };
  }));
}

// --- Provider events (simulated payment provider) ---------------------------------------------
// Called by the signed webhook endpoint. Safe to replay: the provider event id is a primary key.
export async function applyProviderEvent(event: any, { requestId }: { requestId?: string } = {}) {
  return withTx(async (client) => {
    const ins = await client.query(
      `INSERT INTO webhook_events(provider_event_id, event_type, payload, outcome)
       VALUES ($1,$2,$3,'applied') ON CONFLICT DO NOTHING RETURNING provider_event_id`,
      [event.id, event.type, JSON.stringify(event)],
    );
    if (ins.rowCount === 0) return { duplicate: true, outcome: 'ignored' };

    const { rows } = await client.query('SELECT * FROM payment_intents WHERE provider_ref=$1 FOR UPDATE', [event.data?.provider_ref]);
    const intent = rows[0];
    const setOutcome = (o) => client.query('UPDATE webhook_events SET outcome=$2 WHERE provider_event_id=$1', [event.id, o]);
    if (!intent) { await setOutcome('ignored'); return { duplicate: false, outcome: 'ignored', reason: 'unknown payment' }; }

    if (event.type === 'payment.succeeded') {
      if (intent.status !== 'requires_payment') { await setOutcome('ignored'); return { duplicate: false, outcome: 'ignored', reason: `payment already ${intent.status}` }; }
      const { rows: ext } = await client.query("SELECT id FROM accounts WHERE kind='external' AND currency=$1 LIMIT 1", [intent.currency]);
      const tx = await postEntry(client, {
        kind: 'deposit', fromId: ext[0].id, toId: intent.account_id, amount: intent.amount, actor: null,
        reference: `Payment ${intent.provider_ref}`, paymentIntentId: intent.id, requestId,
      });
      await client.query("UPDATE payment_intents SET status='succeeded', settlement_state='settled' WHERE id=$1", [intent.id]);
      return { duplicate: false, outcome: 'applied', transaction: tx };
    }

    if (event.type === 'payment.failed') {
      await client.query("UPDATE payment_intents SET status='failed' WHERE id=$1 AND status='requires_payment'", [intent.id]);
      return { duplicate: false, outcome: 'applied' };
    }

    if (event.type === 'settlement.failed') {
      // The provider says the money never arrived. Reverse the deposit; if the customer already spent it,
      // do not drive the wallet negative: raise an alert for operations to investigate.
      const { rows: dep } = await client.query(
        "SELECT * FROM ledger_transactions WHERE payment_intent_id=$1 AND kind='deposit' AND state='completed' FOR UPDATE",
        [intent.id],
      );
      if (!dep[0]) { await setOutcome('ignored'); return { duplicate: false, outcome: 'ignored', reason: 'nothing to reverse' }; }
      await client.query('SAVEPOINT settle');
      try {
        await postEntry(client, {
          kind: 'reversal', fromId: dep[0].to_account_id, toId: dep[0].from_account_id, amount: dep[0].amount,
          actor: null, reference: `Failed settlement for ${intent.provider_ref}`, reversesId: dep[0].id,
          paymentIntentId: intent.id, requestId,
        });
        await client.query("UPDATE ledger_transactions SET state='reversed' WHERE id=$1", [dep[0].id]);
        await client.query("UPDATE payment_intents SET status='failed', settlement_state='failed' WHERE id=$1", [intent.id]);
        return { duplicate: false, outcome: 'applied', reversed: true };
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT settle');
        if (!(err instanceof AppError)) throw err;
        await client.query("UPDATE payment_intents SET settlement_state='failed' WHERE id=$1", [intent.id]);
        await client.query(
          'INSERT INTO risk_alerts(account_id, rule, detail, score) VALUES ($1,$2,$3,$4)',
          [intent.account_id, 'settlement_shortfall',
            `Settlement failed for ${intent.provider_ref} but the funds were already spent (${err.code})`, 90],
        );
        await setOutcome('failed');
        return { duplicate: false, outcome: 'failed', reason: err.code };
      }
    }

    await setOutcome('ignored');
    return { duplicate: false, outcome: 'ignored', reason: 'unsupported event type' };
  });
}

export async function ensureSystemAccounts(client: any, currency = 'INR') {
  for (const [kind, name] of [['external', 'External provider (simulated)'], ['fee', 'Fee income']]) {
    const { rowCount } = await client.query('SELECT 1 FROM accounts WHERE kind=$1 AND currency=$2', [kind, currency]);
    if (!rowCount) await client.query('INSERT INTO accounts(kind, name, currency) VALUES ($1,$2,$3)', [kind, name, currency]);
  }
}

// Invariants used by tests, the incident script and /api/v1/admin/ledger-health.
export async function ledgerHealth(client: any) {
  const { rows: a } = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN direction='debit' THEN amount ELSE -amount END),0)::text AS imbalance FROM ledger_entries`);
  const { rows: b } = await client.query(
    `SELECT count(*)::int AS drifted FROM accounts acc
      WHERE acc.balance <> COALESCE((SELECT SUM(CASE WHEN direction='credit' THEN amount ELSE -amount END)
                                        FROM ledger_entries e WHERE e.account_id = acc.id),0)`);
  const { rows: c } = await client.query(`SELECT COALESCE(SUM(balance),0)::text AS total FROM accounts`);
  return {
    entriesBalanced: Number(a[0].imbalance) === 0,
    totalDebitMinusCredit: a[0].imbalance,
    accountsDriftedFromLedger: b[0].drifted,
    sumOfAllBalances: c[0].total,
    healthy: Number(a[0].imbalance) === 0 && b[0].drifted === 0 && Number(c[0].total) === 0,
  };
}
