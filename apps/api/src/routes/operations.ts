import { Router } from 'express';
import { z } from 'zod';
import { query, withTx } from '../lib/db.js';
import { notFound } from '../lib/errors.js';
import { parse, uuid, pagination } from '../lib/validate.js';
import { requireRole } from '../auth/middleware.js';
import { audit, ledgerHealth } from '../ledger/engine.js';

const OPS = ['operations_analyst', 'finance_admin', 'platform_admin'];

export function operationsRoutes() {
  const r = Router();

  r.get('/risk-alerts', requireRole(...OPS), async (req, res, next) => {
    try {
      const { limit, offset } = parse(pagination, req.query);
      const { status } = parse(z.object({ status: z.enum(['open', 'reviewed', 'dismissed']).optional() }), req.query);
      const { rows } = await query(
        `SELECT * FROM risk_alerts WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [status ?? null, limit, offset]);
      res.json({ data: rows, page: { limit, offset }, note: 'Risk scores are decision support, not proof of fraud.' });
    } catch (err) { next(err); }
  });

  r.patch('/risk-alerts/:id', requireRole(...OPS), async (req, res, next) => {
    try {
      const body = parse(z.object({ status: z.enum(['reviewed', 'dismissed']) }), req.body);
      const id = parse(uuid, req.params.id);
      const out = await withTx(async (c) => {
        const { rows } = await c.query('UPDATE risk_alerts SET status=$2 WHERE id=$1 RETURNING *', [id, body.status]);
        if (!rows[0]) throw notFound('Alert');
        await audit(c, { actorId: req.user.id, action: `risk_alert.${body.status}`, entityType: 'risk_alert', entityId: id, requestId: req.id });
        return rows[0];
      });
      res.json({ alert: out });
    } catch (err) { next(err); }
  });

  r.get('/audit-log', requireRole(...OPS), async (req, res, next) => {
    try {
      const { limit, offset } = parse(pagination, req.query);
      const f = parse(z.object({ entityType: z.string().max(40).optional(), entityId: z.string().max(80).optional() }), req.query);
      const { rows } = await query(
        `SELECT id, actor_id, action, entity_type, entity_id, metadata, request_id, created_at FROM audit_log
          WHERE ($1::text IS NULL OR entity_type=$1) AND ($2::text IS NULL OR entity_id=$2)
          ORDER BY id DESC LIMIT $3 OFFSET $4`, [f.entityType ?? null, f.entityId ?? null, limit, offset]);
      res.json({ data: rows, page: { limit, offset } });
    } catch (err) { next(err); }
  });

  // Reconciliation: do the books agree with themselves, and do provider events agree with payments?
  r.get('/admin/ledger-health', requireRole(...OPS), async (_req, res, next) => {
    try {
      const health = await withTx((c) => ledgerHealth(c));
      const { rows: unsettled } = await query(
        `SELECT count(*)::int AS n FROM payment_intents WHERE status='succeeded' AND settlement_state <> 'settled'`);
      const { rows: failed } = await query(`SELECT count(*)::int AS n FROM payment_intents WHERE settlement_state='failed'`);
      res.json({ ...health, succeededButUnsettled: unsettled[0].n, failedSettlements: failed[0].n });
    } catch (err) { next(err); }
  });
  return r;
}
