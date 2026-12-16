import { describe, it, expect, afterAll } from 'vitest';
import { getPool, withTx } from '../src/lib/db.js';
import { transfer, reverseTransaction, ledgerHealth, parseAmount } from '../src/ledger/engine.js';
import { makeUser, makeWallet, balanceOf, key, closePool } from './helpers.js';

afterAll(closePool);

async function pair(aFunds = '1000', bFunds = '0') {
  const a = await makeUser(); const b = await makeUser();
  return { a, b, wa: await makeWallet(a, aFunds), wb: await makeWallet(b, bFunds) };
}
const health = () => withTx((c) => ledgerHealth(c));

describe('amount parsing', () => {
  it('normalises valid decimal strings', () => {
    expect(parseAmount('10')).toBe('10.0000');
    expect(parseAmount('0.1')).toBe('0.1000');
    expect(parseAmount(250)).toBe('250.0000');
  });
  it('rejects floats, negatives, zero, too many decimals and junk', () => {
    for (const bad of [0.1, '-5', '0', '0.0000', '1.00001', '1e3', 'abc', '', null, undefined, '1,000']) {
      expect(() => parseAmount(bad), String(bad)).toThrow();
    }
  });
});

describe('transfers', () => {
  it('moves money, writes two balanced entries and keeps the ledger healthy', async () => {
    const { a, wa, wb } = await pair('500');
    const res = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '125.50', idempotencyKey: key() });
    expect(res.transaction.state).toBe('completed');
    expect(await balanceOf(wa.id)).toBe('374.5000');
    expect(await balanceOf(wb.id)).toBe('125.5000');
    const { rows } = await getPool().query('SELECT direction, amount FROM ledger_entries WHERE transaction_id=$1 ORDER BY direction', [res.transaction.id]);
    expect(rows).toEqual([{ direction: 'credit', amount: '125.5000' }, { direction: 'debit', amount: '125.5000' }]);
    expect((await health()).healthy).toBe(true);
  });

  it('refuses insufficient funds and leaves balances untouched', async () => {
    const { a, wa, wb } = await pair('50');
    await expect(transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '50.0001', idempotencyKey: key() }))
      .rejects.toMatchObject({ status: 422, code: 'INSUFFICIENT_FUNDS' });
    expect(await balanceOf(wa.id)).toBe('50.0000');
    expect(await balanceOf(wb.id)).toBe('0.0000');
  });

  it('allows spending the exact balance (boundary)', async () => {
    const { a, wa, wb } = await pair('50');
    await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '50', idempotencyKey: key() });
    expect(await balanceOf(wa.id)).toBe('0.0000');
  });

  it('does not let a customer spend from someone else\'s wallet', async () => {
    const { wa, wb } = await pair('100');
    const intruder = await makeUser();
    await expect(transfer({ actor: intruder, fromAccountId: wa.id, toAccountId: wb.id, amount: '1', idempotencyKey: key() }))
      .rejects.toMatchObject({ status: 404 });
    expect(await balanceOf(wa.id)).toBe('100.0000');
  });

  it('rejects the same source and destination', async () => {
    const { a, wa } = await pair('100');
    await expect(transfer({ actor: a, fromAccountId: wa.id, toAccountId: wa.id, amount: '1', idempotencyKey: key() }))
      .rejects.toMatchObject({ code: 'SAME_ACCOUNT' });
  });

  it('rounding boundary: 4 decimals are exact, no drift after many tiny transfers', async () => {
    const { a, wa, wb } = await pair('1');
    for (let i = 0; i < 10; i++) {
      await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '0.1000', idempotencyKey: key() });
    }
    expect(await balanceOf(wa.id)).toBe('0.0000'); // 10 x 0.1 is exactly 1 with NUMERIC; floats would drift
    expect(await balanceOf(wb.id)).toBe('1.0000');
  });
});

describe('idempotency', () => {
  it('a retried request with the same key does not move money twice', async () => {
    const { a, wa, wb } = await pair('100');
    const k = key();
    const first = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '40', idempotencyKey: k });
    const second = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '40', idempotencyKey: k });
    expect(second.replayed).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(await balanceOf(wa.id)).toBe('60.0000');
  });

  it('refuses the same key with a different body', async () => {
    const { a, wa, wb } = await pair('100');
    const k = key();
    await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '10', idempotencyKey: k });
    await expect(transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '11', idempotencyKey: k }))
      .rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('requires a key', async () => {
    const { a, wa, wb } = await pair('100');
    await expect(transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '1' }))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });

  it('20 parallel requests with ONE key produce exactly one transfer', async () => {
    const { a, wa, wb } = await pair('1000');
    const k = key();
    const results = await Promise.all(Array.from({ length: 20 }, () =>
      transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '10', idempotencyKey: k })));
    expect(new Set(results.map((r) => r.transaction.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await balanceOf(wa.id)).toBe('990.0000');
    expect((await health()).healthy).toBe(true);
  });
});

