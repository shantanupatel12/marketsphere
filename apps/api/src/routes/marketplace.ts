import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { query, withTx } from '../lib/db.js';
import { AppError, notFound } from '../lib/errors.js';
import { parse, uuid } from '../lib/validate.js';
import { requireRole } from '../auth/middleware.js';
import { log } from '../lib/logger.js';
import { sign, verify } from '../lib/webhook.js';
import {
  applyPaymentEvent,
  applyPaymentEventTx,
  checkout,
  checkoutCart,
  createRefund,
  loadOwnedSeller,
  releaseExpiredReservations,
  releaseReservation,
} from '../marketplace/service.js';

const money = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/);
const paymentEventSchema = z.object({
  id: z.string().min(6).max(100),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({ provider_ref: z.string().min(6).max(100) }),
});

export function marketplaceWebhookRoutes(cfg) {
  const router = Router();
  router.post('/webhooks/mock-payment', express.raw({ type: '*/*', limit: '100kb' }), async (req, res, next) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      if (!verify(raw, req.get('x-provider-signature'), cfg.webhookSecret).ok) {
        throw new AppError(401, 'WEBHOOK_SIGNATURE_INVALID', 'Webhook signature could not be verified');
      }
      let payload;
      try { payload = JSON.parse(raw); } catch { throw new AppError(400, 'INVALID_JSON', 'Body is not valid JSON'); }
      const event = parse(paymentEventSchema, payload);
      res.json({ received: true, ...await applyPaymentEvent(event) });
    } catch (error) { next(error); }
  });
  return router;
}

