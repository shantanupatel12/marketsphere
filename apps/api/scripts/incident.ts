// Incident drill: runs real failure scenarios against the engine and prints evidence.
// Run on a disposable/dev database:  npm run incident
// Exit code is non-zero if ANY invariant breaks, so CI can run it too.
import crypto from 'node:crypto';
import { getPool, closePool, withTx } from '../src/lib/db.js';
import { hashPassword } from '../src/lib/password.js';
import { ensureSystemAccounts, postEntry, transfer, reverseTransaction, applyProviderEvent, ledgerHealth } from '../src/ledger/engine.js';
import { migrate } from './migrate.js';

const results: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`); };
const rid = () => crypto.randomUUID();

async function user(label) {
  const email = `incident-${label}-${rid()}@example.test`;
  const { rows } = await getPool().query("INSERT INTO users(email, full_name, password_hash) VALUES ($1,$2,$3) RETURNING id, role", [email, label, hashPassword('incident-drill-password')]);
  const w = await getPool().query("INSERT INTO accounts(owner_user_id, kind, name) VALUES ($1,'wallet','Main wallet') RETURNING id", [rows[0].id]);
  return { actor: { id: rows[0].id, role: 'customer' }, wallet: w.rows[0].id };
}
const bal = async (id) => (await getPool().query('SELECT balance::text AS b FROM accounts WHERE id=$1', [id])).rows[0].b;
const health = () => withTx((c) => ledgerHealth(c));

try {
  await migrate();
  await withTx((c) => ensureSystemAccounts(c));
  const ext = (await getPool().query("SELECT id FROM accounts WHERE kind='external' AND currency='INR'")).rows[0].id;
  console.log('=== FinCore incident drill (simulated money, local database) ===\n');

  // 1. Concurrent overspend: 25 parallel transfers of 10 from a wallet holding 100.
  const a = await user('payer'); const b = await user('payee');
  await withTx((c) => postEntry(c, { kind: 'deposit', fromId: ext, toId: a.wallet, amount: '100.0000', actor: null, reference: 'drill funding' }));
  const out = await Promise.allSettled(Array.from({ length: 25 }, () =>
    transfer({ actor: a.actor, fromAccountId: a.wallet, toAccountId: b.wallet, amount: '10.0000', idempotencyKey: `drill-${rid()}` })));
  const ok = out.filter((r) => r.status === 'fulfilled').length;
  check('1. 25 parallel transfers of 10 from a balance of 100: exactly 10 succeed', ok === 10, `${ok} succeeded, ${25 - ok} rejected`);
  check('1. payer balance is 0 and never negative', (await bal(a.wallet)) === '0.0000', `payer=${await bal(a.wallet)} payee=${await bal(b.wallet)}`);

  // 2. Duplicate webhook delivery: same event 12 times, concurrently.
  const c1 = await user('card');
  const ref = `pi_drill_${rid().slice(0, 8)}`;
  await getPool().query("INSERT INTO payment_intents(account_id, created_by, amount, provider_ref) VALUES ($1,$2,'250.0000',$3)", [c1.wallet, c1.actor.id, ref]);
  const ev = { id: `evt_${rid()}`, type: 'payment.succeeded', data: { provider_ref: ref } };
  const dup = await Promise.all(Array.from({ length: 12 }, () => applyProviderEvent(ev)));
  check('2. same webhook delivered 12 times credits exactly once', (await bal(c1.wallet)) === '250.0000' && dup.filter((d) => !d.duplicate).length === 1, `balance=${await bal(c1.wallet)}`);

  // 3. Settlement fails AFTER the customer spent the money.
  await transfer({ actor: c1.actor, fromAccountId: c1.wallet, toAccountId: b.wallet, amount: '250.0000', idempotencyKey: `drill-${rid()}` });
  const failEv = await applyProviderEvent({ id: `evt_${rid()}`, type: 'settlement.failed', data: { provider_ref: ref } });
  const alert = await getPool().query("SELECT count(*)::int AS n FROM risk_alerts WHERE account_id=$1 AND rule='settlement_shortfall'", [c1.wallet]);
  check('3. failed settlement after spending: wallet is NOT pushed negative, alert raised for humans', (await bal(c1.wallet)) === '0.0000' && alert.rows[0].n === 1, `outcome=${failEv.outcome}`);

  // 4. Reversal of a wrongly sent transfer, and the double reversal attempt.
  const d = await user('wrong-recipient'); const e = await user('wrong-sender');
  await withTx((cl) => postEntry(cl, { kind: 'deposit', fromId: ext, toId: d.wallet, amount: '80.0000', actor: null, reference: 'drill funding' }));
  const t = await transfer({ actor: d.actor, fromAccountId: d.wallet, toAccountId: e.wallet, amount: '80.0000', idempotencyKey: `drill-${rid()}` });
  const staff = { id: d.actor.id, role: 'finance_admin' };
  await reverseTransaction({ actor: staff, transactionId: t.transaction.id, reason: 'drill: wrong recipient', idempotencyKey: `drill-${rid()}` });
  const second = await reverseTransaction({ actor: staff, transactionId: t.transaction.id, reason: 'drill: again', idempotencyKey: `drill-${rid()}` }).then(() => 'allowed', () => 'blocked');
  check('4. reversal restores the money; a second reversal is blocked', (await bal(d.wallet)) === '80.0000' && second === 'blocked', `restored=${await bal(d.wallet)}, second=${second}`);

  // 5. History cannot be edited or deleted, even by a direct SQL attempt.
  const tamper = (sql) => getPool().query(sql).then(() => 'allowed', () => 'blocked');
  const upd = await tamper("UPDATE ledger_entries SET amount = amount + 1");
  const del = await tamper("DELETE FROM ledger_entries");
  check('5. UPDATE and DELETE on ledger entries are rejected by the database', upd === 'blocked' && del === 'blocked', `update=${upd}, delete=${del}`);

  // 6. Global invariants.
  const h = await health();
  check('6. total debits equal total credits, and no account balance has drifted from its entries', h.healthy === true, JSON.stringify(h));
} catch (err) {
  console.error('Drill crashed:', err);
  results.push({ name: 'drill crashed', ok: false });
} finally {
  await closePool();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
