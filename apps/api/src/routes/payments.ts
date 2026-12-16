import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { query, withTx } from '../lib/db.js';
import { AppError, notFound } from '../lib/errors.js';
import { parse, uuid } from '../lib/validate.js';
import { requireRole } from '../auth/middleware.js';
import { applyProviderEvent, parseAmount, refundPayment, audit } from '../ledger/engine.js';
import { sign, verify } from '../lib/webhook.js';
import { loadAccountFor } from './accounts.js';
import { metrics } from '../lib/metrics.js';

const eventSchema = z.object({
  id: z.string().min(6).max(100),
  type: z.enum(['payment.succeeded', 'payment.failed', 'settlement.failed']),
  data: z.object({ provider_ref: z.string().min(6).max(100) }),
});

// Mounted BEFORE express.json(): the signature is computed over the exact raw bytes we received.
export function webhookRoutes(cfg) {
  const r = Router();
  r.post('/webhooks/provider', express.raw({ type: '*/*', limit: '100kb' }), async (req, res, next) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      const check = verify(raw, req.get('x-provider-signature'), cfg.webhookSecret);
      if (!check.ok) {
        metrics.inc('webhook_rejected_total', { reason: check.reason });
        throw new AppError(401, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook signature could not be verified');
      }
      let parsed;
      try { parsed = JSON.parse(raw); } catch { throw new AppError(400, 'INVALID_JSON', 'Body is not valid JSON'); }
      const event = parse(eventSchema, parsed);
      const result = await applyProviderEvent(event, { requestId: req.id });
      metrics.inc('webhook_events_total', { outcome: result.duplicate ? 'duplicate' : result.outcome });
      res.status(200).json({ received: true, duplicate: result.duplicate, outcome: result.outcome });
    } catch (err) { next(err); }
  });
  return r;
}

export function paymentRoutes(cfg) {
  const r = Router();

  r.post('/payment-intents', async (req, res, next) => {
    try {
      const body = parse(z.object({ accountId: uuid, amount: z.union([z.string(), z.number().int()]) }), req.body);
      const amount = parseAmount(body.amount);
      const acc = await loadAccountFor(req.user, body.accountId);
      if (acc.kind !== 'wallet') throw new AppError(422, 'NOT_A_WALLET', 'Payments can only be added to a wallet');
      const intent = await withTx(async (c) => {
        const { rows } = await c.query(
          `INSERT INTO payment_intents(account_id, created_by, amount, currency, provider_ref)
           VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [acc.id, req.user.id, amount, acc.currency, `pi_sim_${crypto.randomBytes(10).toString('hex')}`]);
        await audit(c, { actorId: req.user.id, action: 'payment_intent.created', entityType: 'payment_intent', entityId: rows[0].id, requestId: req.id });
        return rows[0];
      });
      res.status(201).json({ paymentIntent: intent, simulated: true });
    } catch (err) { next(err); }
  });

  r.get('/payment-intents/:id', async (req, res, next) => {
    try {
      const { rows } = await query('SELECT * FROM payment_intents WHERE id=$1', [parse(uuid, req.params.id)]);
      if (!rows[0]) throw notFound('Payment intent');
      await loadAccountFor(req.user, rows[0].account_id);
      res.json({ paymentIntent: rows[0] });
    } catch (err) { next(err); }
  });

  r.post('/payment-intents/:id/refunds', requireRole('support_agent', 'finance_admin', 'platform_admin'), async (req, res, next) => {
    try {
      const body = parse(z.object({ amount: z.union([z.string(), z.number().int()]) }), req.body);
      const result = await refundPayment({
        actor: req.user, paymentIntentId: parse(uuid, req.params.id), amount: body.amount,
        idempotencyKey: req.get('idempotency-key'), requestId: req.id,
      });
      res.status(result.replayed ? 200 : 201).json({ transaction: result.transaction, paymentIntent: result.paymentIntent, replayed: result.replayed });
    } catch (err) { next(err); }
  });

  // Sandbox only: plays the part of the payment provider, signing the event with the real secret and
  // then pushing it through the same verification and handler as a real webhook. Pass eventId to replay.
  if (cfg.env !== 'production' || cfg.allowSimulator) {
    r.post('/dev/payment-intents/:id/simulate', async (req, res, next) => {
      try {
        const body = parse(z.object({
          event: z.enum(['payment.succeeded', 'payment.failed', 'settlement.failed']),
          eventId: z.string().min(6).max(100).optional(),
        }), req.body);
        const { rows } = await query('SELECT * FROM payment_intents WHERE id=$1', [parse(uuid, req.params.id)]);
        if (!rows[0]) throw notFound('Payment intent');
        await loadAccountFor(req.user, rows[0].account_id);
        const payload = JSON.stringify({
          id: body.eventId || `evt_sim_${crypto.randomBytes(8).toString('hex')}`,
          type: body.event, data: { provider_ref: rows[0].provider_ref },
        });
        const header = sign(payload, cfg.webhookSecret);
        if (!verify(payload, header, cfg.webhookSecret).ok) throw new AppError(500, 'INTERNAL', 'Simulation failed');
        const result = await applyProviderEvent(JSON.parse(payload), { requestId: req.id });
        res.json({ simulated: true, eventId: JSON.parse(payload).id, ...result });
      } catch (err) { next(err); }
    });
  }
  return r;
}