export function marketplacePublicRoutes(cfg: { analyticsUrl?: string; analyticsServiceKey?: string } = {}) {
  const router = Router();
  router.get('/recommendations', async (req, res, next) => {
    try {
      const filters = parse(z.object({
        history: z.string().max(4000).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(12),
      }), req.query);
      const history = filters.history ? parse(z.array(uuid).max(100), filters.history.split(',')) : [];
      const { rows } = await query(
        `WITH candidates AS (
           SELECT DISTINCT ON (p.id) p.id, p.name, p.description, p.category, p.seller_id,
                  s.id AS sku_id, s.sku_code, s.price, s.currency, i.available_quantity,
                  COALESCE((SELECT sum(oi.quantity) FROM order_items oi WHERE oi.sku_id=s.id),0)::int AS popularity,
                  p.created_at
             FROM products p JOIN sellers seller ON seller.id=p.seller_id
             JOIN skus s ON s.product_id=p.id
             JOIN inventory i ON i.sku_id=s.id
            WHERE p.status='active' AND seller.status='active' AND i.available_quantity > 0
            ORDER BY p.id, popularity DESC, s.price ASC
         )
         SELECT id, name, description, category, seller_id, sku_id, sku_code, price, currency,
                available_quantity, popularity
           FROM candidates ORDER BY popularity DESC, created_at DESC LIMIT $1`,
        [Math.max(filters.limit, history.length)],
      );
      let products = rows;
      let source = 'popular-fallback';
      let reason = 'popular products';
      if (cfg.analyticsUrl) {
        try {
          const response = await fetch(`${cfg.analyticsUrl.replace(/\/$/, '')}/v1/recommendations`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(cfg.analyticsServiceKey ? { 'X-Service-Key': cfg.analyticsServiceKey } : {}),
            },
            body: JSON.stringify({
              products: rows.map(({ id, category, popularity }) => ({ id, category, popularity })),
              history,
              limit: filters.limit,
            }),
            signal: AbortSignal.timeout(1500),
          });
          if (!response.ok) throw new Error('Recommendation service returned a non-success status');
          const recommendation = z.object({
            productIds: z.array(z.string()),
            reason: z.string().optional(),
          }).parse(await response.json());
          const byId = new Map(rows.map((product) => [product.id, product]));
          products = recommendation.productIds.map((id) => byId.get(id)).filter(Boolean);
          source = 'recommendation-service';
          reason = typeof recommendation.reason === 'string' ? recommendation.reason : 'recommended products';
        } catch (error) {
          log('warn', 'recommendation service unavailable; using popular products', {
            name: error instanceof Error ? error.name : 'Error',
          });
        }
      }
      res.json({ products: products.slice(0, filters.limit), source, reason });
    } catch (error) { next(error); }
  });

  router.get('/products', async (req, res, next) => {
    try {
      const filters = parse(z.object({
        q: z.string().trim().max(120).optional(),
        category: z.string().trim().max(80).optional(),
        sort: z.enum(['newest', 'price_asc', 'price_desc']).default('newest'),
        limit: z.coerce.number().int().min(1).max(100).default(24),
        offset: z.coerce.number().int().min(0).max(100000).default(0),
      }), req.query);
      const { rows } = await query(
        `SELECT p.id, p.name, p.description, p.category, p.seller_id, s.id AS sku_id,
                s.sku_code, s.price, s.currency, i.available_quantity
           FROM products p JOIN sellers seller ON seller.id=p.seller_id
           JOIN skus s ON s.product_id=p.id
           JOIN inventory i ON i.sku_id=s.id
           WHERE p.status='active' AND seller.status='active' AND i.available_quantity > 0
            AND ($1::text IS NULL OR p.name ILIKE '%' || $1 || '%' OR p.description ILIKE '%' || $1 || '%')
            AND ($2::text IS NULL OR p.category=$2)
          ORDER BY CASE WHEN $3='price_asc' THEN s.price END ASC NULLS LAST,
                   CASE WHEN $3='price_desc' THEN s.price END DESC NULLS LAST,
                   p.created_at DESC
          LIMIT $4 OFFSET $5`,
        [filters.q || null, filters.category || null, filters.sort, filters.limit, filters.offset],
      );
      const count = await query(
        `SELECT count(*)::int AS total FROM products p
          WHERE p.status='active' AND EXISTS (SELECT 1 FROM sellers seller WHERE seller.id=p.seller_id AND seller.status='active')
            AND EXISTS (
            SELECT 1 FROM skus s JOIN inventory i ON i.sku_id=s.id
             WHERE s.product_id=p.id AND i.available_quantity>0)
            AND ($1::text IS NULL OR p.name ILIKE '%' || $1 || '%' OR p.description ILIKE '%' || $1 || '%')
            AND ($2::text IS NULL OR p.category=$2)`,
        [filters.q || null, filters.category || null],
      );
      res.json({ products: rows, page: { limit: filters.limit, offset: filters.offset, total: count.rows[0].total } });
    } catch (error) { next(error); }
  });

  router.get('/products/:productId', async (req, res, next) => {
    try {
      const productId = parse(uuid, req.params.productId);
      const productResult = await query(
        `SELECT p.*, seller.business_name AS seller_name FROM products p
           JOIN sellers seller ON seller.id=p.seller_id
          WHERE p.id=$1 AND p.status='active' AND seller.status='active'`,
        [productId],
      );
      if (!productResult.rows[0]) throw notFound('Product');
      const [variants, reviews] = await Promise.all([
        query(
          `SELECT s.id, s.sku_code, s.attributes, s.price, s.currency, i.available_quantity
             FROM skus s JOIN inventory i ON i.sku_id=s.id WHERE s.product_id=$1 ORDER BY s.created_at`,
          [productId],
        ),
        query(
          `SELECT r.id, r.rating, r.body, r.created_at, u.full_name AS reviewer
             FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.product_id=$1
            ORDER BY r.created_at DESC LIMIT 50`,
          [productId],
        ),
      ]);
      res.json({ product: productResult.rows[0], variants: variants.rows, reviews: reviews.rows });
    } catch (error) { next(error); }
  });
  return router;
}

