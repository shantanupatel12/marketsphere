import { Router } from 'express';
import { z } from 'zod';
import { query } from '../lib/db.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { parse, uuid } from '../lib/validate.js';
import { STAFF, requireRole, requireStepUp } from '../auth/middleware.js';
import { transfer, reverseTransaction, parseAmount } from '../ledger/engine.js';
import { loadAccountFor } from './accounts.js';

const scaled = (a) => BigInt(a.replace('.', ''));

export function transferRoutes(cfg) {
  const r = Router();
  const stepUp = requireStepUp(cfg);
  const threshold = parseAmount(cfg.stepUpThreshold);

  r.post('/transfers', async (req, res, next) => {
    try {
      // Fail fast: the header is mandatory, so say so before any other check.
      const k = req.get('idempotency-key');
      if (!k || k.length < 8 || k.length > 128) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8 to 128 characters)');
      const body = parse(z.object({
        fromAccountId: uuid, toAccountId: uuid,
        amount: z.union([z.string(), z.number().int()]),
        reference: z.string().trim().max(140).optional(),
      }), req.body);
      const amount = parseAmount(body.amount);

      // Customers may only pay their own wallets or a saved beneficiary.
      if (req.user.role === 'customer') {
        const { rows: dest } = await query('SELECT owner_user_id FROM accounts WHERE id=$1', [body.toAccountId]);
        if (dest[0] && dest[0].owner_user_id !== req.user.id) {
          const { rowCount } = await query('SELECT 1 FROM beneficiaries WHERE owner_user_id=$1 AND account_id=$2', [req.user.id, body.toAccountId]);
          if (!rowCount) throw unprocessable('BENEFICIARY_REQUIRED', 'Add this wallet as a beneficiary before sending money to it');
        }
      }
      // Large transfers need a fresh password check.
      if (scaled(amount) >= scaled(threshold)) await new Promise<void>((ok, no) => stepUp(req, res, (e) => (e ? no(e) : ok())));

      const result = await transfer({
        actor: req.user, fromAccountId: body.fromAccountId, toAccountId: body.toAccountId, amount,
        reference: body.reference, idempotencyKey: req.get('idempotency-key'), requestId: req.id,
      });
      res.status(result.replayed ? 200 : 201).set('Idempotent-Replayed', String(result.replayed)).json({ transaction: result.transaction, replayed: result.replayed, simulated: true });
    } catch (err) { next(err); }
  });

  r.get('/transactions/:id', async (req, res, next) => {
    try {
      const id = parse(uuid, req.params.id);
      const { rows } = await query('SELECT * FROM ledger_transactions WHERE id=$1', [id]);
      const tx = rows[0];
      if (!tx) throw notFound('Transaction');
      if (!STAFF.includes(req.user.role)) {
        await loadAccountFor(req.user, tx.from_account_id).catch(() => loadAccountFor(req.user, tx.to_account_id));
      }
      const { rows: entries } = await query(
        'SELECT id, account_id, direction, amount FROM ledger_entries WHERE transaction_id=$1 ORDER BY id', [id]);
      res.json({ transaction: tx, entries, simulated: true });
    } catch (err) { next(err); }
  });

  r.post('/transactions/:id/reverse', requireRole('finance_admin', 'platform_admin'), stepUp, async (req, res, next) => {
    try {
      const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
      const result = await reverseTransaction({
        actor: req.user, transactionId: parse(uuid, req.params.id), reason: body.reason,
        idempotencyKey: req.get('idempotency-key'), requestId: req.id,
      });
      res.status(result.replayed ? 200 : 201).json({ transaction: result.transaction, reversed: result.reversed, replayed: result.replayed });
    } catch (err) { next(err); }
  });
  return r;
}
