import { Router } from 'express';
import { z } from 'zod';
import { query, withTx } from '../lib/db.js';
import { AppError, conflict, forbidden, notFound } from '../lib/errors.js';
import { parse, uuid, pagination } from '../lib/validate.js';
import { STAFF, requireRole, requireStepUp } from '../auth/middleware.js';
import { audit, reverseTransaction } from '../ledger/engine.js';

const NEXT = { open: ['investigating', 'resolved_refund', 'rejected'], investigating: ['resolved_refund', 'rejected'] };

export function disputeRoutes(cfg) {
  const r = Router();
  const stepUp = requireStepUp(cfg);

  r.post('/disputes', requireRole('customer'), async (req, res, next) => {
    try {
      const body = parse(z.object({ transactionId: uuid, reason: z.string().trim().min(5).max(1000) }), req.body);
      const { rows } = await query(
        `SELECT t.* FROM ledger_transactions t
           JOIN accounts a ON a.id IN (t.from_account_id, t.to_account_id)
          WHERE t.id=$1 AND a.owner_user_id=$2 LIMIT 1`, [body.transactionId, req.user.id]);
      if (!rows[0]) throw notFound('Transaction');
      if (rows[0].kind !== 'transfer') throw new AppError(422, 'NOT_DISPUTABLE', 'Only transfers can be disputed');
      const out = await withTx(async (c) => {
        try {
          const { rows: d } = await c.query(
            'INSERT INTO disputes(transaction_id, raised_by, reason) VALUES ($1,$2,$3) RETURNING *',
            [body.transactionId, req.user.id, body.reason]);
          await audit(c, { actorId: req.user.id, action: 'dispute.opened', entityType: 'dispute', entityId: d[0].id, requestId: req.id });
          return d[0];
        } catch (err) {
          if (err.code === '23505') throw conflict('DISPUTE_ALREADY_OPEN', 'There is already an open dispute for this transaction');
          throw err;
        }
      });
      res.status(201).json({ dispute: out });
    } catch (err) { next(err); }
  });

  r.get('/disputes', async (req, res, next) => {
    try {
      const { limit, offset } = parse(pagination, req.query);
      const staff = STAFF.includes(req.user.role);
      const { rows } = await query(
        `SELECT * FROM disputes WHERE ($1 OR raised_by=$2) ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
        [staff, req.user.id, limit, offset]);
      res.json({ data: rows, page: { limit, offset } });
    } catch (err) { next(err); }
  });

  r.patch('/disputes/:id', requireRole(...STAFF.filter((s) => s !== 'operations_analyst')), async (req, res, next) => {
    try {
      const body = parse(z.object({
        status: z.enum(['investigating', 'resolved_refund', 'rejected']),
        note: z.string().trim().min(3).max(1000).optional(),
      }), req.body);
      const id = parse(uuid, req.params.id);
      const deciding = body.status !== 'investigating';
      if (deciding && !['finance_admin', 'platform_admin'].includes(req.user.role)) {
        throw forbidden('Only finance administrators can resolve or reject a dispute', 'ROLE_NOT_ALLOWED');
      }
      if (body.status === 'resolved_refund') await new Promise<void>((ok, no) => stepUp(req, res, (e) => (e ? no(e) : ok())));

      const out = await withTx(async (c) => {
        const { rows } = await c.query('SELECT * FROM disputes WHERE id=$1 FOR UPDATE', [id]);
        const d = rows[0];
        if (!d) throw notFound('Dispute');
        if (!NEXT[d.status]?.includes(body.status)) {
          throw conflict('INVALID_TRANSITION', `A dispute that is "${d.status}" cannot move to "${body.status}"`);
        }
        if (body.status === 'resolved_refund') {
          // Reversal and dispute update commit together or not at all.
          await reverseTransaction({
            actor: req.user, transactionId: d.transaction_id, reason: `Dispute ${d.id} resolved in customer's favour`,
            idempotencyKey: `dispute-${d.id}`, requestId: req.id, client: c,
          });
        }
        const { rows: u } = await c.query(
          `UPDATE disputes SET status=$2, resolution_note=COALESCE($3, resolution_note),
             resolved_by = CASE WHEN $2 = 'investigating' THEN resolved_by ELSE $4 END, updated_at=now()
           WHERE id=$1 RETURNING *`, [id, body.status, body.note ?? null, req.user.id]);
        await audit(c, { actorId: req.user.id, action: `dispute.${body.status}`, entityType: 'dispute', entityId: id, requestId: req.id });
        return u[0];
      });
      res.json({ dispute: out });
    } catch (err) { next(err); }
  });
  return r;
}