describe('concurrency', () => {
  it('concurrent transfers cannot overdraw a wallet', async () => {
    const { a, wa, wb } = await pair('100');
    const attempts = await Promise.allSettled(Array.from({ length: 15 }, () =>
      transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '10', idempotencyKey: key() })));
    const ok = attempts.filter((r) => r.status === 'fulfilled').length;
    const failed = attempts.filter((r) => r.status === 'rejected');
    expect(ok).toBe(10); // exactly 100 / 10
    expect(failed).toHaveLength(5);
    expect(failed.every((f) => f.reason.code === 'INSUFFICIENT_FUNDS')).toBe(true);
    expect(await balanceOf(wa.id)).toBe('0.0000');
    expect(await balanceOf(wb.id)).toBe('100.0000');
    expect((await health()).healthy).toBe(true);
  });

  it('opposite-direction transfers between the same two wallets do not deadlock', async () => {
    const { a, b, wa, wb } = await pair('500', '500');
    const jobs: Promise<any>[] = [];
    for (let i = 0; i < 12; i++) {
      jobs.push(transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '5', idempotencyKey: key() }));
      jobs.push(transfer({ actor: b, fromAccountId: wb.id, toAccountId: wa.id, amount: '3', idempotencyKey: key() }));
    }
    const res = await Promise.allSettled(jobs);
    expect(res.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await balanceOf(wa.id)).toBe(String((500 - 12 * 5 + 12 * 3).toFixed(4)));
    expect((await health()).healthy).toBe(true);
  });
});

describe('reversals', () => {
  it('reverses once, restores balances, and refuses a second reversal', async () => {
    const { a, wa, wb } = await pair('200');
    const admin = await makeUser('finance_admin');
    const { transaction } = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '75', idempotencyKey: key() });
    const rev = await reverseTransaction({ actor: admin, transactionId: transaction.id, reason: 'customer request', idempotencyKey: key() });
    expect(rev.transaction.kind).toBe('reversal');
    expect(await balanceOf(wa.id)).toBe('200.0000');
    expect(await balanceOf(wb.id)).toBe('0.0000');
    await expect(reverseTransaction({ actor: admin, transactionId: transaction.id, idempotencyKey: key() }))
      .rejects.toMatchObject({ status: 409, code: 'ALREADY_REVERSED' });
    expect((await health()).healthy).toBe(true);
  });

  it('two concurrent reversals of one transaction: exactly one wins', async () => {
    const { a, wa, wb } = await pair('200');
    const admin = await makeUser('finance_admin');
    const { transaction } = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '60', idempotencyKey: key() });
    const res = await Promise.allSettled([1, 2, 3].map(() =>
      reverseTransaction({ actor: admin, transactionId: transaction.id, idempotencyKey: key() })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await balanceOf(wa.id)).toBe('200.0000');
  });

  it('cannot reverse when the receiver already spent the money', async () => {
    const { a, b, wa, wb } = await pair('100');
    const admin = await makeUser('finance_admin');
    const third = await makeWallet(await makeUser());
    const { transaction } = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '100', idempotencyKey: key() });
    await transfer({ actor: b, fromAccountId: wb.id, toAccountId: third.id, amount: '100', idempotencyKey: key() });
    await expect(reverseTransaction({ actor: admin, transactionId: transaction.id, idempotencyKey: key() }))
      .rejects.toMatchObject({ code: 'REVERSAL_INSUFFICIENT_FUNDS' });
    expect((await health()).healthy).toBe(true);
  });
});

describe('database guarantees (independent of application code)', () => {
  it('ledger entries cannot be updated or deleted', async () => {
    const { a, wa, wb } = await pair('10');
    const { transaction } = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '1', idempotencyKey: key() });
    const pool = getPool();
    await expect(pool.query('UPDATE ledger_entries SET amount = 999 WHERE transaction_id=$1', [transaction.id])).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM ledger_entries WHERE transaction_id=$1', [transaction.id])).rejects.toThrow(/append-only/);
    await expect(pool.query('TRUNCATE ledger_entries')).rejects.toThrow(/append-only/);
  });

  it('an unbalanced transaction cannot be committed', async () => {
    const { wa, wb } = await pair('10');
    await expect(withTx(async (c) => {
      const { rows: [tx] } = await c.query(
        `INSERT INTO ledger_transactions(kind, amount, from_account_id, to_account_id) VALUES ('transfer', 5, $1, $2) RETURNING id`, [wa.id, wb.id]);
      await c.query(`INSERT INTO ledger_entries(transaction_id, account_id, direction, amount) VALUES ($1,$2,'debit',5)`, [tx.id, wa.id]);
    })).rejects.toThrow(/unbalanced/);
  });

  it('a wallet cannot go negative even if application code is bypassed', async () => {
    const { wa } = await pair('10');
    await expect(getPool().query('UPDATE accounts SET balance = -1 WHERE id=$1', [wa.id])).rejects.toThrow(/wallet_non_negative/);
  });

  it('a completed transaction cannot change its amount or jump to an illegal state', async () => {
    const { a, wa, wb } = await pair('10');
    const { transaction } = await transfer({ actor: a, fromAccountId: wa.id, toAccountId: wb.id, amount: '1', idempotencyKey: key() });
    await expect(getPool().query('UPDATE ledger_transactions SET amount = 9 WHERE id=$1', [transaction.id])).rejects.toThrow(/immutable/);
    await expect(getPool().query("UPDATE ledger_transactions SET state='pending' WHERE id=$1", [transaction.id])).rejects.toThrow(/illegal state/);
  });
});
