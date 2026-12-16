import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/lib/config.js';
import { closePool, getPool } from '../src/lib/db.js';
import { hashPassword } from '../src/lib/password.js';
import { checkout, createRefund } from '../src/marketplace/service.js';
import { signAccess } from '../src/auth/tokens.js';
import { sign } from '../src/lib/webhook.js';

const expectedEndpointId = process.env.MARKETSPHERE_EXPECTED_NEON_ENDPOINT_ID;
const connectionString = process.env.DATABASE_URL;
if (!connectionString || !expectedEndpointId) {
  throw new Error('Integration tests require a verified MarketSphere DATABASE_URL and endpoint ID');
}
const databaseHost = new URL(connectionString).hostname;
if (!databaseHost.endsWith('.neon.tech') || !databaseHost.includes(expectedEndpointId)) {
  throw new Error('Integration test database identity check failed');
}

const pool: pg.Pool = new pg.Pool({ connectionString, max: 8, connectionTimeoutMillis: 10_000 });
const tag = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
const users: Record<string, { id: string; email: string; role: string }> = {};
const userIds: string[] = [];
const sellerIds: string[] = [];
const productIds: string[] = [];
const skuIds: string[] = [];
const eventIds: string[] = [];
const cfg = { ...loadConfig(), env: 'development' };
const app = buildApp(cfg);

async function createUser(key: string, role: string) {
  const email = `phase3-${tag}-${key}@marketsphere.test`;
  const { rows } = await pool.query(
    'INSERT INTO users(email, full_name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id,email,role',
    [email, `Phase 3 ${key}`, hashPassword(crypto.randomBytes(24).toString('hex')), role],
  );
  const user = rows[0];
  users[key] = user;
  userIds.push(user.id);
  return user;
}

async function createSeller(ownerId: string, label: string) {
  const { rows } = await pool.query(
    `INSERT INTO sellers(user_id,business_name,status)
     VALUES ($1,$2,'active') RETURNING id`,
    [ownerId, `Phase 3 ${tag} ${label}`],
  );
  sellerIds.push(rows[0].id);
  return rows[0].id as string;
}

async function createProduct(sellerId: string, label: string, quantity = 1) {
  const product = await pool.query(
    `INSERT INTO products(seller_id,name,description,category)
     VALUES ($1,$2,'Integration fixture','integration') RETURNING id`,
    [sellerId, `Phase 3 ${tag} ${label}`],
  );
  const productId = product.rows[0].id as string;
  productIds.push(productId);
  const sku = await pool.query(
    'INSERT INTO skus(product_id,sku_code,price) VALUES ($1,$2,$3) RETURNING id',
    [productId, `P3-${tag}-${label}`, '25.00'],
  );
  const skuId = sku.rows[0].id as string;
  skuIds.push(skuId);
  await pool.query('INSERT INTO inventory(sku_id,available_quantity) VALUES ($1,$2)', [skuId, quantity]);
  return { productId, skuId };
}

async function applyWebhook(payment: { provider_ref: string }, id: string) {
  eventIds.push(id);
  const payload = JSON.stringify({
    id,
    type: 'payment.succeeded',
    data: { provider_ref: payment.provider_ref },
  });
  return request(app)
    .post('/api/v1/webhooks/mock-payment')
    .set('content-type', 'application/json')
    .set('x-provider-signature', sign(payload, cfg.webhookSecret))
    .send(payload);
}

