import { Router } from 'express';
import { z } from 'zod';
import { query } from '../lib/db.js';
import { notFound, conflict } from '../lib/errors.js';
import { parse, uuid, pagination } from '../lib/validate.js';
import { STAFF, requireRole } from '../auth/middleware.js';
import { audit } from '../ledger/engine.js';
import { withTx } from '../lib/db.js';

export async function loadAccountFor(user, id) {
  const { rows } = await query('SELECT * FROM accounts WHERE id=$1', [id]);
  const acc = rows[0];
  // Customers only ever see their own accounts; others look like they do not exist.
  if (!acc || (!STAFF.includes(user.role) && acc.owner_user_id !== user.id)) throw notFound('Account');
  return acc;
}

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function accountRoutes() {
  const r = Router();

  r.get('/accounts', async (req, res, next) => {
    try {
      const { limit, offset } = parse(pagination, req.query);
      const staff = STAFF.includes(req.user.role);
      const { rows } = await query(
        `SELECT id, owner_user_id, kind, name, currency, status, balance, created_at FROM accounts
          WHERE ($1 OR owner_user_id = $2) AND ($1 OR kind = 'wallet') ORDER BY created_at, id LIMIT $3 OFFSET $4`,
        [staff, req.user.id, limit, offset]);
      res.json({ data: rows, page: { limit, offset }, simulated: true });
    } catch (err) { next(err); }
  });

  r.post('/accounts', async (req, res, next) => {
    try {
      const { name } = parse(z.object({ name: z.string().trim().min(1).max(60).default('Extra wallet') }), req.body ?? {});
      const acc = await withTx(async (c) => {
        const { rows: cnt } = await c.query("SELECT count(*)::int n FROM accounts WHERE owner_user_id=$1 AND kind='wallet'", [req.user.id]);
        if (cnt[0].n >= 5) throw conflict('WALLET_LIMIT', 'You can have at most 5 wallets');
        const { rows } = await c.query("INSERT INTO accounts(owner_user_id, kind, name) VALUES ($1,'wallet',$2) RETURNING *", [req.user.id, name]);
        await audit(c, { actorId: req.user.id, action: 'account.created', entityType: 'account', entityId: rows[0].id, requestId: req.id });
        return rows[0];
      });
      res.status(201).json({ account: acc, simulated: true });
    } catch (err) { next(err); }
  });

  r.get('/accounts/:id', async (req, res, next) => {
    try { res.json({ account: await loadAccountFor(req.user, parse(uuid, req.params.id)), simulated: true }); } catch (err) { next(err); }
  });

  r.patch('/accounts/:id/status', requireRole('platform_admin', 'finance_admin'), async (req, res, next) => {
    try {
      const { status } = parse(z.object({ status: z.enum(['active', 'frozen']) }), req.body);
      const id = parse(uuid, req.params.id);
      const out = await withTx(async (c) => {
        const { rows } = await c.query("UPDATE accounts SET status=$2 WHERE id=$1 AND kind='wallet' RETURNING *", [id, status]);
        if (!rows[0]) throw notFound('Account');
        await audit(c, { actorId: req.user.id, action: `account.${status}`, entityType: 'account', entityId: id, requestId: req.id });
        return rows[0];
      });
      res.json({ account: out });
    } catch (err) { next(err); }
  });

  r.get('/accounts/:id/transactions', async (req, res, next) => {
    try {
      const acc = await loadAccountFor(req.user, parse(uuid, req.params.id));
      const { limit, offset } = parse(pagination, req.query);
      const { rows } = await query(
        `SELECT id, kind, state, amount, currency, from_account_id, to_account_id, reference, created_at,
                CASE WHEN to_account_id = $1 THEN 'in' ELSE 'out' END AS direction
           FROM ledger_transactions WHERE from_account_id=$1 OR to_account_id=$1
          ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [acc.id, limit, offset]);
      res.json({ data: rows, page: { limit, offset }, simulated: true });
    } catch (err) { next(err); }
  });

  // Statement with opening balance, running balance and closing balance. JSON or CSV.
  r.get('/accounts/:id/statement', async (req, res, next) => {
    try {
      const acc = await loadAccountFor(req.user, parse(uuid, req.params.id));
      const q = parse(z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        format: z.enum(['json', 'csv']).default('json'),
      }), req.query);
      const { rows: open } = await query(
        `SELECT COALESCE(SUM(CASE WHEN direction='credit' THEN amount ELSE -amount END),0)::text AS opening
           FROM ledger_entries WHERE account_id=$1 AND created_at < $2::date`, [acc.id, q.from]);
      const { rows: lines } = await query(
        `SELECT e.id, e.created_at, t.kind, t.reference, e.direction, e.amount::text,
                ($3::numeric + SUM(CASE WHEN e.direction='credit' THEN e.amount ELSE -e.amount END)
                   OVER (ORDER BY e.id))::text AS running_balance
           FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
          WHERE e.account_id=$1 AND e.created_at >= $2::date AND e.created_at < ($4::date + 1)
          ORDER BY e.id`, [acc.id, q.from, open[0].opening, q.to]);
      const closing = lines.length ? lines[lines.length - 1].running_balance : open[0].opening;
      if (q.format === 'csv') {
        const head = 'date,type,reference,direction,amount,running_balance\n';
        const body = lines.map((l) => [l.created_at.toISOString(), l.kind, l.reference, l.direction, l.amount, l.running_balance].map(csvCell).join(',')).join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="statement-${acc.id}.csv"`);
        return res.send(head + body + '\n');
      }
      res.json({ account: { id: acc.id, currency: acc.currency }, period: q, openingBalance: open[0].opening,
        closingBalance: closing, lines, simulated: true });
    } catch (err) { next(err); }
  });

  r.get('/beneficiaries', async (req, res, next) => {
    try {
      const { rows } = await query(
        'SELECT id, account_id, nickname, created_at FROM beneficiaries WHERE owner_user_id=$1 ORDER BY created_at', [req.user.id]);
      res.json({ data: rows });
    } catch (err) { next(err); }
  });

  r.post('/beneficiaries', async (req, res, next) => {
    try {
      const body = parse(z.object({ accountId: uuid, nickname: z.string().trim().min(1).max(80) }), req.body);
      const { rows: acc } = await query("SELECT id, owner_user_id FROM accounts WHERE id=$1 AND kind='wallet'", [body.accountId]);
      if (!acc[0]) throw notFound('Account');
      if (acc[0].owner_user_id === req.user.id) throw conflict('OWN_ACCOUNT', 'That is already your own wallet');
      const out = await withTx(async (c) => {
        try {
          const { rows } = await c.query(
            'INSERT INTO beneficiaries(owner_user_id, account_id, nickname) VALUES ($1,$2,$3) RETURNING *',
            [req.user.id, body.accountId, body.nickname]);
          await audit(c, { actorId: req.user.id, action: 'beneficiary.added', entityType: 'beneficiary', entityId: rows[0].id, requestId: req.id });
          return rows[0];
        } catch (err) {
          if (err.code === '23505') throw conflict('BENEFICIARY_EXISTS', 'This beneficiary is already saved');
          throw err;
        }
      });
      res.status(201).json({ beneficiary: out });
    } catch (err) { next(err); }
  });

  r.delete('/beneficiaries/:id', async (req, res, next) => {
    try {
      const { rowCount } = await query('DELETE FROM beneficiaries WHERE id=$1 AND owner_user_id=$2', [parse(uuid, req.params.id), req.user.id]);
      if (!rowCount) throw notFound('Beneficiary');
      res.status(204).end();
    } catch (err) { next(err); }
  });
  return r;
}