export function marketplaceRoutes(cfg) {
  const router = Router();

  router.get('/sellers', requireRole('seller'), async (req, res, next) => {
    try {
      const { rows } = await query('SELECT * FROM sellers WHERE user_id=$1 ORDER BY created_at', [req.user.id]);
      res.json({ sellers: rows });
    } catch (error) { next(error); }
  });

  router.post('/sellers', requireRole('seller'), async (req, res, next) => {
    try {
      const body = parse(z.object({ businessName: z.string().trim().min(1).max(160) }), req.body);
      const { rows } = await query(
        'INSERT INTO sellers(user_id, business_name) VALUES ($1,$2) RETURNING *',
        [req.user.id, body.businessName],
      );
      res.status(201).json({ seller: rows[0] });
    } catch (error) { next(error); }
  });

  router.get('/sellers/:sellerId/products', requireRole('seller'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      await loadOwnedSeller(req.user.id, sellerId);
      const { rows } = await query(
        `SELECT p.*, s.id AS sku_id, s.sku_code, s.price, s.currency, i.available_quantity
           FROM products p JOIN skus s ON s.product_id=p.id
           JOIN inventory i ON i.sku_id=s.id
          WHERE p.seller_id=$1 ORDER BY p.created_at DESC`,
        [sellerId],
      );
      res.json({ products: rows });
    } catch (error) { next(error); }
  });

  router.post('/sellers/:sellerId/products', requireRole('seller'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      const body = parse(z.object({
        name: z.string().trim().min(1).max(200),
        description: z.string().max(5000).default(''),
        category: z.string().trim().min(1).max(80).default('general'),
        skuCode: z.string().trim().min(2).max(80),
        price: money,
        quantity: z.number().int().min(0).max(100000),
      }), req.body);
      await loadOwnedSeller(req.user.id, sellerId);
      const product = await withTx(async (client) => {
        const inserted = await client.query(
          `INSERT INTO products(seller_id, name, description, category)
           VALUES ($1,$2,$3,$4) RETURNING *`,
          [sellerId, body.name, body.description, body.category],
        );
        const sku = await client.query(
          'INSERT INTO skus(product_id, sku_code, price) VALUES ($1,$2,$3) RETURNING *',
          [inserted.rows[0].id, body.skuCode, body.price],
        );
        await client.query(
          'INSERT INTO inventory(sku_id, available_quantity) VALUES ($1,$2)',
          [sku.rows[0].id, body.quantity],
        );
        return { ...inserted.rows[0], sku: sku.rows[0] };
      });
      res.status(201).json({ product });
    } catch (error) { next(error); }
  });

  router.patch('/sellers/:sellerId/products/:productId', requireRole('seller'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      const productId = parse(uuid, req.params.productId);
      const body = parse(z.object({
        name: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(5000).optional(),
        category: z.string().trim().min(1).max(80).optional(),
        price: money.optional(),
        quantityDelta: z.number().int().min(-100000).max(100000).refine((value) => value !== 0).optional(),
      }).refine((value) => Object.keys(value).length > 0), req.body);
      await loadOwnedSeller(req.user.id, sellerId);
      const result = await withTx(async (client) => {
        const updated = await client.query(
          `UPDATE products SET
             name=COALESCE($3,name), description=COALESCE($4,description),
             category=COALESCE($5,category), updated_at=now()
           WHERE id=$1 AND seller_id=$2 RETURNING *`,
          [productId, sellerId, body.name || null, body.description ?? null, body.category || null],
        );
        if (!updated.rows[0]) throw notFound('Product');
        if (body.price !== undefined) {
          await client.query('UPDATE skus SET price=$2 WHERE product_id=$1', [productId, body.price]);
        }
        let inventory;
        if (body.quantityDelta !== undefined) {
          const sku = await client.query('SELECT id FROM skus WHERE product_id=$1', [productId]);
          if (!sku.rows[0]) throw notFound('SKU');
          const stock = await client.query(
            `UPDATE inventory SET available_quantity=available_quantity+$2, updated_at=now()
              WHERE sku_id=$1 AND available_quantity+$2>=0 RETURNING *`,
            [sku.rows[0].id, body.quantityDelta],
          );
          if (!stock.rows[0]) throw new AppError(409, 'INVENTORY_ADJUSTMENT_REJECTED', 'Adjustment would make available stock negative');
          inventory = stock.rows[0];
          await client.query(
            `INSERT INTO stock_ledger(sku_id,event_type,quantity_delta,reference_type,actor_user_id)
             VALUES ($1,'adjusted',$2,'seller-update',$3)`,
            [sku.rows[0].id, body.quantityDelta, req.user.id],
          );
        }
        return { product: updated.rows[0], inventory };
      });
      res.json(result);
    } catch (error) { next(error); }
  });

  router.delete('/sellers/:sellerId/products/:productId', requireRole('seller'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      const productId = parse(uuid, req.params.productId);
      await loadOwnedSeller(req.user.id, sellerId);
      const { rows } = await query(
        `UPDATE products SET status='archived', updated_at=now()
          WHERE id=$1 AND seller_id=$2 RETURNING id`,
        [productId, sellerId],
      );
      if (!rows[0]) throw notFound('Product');
      res.status(204).end();
    } catch (error) { next(error); }
  });

  router.get('/sellers/:sellerId/dashboard', requireRole('seller'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      await loadOwnedSeller(req.user.id, sellerId);
      const { rows } = await query(
        `SELECT count(DISTINCT p.id)::int AS product_count,
                COALESCE(sum(i.available_quantity),0)::int AS available_units
           FROM products p JOIN skus s ON s.product_id=p.id JOIN inventory i ON i.sku_id=s.id
          WHERE p.seller_id=$1 AND p.status<>'archived'`,
        [sellerId],
      );
      const orders = await query(
        `SELECT count(DISTINCT oi.order_id)::int AS order_count,
                COALESCE(sum(oi.line_total),0)::text AS gross_sales
           FROM order_items oi JOIN orders o ON o.id=oi.order_id
          WHERE oi.seller_id=$1 AND o.status IN ('paid','processing','shipped','delivered')`,
        [sellerId],
      );
      res.json({ stats: { ...rows[0], ...orders.rows[0] } });
    } catch (error) { next(error); }
  });

  router.get('/cart', requireRole('customer'), async (req, res, next) => {
    try {
      const { rows } = await query(
        `SELECT ci.sku_id, ci.quantity, s.sku_code, s.price, p.name, p.seller_id
           FROM carts c JOIN cart_items ci ON ci.cart_id=c.id
           JOIN skus s ON s.id=ci.sku_id JOIN products p ON p.id=s.product_id
          WHERE c.user_id=$1 ORDER BY ci.updated_at`,
        [req.user.id],
      );
      res.json({ items: rows });
    } catch (error) { next(error); }
  });

  router.put('/cart/items/:skuId', requireRole('customer'), async (req, res, next) => {
    try {
      const skuId = parse(uuid, req.params.skuId);
      const body = parse(z.object({ quantity: z.number().int().min(1).max(100) }), req.body);
      const { rows } = await withTx(async (client) => {
        const cart = await client.query(
          `INSERT INTO carts(user_id) VALUES ($1)
           ON CONFLICT (user_id) DO UPDATE SET updated_at=now() RETURNING id`,
          [req.user.id],
        );
        const sku = await client.query(
          "SELECT s.id FROM skus s JOIN products p ON p.id=s.product_id WHERE s.id=$1 AND p.status='active'",
          [skuId],
        );
        if (!sku.rows[0]) throw notFound('SKU');
        return client.query(
          `INSERT INTO cart_items(cart_id, sku_id, quantity) VALUES ($1,$2,$3)
           ON CONFLICT (cart_id, sku_id) DO UPDATE SET quantity=EXCLUDED.quantity, updated_at=now()
           RETURNING *`,
          [cart.rows[0].id, skuId, body.quantity],
        );
      });
      res.status(200).json({ item: rows[0] });
    } catch (error) { next(error); }
  });

  router.delete('/cart/items/:skuId', requireRole('customer'), async (req, res, next) => {
    try {
      const skuId = parse(uuid, req.params.skuId);
      await query(
        `DELETE FROM cart_items ci USING carts c
          WHERE ci.cart_id=c.id AND c.user_id=$1 AND ci.sku_id=$2`,
        [req.user.id, skuId],
      );
      res.status(204).end();
    } catch (error) { next(error); }
  });

  router.post('/checkout', requireRole('customer'), async (req, res, next) => {
    try {
      const body = parse(z.object({
        skuId: uuid.optional(),
        quantity: z.number().int().min(1).max(100).optional(),
        couponCode: z.string().trim().min(3).max(40).optional(),
      }).refine((value) => value.skuId ? value.quantity !== undefined && !value.couponCode : value.quantity === undefined, {
        message: 'Provide both skuId and quantity, or omit both to check out the cart',
      }), req.body);
      const result = body.skuId
        ? await checkout(req.user.id, body.skuId, body.quantity!)
        : await checkoutCart(req.user.id, body.couponCode);
      res.status(201).json(result);
    } catch (error) { next(error); }
  });

  router.post('/inventory/:skuId/adjustments', requireRole('warehouse', 'admin', 'platform_admin'), async (req, res, next) => {
    try {
      const skuId = parse(uuid, req.params.skuId);
      const body = parse(z.object({
        quantityDelta: z.number().int().min(-100000).max(100000).refine((value) => value !== 0),
        reason: z.string().trim().min(3).max(200),
      }), req.body);
      const result = await withTx(async (client) => {
        const updated = await client.query(
          `UPDATE inventory
              SET available_quantity=available_quantity+$2, updated_at=now()
            WHERE sku_id=$1 AND available_quantity+$2 >= 0
            RETURNING *`,
          [skuId, body.quantityDelta],
        );
        if (!updated.rows[0]) throw new AppError(409, 'INVENTORY_ADJUSTMENT_REJECTED', 'Adjustment would make available stock negative or SKU does not exist');
        const { rows } = await client.query(
          `INSERT INTO stock_ledger(sku_id, event_type, quantity_delta, reference_type, actor_user_id)
           VALUES ($1,'adjusted',$2,$3,$4) RETURNING *`,
          [skuId, body.quantityDelta, body.reason, req.user.id],
        );
        return { inventory: updated.rows[0], ledgerEntry: rows[0] };
      });
      res.json(result);
    } catch (error) { next(error); }
  });

  router.get('/orders', async (req, res, next) => {
    try {
      const staff = ['admin', 'support', 'platform_admin', 'finance_admin'].includes(req.user.role);
      const { rows } = await query(
        `SELECT o.*, p.status AS payment_status
           FROM orders o LEFT JOIN payments p ON p.order_id=o.id
          WHERE ($1::boolean OR o.user_id=$2)
          ORDER BY o.created_at DESC LIMIT 100`,
        [staff, req.user.id],
      );
      res.json({ orders: rows });
    } catch (error) { next(error); }
  });

  router.get('/orders/:orderId', async (req, res, next) => {
    try {
      const orderId = parse(uuid, req.params.orderId);
      const staff = ['admin', 'support', 'platform_admin', 'finance_admin'].includes(req.user.role);
      const { rows } = await query(
        'SELECT * FROM orders WHERE id=$1 AND ($2::boolean OR user_id=$3)',
        [orderId, staff, req.user.id],
      );
      const order = rows[0];
      if (!order) throw notFound('Order');
      const [items, payments] = await Promise.all([
        query(
          `SELECT oi.*, p.name AS product_name, s.sku_code
             FROM order_items oi JOIN skus s ON s.id=oi.sku_id JOIN products p ON p.id=s.product_id
            WHERE oi.order_id=$1 ORDER BY oi.created_at`,
          [orderId],
        ),
        query('SELECT id, amount, refunded_amount, status, created_at FROM payments WHERE order_id=$1', [orderId]),
      ]);
      res.json({ order, items: items.rows, payments: payments.rows });
    } catch (error) { next(error); }
  });

  router.get('/sellers/:sellerId/orders', requireRole('seller'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      await loadOwnedSeller(req.user.id, sellerId);
      const { rows } = await query(
        `SELECT DISTINCT o.*, oi.seller_id FROM orders o
           JOIN order_items oi ON oi.order_id=o.id
          WHERE oi.seller_id=$1 ORDER BY o.created_at DESC LIMIT 100`,
        [sellerId],
      );
      res.json({ orders: rows });
    } catch (error) { next(error); }
  });

  router.get('/warehouse/orders', requireRole('warehouse', 'admin', 'platform_admin'), async (_req, res, next) => {
    try {
      const { rows } = await query(
        `SELECT o.id AS order_id, o.status AS order_status, o.created_at,
                oi.id AS order_item_id, oi.quantity, p.name AS product_name, s.sku_code
           FROM orders o JOIN order_items oi ON oi.order_id=o.id
           JOIN skus s ON s.id=oi.sku_id
           JOIN products p ON p.id=s.product_id
          WHERE o.status IN ('paid','processing','shipped')
          ORDER BY o.created_at`,
      );
      res.json({ items: rows });
    } catch (error) { next(error); }
  });

  router.patch('/warehouse/orders/:orderId/status', requireRole('warehouse', 'admin', 'platform_admin'), async (req, res, next) => {
    try {
      const orderId = parse(uuid, req.params.orderId);
      const body = parse(z.object({ status: z.enum(['processing', 'shipped', 'delivered']) }), req.body);
      const { rows } = await query(
        `UPDATE orders SET status=$2, updated_at=now()
          WHERE id=$1 AND (
            (status='paid' AND $2='processing') OR
            (status='processing' AND $2='shipped') OR
            (status='shipped' AND $2='delivered')
          ) RETURNING *`,
        [orderId, body.status],
      );
      if (!rows[0]) throw new AppError(409, 'ORDER_STATUS_TRANSITION_INVALID', 'Order cannot move to the requested status');
      res.json({ order: rows[0] });
    } catch (error) { next(error); }
  });

  router.post('/reservations/:id/release', async (req, res, next) => {
    try {
      const reservationId = parse(uuid, req.params.id);
      const isAdmin = ['admin', 'platform_admin'].includes(req.user.role);
      const result = await withTx(async (client) => {
        const found = await client.query('SELECT * FROM reservations WHERE id=$1', [reservationId]);
        const reservation = found.rows[0];
        if (!reservation) throw notFound('Reservation');
        if (!isAdmin && reservation.user_id !== req.user.id) throw new AppError(403, 'FORBIDDEN', 'Reservation belongs to another customer');
        return releaseReservation(client, reservationId);
      });
      res.json({ released: result });
    } catch (error) { next(error); }
  });

  router.post('/orders/:orderId/returns', requireRole('customer'), async (req, res, next) => {
    try {
      const orderId = parse(uuid, req.params.orderId);
      const body = parse(z.object({
        orderItemId: uuid,
        reason: z.string().trim().min(5).max(1000),
      }), req.body);
      const { rows } = await query(
        `INSERT INTO returns(order_item_id, user_id, reason)
         SELECT oi.id, o.user_id, $4
           FROM order_items oi JOIN orders o ON o.id=oi.order_id
          WHERE oi.id=$2 AND o.id=$1 AND o.user_id=$3 AND o.status IN ('paid','processing','shipped','delivered')
         RETURNING *`,
        [orderId, body.orderItemId, req.user.id, body.reason],
      );
      if (!rows[0]) throw notFound('Order item');
      res.status(201).json({ return: rows[0] });
    } catch (error) { next(error); }
  });

  router.post('/orders/:orderId/disputes', requireRole('customer'), async (req, res, next) => {
    try {
      const orderId = parse(uuid, req.params.orderId);
      const body = parse(z.object({ reason: z.string().trim().min(5).max(1000) }), req.body);
      const { rows } = await query(
        `INSERT INTO order_disputes(order_id, user_id, reason)
         SELECT id, user_id, $3 FROM orders
          WHERE id=$1 AND user_id=$2 AND status IN ('paid','processing','shipped','delivered')
         RETURNING *`,
        [orderId, req.user.id, body.reason],
      );
      if (!rows[0]) throw notFound('Order');
      res.status(201).json({ dispute: rows[0] });
    } catch (error) { next(error); }
  });

  router.get('/returns', async (req, res, next) => {
    try {
      const staff = ['support', 'admin', 'support_agent', 'finance_admin', 'platform_admin'].includes(req.user.role);
      const { rows } = await query(
        `SELECT r.*, oi.order_id FROM returns r
           JOIN order_items oi ON oi.id=r.order_item_id
          WHERE ($1::boolean OR r.user_id=$2)
          ORDER BY r.created_at DESC LIMIT 100`,
        [staff, req.user.id],
      );
      res.json({ returns: rows });
    } catch (error) { next(error); }
  });

  router.get('/disputes', async (req, res, next) => {
    try {
      const support = ['support', 'admin', 'support_agent', 'finance_admin', 'platform_admin'].includes(req.user.role);
      const { rows } = await query(
        `SELECT * FROM order_disputes WHERE ($1::boolean OR user_id=$2)
          ORDER BY created_at DESC LIMIT 100`,
        [support, req.user.id],
      );
      res.json({ disputes: rows });
    } catch (error) { next(error); }
  });

  router.patch('/disputes/:disputeId/status', requireRole('support', 'admin', 'support_agent', 'finance_admin', 'platform_admin'), async (req, res, next) => {
    try {
      const disputeId = parse(uuid, req.params.disputeId);
      const body = parse(z.object({
        status: z.enum(['investigating', 'resolved', 'rejected']),
        resolutionNote: z.string().trim().max(1000).optional(),
      }), req.body);
      const { rows } = await query(
        `UPDATE order_disputes SET status=$2, resolution_note=$3, resolved_by=$4, updated_at=now()
          WHERE id=$1 AND status IN ('open','investigating') RETURNING *`,
        [disputeId, body.status, body.resolutionNote || null, req.user.id],
      );
      if (!rows[0]) throw notFound('Dispute');
      res.json({ dispute: rows[0] });
    } catch (error) { next(error); }
  });

  router.patch('/returns/:returnId/status', requireRole('support', 'admin', 'support_agent', 'finance_admin', 'platform_admin'), async (req, res, next) => {
    try {
      const returnId = parse(uuid, req.params.returnId);
      const body = parse(z.object({ status: z.enum(['approved', 'rejected', 'received']) }), req.body);
      const { rows } = await query(
        `UPDATE returns SET status=$2, updated_at=now()
          WHERE id=$1 AND status IN ('requested', 'approved', 'received') RETURNING *`,
        [returnId, body.status],
      );
      if (!rows[0]) throw notFound('Return');
      res.json({ return: rows[0] });
    } catch (error) { next(error); }
  });

  router.post('/products/:productId/reviews', requireRole('customer'), async (req, res, next) => {
    try {
      const productId = parse(uuid, req.params.productId);
      const body = parse(z.object({
        orderItemId: uuid,
        rating: z.number().int().min(1).max(5),
        body: z.string().max(2000).default(''),
      }), req.body);
      const { rows } = await query(
        `INSERT INTO reviews(product_id, user_id, order_item_id, rating, body)
         SELECT $1,$2,oi.id,$4,$5
           FROM order_items oi JOIN orders o ON o.id=oi.order_id
           JOIN skus s ON s.id=oi.sku_id
          WHERE oi.id=$3 AND o.user_id=$2 AND o.status IN ('paid','processing','shipped','delivered')
            AND s.product_id=$1
         RETURNING *`,
        [productId, req.user.id, body.orderItemId, body.rating, body.body],
      );
      if (!rows[0]) throw notFound('Purchased order item');
      res.status(201).json({ review: rows[0] });
    } catch (error) { next(error); }
  });

  router.get('/coupons/:code', async (req, res, next) => {
    try {
      const { rows } = await query(
        `SELECT code, discount_type, discount_value, expires_at
           FROM coupons WHERE code=$1 AND active AND starts_at<=now()
             AND (expires_at IS NULL OR expires_at>now())
             AND (max_uses IS NULL OR uses_count<max_uses)`,
        [req.params.code.toUpperCase()],
      );
      if (!rows[0]) throw notFound('Coupon');
      res.json({ coupon: rows[0] });
    } catch (error) { next(error); }
  });

  router.get('/settlements', async (req, res, next) => {
    try {
      if (req.user.role === 'seller') {
        const sellerId = parse(uuid, req.query.sellerId);
        await loadOwnedSeller(req.user.id, sellerId);
        const { rows } = await query(
          'SELECT * FROM settlements WHERE seller_id=$1 ORDER BY created_at DESC LIMIT 100',
          [sellerId],
        );
        res.json({ settlements: rows });
        return;
      }
      if (!['admin', 'finance_admin', 'platform_admin'].includes(req.user.role)) {
        throw new AppError(403, 'ROLE_NOT_ALLOWED', 'Your role cannot view settlements');
      }
      const { rows } = await query('SELECT * FROM settlements ORDER BY created_at DESC LIMIT 100');
      res.json({ settlements: rows });
    } catch (error) { next(error); }
  });

  router.get('/admin/dashboard', requireRole('admin', 'platform_admin'), async (_req, res, next) => {
    try {
      const [summary, revenue] = await Promise.all([
        query(
          `SELECT (SELECT count(*)::int FROM users) AS user_count,
                  (SELECT count(*)::int FROM sellers) AS seller_count,
                  (SELECT count(*)::int FROM sellers WHERE status='pending') AS pending_sellers,
                  (SELECT count(*)::int FROM orders) AS order_count,
                  (SELECT COALESCE(sum(total_amount),0)::text FROM orders WHERE status IN ('paid','processing','shipped','delivered')) AS gross_revenue`,
        ),
        query(
          `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
                  sum(total_amount)::text AS revenue
             FROM orders WHERE status IN ('paid','processing','shipped','delivered')
              AND created_at>=date_trunc('month',now())-interval '5 months'
            GROUP BY date_trunc('month',created_at) ORDER BY date_trunc('month',created_at)`,
        ),
      ]);
      res.json({ stats: summary.rows[0], revenue: revenue.rows });
    } catch (error) { next(error); }
  });

  router.get('/admin/users', requireRole('admin', 'platform_admin'), async (_req, res, next) => {
    try {
      const { rows } = await query(
        'SELECT id, email, full_name, role, created_at FROM users ORDER BY created_at DESC LIMIT 200',
      );
      res.json({ users: rows });
    } catch (error) { next(error); }
  });

  router.get('/admin/sellers', requireRole('admin', 'platform_admin'), async (_req, res, next) => {
    try {
      const { rows } = await query(
        `SELECT s.*, u.email, u.full_name FROM sellers s JOIN users u ON u.id=s.user_id
          ORDER BY s.created_at DESC LIMIT 200`,
      );
      res.json({ sellers: rows });
    } catch (error) { next(error); }
  });

  router.patch('/admin/sellers/:sellerId', requireRole('admin', 'platform_admin'), async (req, res, next) => {
    try {
      const sellerId = parse(uuid, req.params.sellerId);
      const body = parse(z.object({
        status: z.enum(['pending', 'active', 'suspended']).optional(),
        commissionRate: z.number().min(0).max(99.99).optional(),
      }).refine((value) => Object.keys(value).length > 0), req.body);
      const { rows } = await query(
        `UPDATE sellers SET status=COALESCE($2,status), commission_rate=COALESCE($3,commission_rate)
          WHERE id=$1 RETURNING *`,
        [sellerId, body.status || null, body.commissionRate ?? null],
      );
      if (!rows[0]) throw notFound('Seller');
      res.json({ seller: rows[0] });
    } catch (error) { next(error); }
  });

  router.get('/payments/:paymentId', async (req, res, next) => {
    try {
      const paymentId = parse(uuid, req.params.paymentId);
      const { rows } = await query(
        `SELECT p.*, o.user_id FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=$1`,
        [paymentId],
      );
      const payment = rows[0];
      if (!payment) throw notFound('Payment');
      if (!['support', 'admin', 'support_agent', 'finance_admin', 'platform_admin'].includes(req.user.role)
        && payment.user_id !== req.user.id) {
        throw new AppError(403, 'FORBIDDEN', 'Payment belongs to another customer');
      }
      res.json({ payment });
    } catch (error) { next(error); }
  });

  router.post('/coupons', requireRole('admin', 'platform_admin'), async (req, res, next) => {
    try {
      const body = parse(z.object({
        code: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9_-]+$/),
        discountType: z.enum(['percentage', 'fixed']),
        discountValue: money,
        maxUses: z.number().int().positive().optional(),
        expiresAt: z.string().datetime().optional(),
      }), req.body);
      const { rows } = await query(
        `INSERT INTO coupons(code, discount_type, discount_value, max_uses, expires_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [body.code.toUpperCase(), body.discountType, body.discountValue, body.maxUses || null, body.expiresAt || null, req.user.id],
      );
      res.status(201).json({ coupon: rows[0] });
    } catch (error) { next(error); }
  });

  router.post('/payments/:paymentId/refunds', requireRole('support', 'admin', 'support_agent', 'finance_admin', 'platform_admin'), async (req, res, next) => {
    try {
      const body = parse(z.object({ amount: money }), req.body);
      const idempotencyKey = req.get('idempotency-key');
      if (!idempotencyKey || idempotencyKey.length > 200) {
        throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send a valid Idempotency-Key header');
      }
      const result = await createRefund({
        paymentId: parse(uuid, req.params.paymentId),
        idempotencyKey,
        amount: body.amount,
        actorId: req.user.id,
      });
      res.status(result.replayed ? 200 : 201).json(result);
    } catch (error) { next(error); }
  });

  router.post('/payments/:paymentId/mock-event', async (req, res, next) => {
    try {
      if (cfg.env === 'production' && !cfg.allowSimulator) throw notFound('Route');
      const paymentId = parse(uuid, req.params.paymentId);
      const body = parse(z.object({ type: z.enum(['payment.succeeded', 'payment.failed']), eventId: z.string().min(6).max(100).optional() }), req.body);
      const { rows } = await query(
        `SELECT p.provider_ref, o.user_id FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=$1`,
        [paymentId],
      );
      const payment = rows[0];
      if (!payment) throw notFound('Payment');
      if (!['admin', 'platform_admin'].includes(req.user.role) && payment.user_id !== req.user.id) {
        throw new AppError(403, 'FORBIDDEN', 'Payment belongs to another customer');
      }
      const event = {
        id: body.eventId || `evt_market_${crypto.randomBytes(12).toString('hex')}`,
        type: body.type,
        data: { provider_ref: payment.provider_ref },
      };
      const raw = JSON.stringify(event);
      const signature = sign(raw, cfg.webhookSecret);
      if (!verify(raw, signature, cfg.webhookSecret).ok) throw new AppError(500, 'INTERNAL', 'Mock webhook signature failed');
      res.json({ simulated: true, eventId: event.id, ...await withTx((client) => applyPaymentEventTx(client, event)) });
    } catch (error) { next(error); }
  });

  router.post('/reservations/release-expired', requireRole('warehouse', 'admin', 'platform_admin'), async (_req, res, next) => {
    try { res.json({ released: await releaseExpiredReservations() }); }
    catch (error) { next(error); }
  });

  return router;
}