describe('MarketSphere real PostgreSQL integration', () => {
  let stockSku: string;
  let paymentSku: string;
  let refundSku: string;
  let otherSellerProduct: string;
  let sellerAId: string;
  let sellerBId: string;

  beforeAll(async () => {
    await pool.query('SELECT 1');
    await createUser('buyer-a', 'customer');
    await createUser('buyer-b', 'customer');
    const sellerAUser = await createUser('seller-a', 'seller');
    const sellerBUser = await createUser('seller-b', 'seller');
    sellerAId = await createSeller(sellerAUser.id, 'Seller A');
    sellerBId = await createSeller(sellerBUser.id, 'Seller B');
    stockSku = (await createProduct(sellerAId, 'last-stock')).skuId;
    paymentSku = (await createProduct(sellerAId, 'payment')).skuId;
    refundSku = (await createProduct(sellerAId, 'refund')).skuId;
    otherSellerProduct = (await createProduct(sellerBId, 'private-product')).productId;
  });

  afterAll(async () => {
    let client: pg.PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query('DELETE FROM payment_webhook_events WHERE provider_event_id=ANY($1::text[])', [eventIds]);
      await client.query(
        `DELETE FROM refunds WHERE payment_id IN
         (SELECT id FROM payments WHERE order_id IN (SELECT id FROM orders WHERE user_id=ANY($1::uuid[])))`,
        [userIds],
      );
      await client.query(
        'DELETE FROM settlements WHERE order_id IN (SELECT id FROM orders WHERE user_id=ANY($1::uuid[]))',
        [userIds],
      );
      await client.query(
        `DELETE FROM reservations WHERE user_id=ANY($1::uuid[])
          OR order_id IN (SELECT id FROM orders WHERE user_id=ANY($1::uuid[]))`,
        [userIds],
      );
      await client.query(
        'DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE user_id=ANY($1::uuid[]))',
        [userIds],
      );
      await client.query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE user_id=ANY($1::uuid[]))', [userIds]);
      await client.query('DELETE FROM orders WHERE user_id=ANY($1::uuid[])', [userIds]);
      await client.query('DELETE FROM stock_ledger WHERE actor_user_id=ANY($1::uuid[])', [userIds]);
      await client.query('DELETE FROM inventory WHERE sku_id=ANY($1::uuid[])', [skuIds]);
      await client.query('DELETE FROM skus WHERE id=ANY($1::uuid[])', [skuIds]);
      await client.query('DELETE FROM products WHERE id=ANY($1::uuid[])', [productIds]);
      await client.query('DELETE FROM sellers WHERE id=ANY($1::uuid[])', [sellerIds]);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [userIds]);
      await client.query('COMMIT');
    } catch {
      if (client) await client.query('ROLLBACK').catch(() => {});
      throw new Error('Integration fixture cleanup failed; details suppressed');
    } finally {
      client?.release();
      await pool.end().catch(() => {});
      await closePool().catch(() => {});
    }
  });

  it('allows exactly one of two concurrent checkouts for the last item', async () => {
    const outcomes = await Promise.allSettled([
      checkout(users['buyer-a'].id, stockSku, 1),
      checkout(users['buyer-b'].id, stockSku, 1),
    ]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const { rows } = await pool.query('SELECT available_quantity,reserved_quantity FROM inventory WHERE sku_id=$1', [stockSku]);
    expect(rows[0]).toMatchObject({ available_quantity: 0, reserved_quantity: 1 });
  });

  it('deduplicates an identical signed payment webhook without creating another order', async () => {
    const checkedOut = await checkout(users['buyer-a'].id, paymentSku, 1);
    const eventId = `phase3-${tag}-payment-event`;
    const [first, second] = await Promise.all([
      applyWebhook(checkedOut.payment, eventId),
      applyWebhook(checkedOut.payment, eventId),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const duplicateFlags = [first.body.duplicate, second.body.duplicate].sort();
    expect(duplicateFlags).toEqual([false, true]);
    const counts = await pool.query(
      `SELECT count(*)::int AS orders,
              (SELECT count(*)::int FROM payment_webhook_events WHERE provider_event_id=$2) AS events
         FROM orders WHERE id=$1`,
      [checkedOut.order.id, eventId],
    );
    expect(counts.rows[0]).toEqual({ orders: 1, events: 1 });
  });

  it('creates only one refund for concurrent identical refund requests', async () => {
    const checkedOut = await checkout(users['buyer-a'].id, refundSku, 1);
    const eventId = `phase3-${tag}-refund-payment`;
    const paymentEvent = await applyWebhook(checkedOut.payment, eventId);
    expect(paymentEvent.status).toBe(200);
    const input = {
      paymentId: checkedOut.payment.id,
      idempotencyKey: `phase3-${tag}-same-refund`,
      amount: '5.00',
      actorId: users['buyer-a'].id,
    };
    const results = await Promise.all([createRefund(input), createRefund(input)]);
    expect(results.filter((result) => result.replayed)).toHaveLength(1);
    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    const { rows } = await pool.query(
      'SELECT count(*)::int AS refund_count FROM refunds WHERE payment_id=$1 AND idempotency_key=$2',
      [input.paymentId, input.idempotencyKey],
    );
    expect(rows[0].refund_count).toBe(1);
  });

  it('prevents seller A from reading or editing seller B products', async () => {
    const token = signAccess({ id: users['seller-a'].id, role: 'seller', token_version: 0 }, cfg);
    const headers = { Authorization: `Bearer ${token}` };
    const read = await request(app).get(`/api/v1/sellers/${sellerBId}/products`).set(headers);
    const edit = await request(app)
      .patch(`/api/v1/sellers/${sellerBId}/products/${otherSellerProduct}`)
      .set(headers)
      .send({ name: 'Unauthorized edit' });
    expect(read.status).toBe(404);
    expect(edit.status).toBe(404);
    const { rows } = await pool.query('SELECT name FROM products WHERE id=$1', [otherSellerProduct]);
    expect(rows[0].name).toContain('private-product');
  });
});
