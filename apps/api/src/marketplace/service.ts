import crypto from 'node:crypto';
import { conflict, notFound } from '../lib/errors.js';
import { query, withTx } from '../lib/db.js';

type DbResult = { rows: any[]; rowCount?: number | null };
type DbClient = { query: (text: string, values?: any[]) => Promise<DbResult> };
type Query = (text: string, values?: any[]) => Promise<DbResult>;

export async function loadOwnedSeller(userId: string, sellerId: string, runQuery: Query = query) {
  const { rows } = await runQuery('SELECT * FROM sellers WHERE id=$1 AND user_id=$2', [sellerId, userId]);
  if (!rows[0]) throw notFound('Seller');
  return rows[0];
}

export async function reserveInventory(
  client: DbClient,
  input: { skuId: string; quantity: number; userId: string; orderId?: string; expiresAt?: Date },
) {
  const { skuId, quantity, userId, orderId } = input;
  const reserved = await client.query(
    `UPDATE inventory
       SET available_quantity = available_quantity - $2,
           reserved_quantity = reserved_quantity + $2,
           updated_at = now()
     WHERE sku_id = $1 AND available_quantity >= $2
     RETURNING sku_id`,
    [skuId, quantity],
  );
  if (reserved.rowCount === 0 || !reserved.rows[0]) {
    throw conflict('OUT_OF_STOCK', 'Not enough available stock');
  }
  const { rows } = await client.query(
    `INSERT INTO reservations(sku_id, user_id, order_id, quantity, expires_at)
     VALUES ($1,$2,$3,$4,COALESCE($5, now() + interval '15 minutes')) RETURNING *`,
    [skuId, userId, orderId || null, quantity, input.expiresAt || null],
  );
  const reservation = rows[0];
  await client.query(
    `INSERT INTO stock_ledger(sku_id, event_type, quantity_delta, reference_type, reference_id, actor_user_id)
     VALUES ($1, 'reserved', $2, 'reservation', $3, $4)`,
    [skuId, -quantity, reservation.id, userId],
  );
  return reservation;
}

export async function releaseReservation(client: DbClient, reservationId: string) {
  const { rows } = await client.query('SELECT * FROM reservations WHERE id=$1 FOR UPDATE', [reservationId]);
  const reservation = rows[0];
  if (!reservation) throw notFound('Reservation');
  if (reservation.status !== 'reserved') return false;
  const changed = await client.query(
    `UPDATE reservations SET status='released', released_at=now()
     WHERE id=$1 AND status='reserved' RETURNING id`,
    [reservation.id],
  );
  if (!changed.rows[0]) return false;
  await client.query(
    `UPDATE inventory
       SET reserved_quantity=reserved_quantity-$2,
           available_quantity=available_quantity+$2,
           updated_at=now()
     WHERE sku_id=$1`,
    [reservation.sku_id, reservation.quantity],
  );
  await client.query(
    `INSERT INTO stock_ledger(sku_id, event_type, quantity_delta, reference_type, reference_id, actor_user_id)
     VALUES ($1, 'released', $2, 'reservation', $3, $4)`,
    [reservation.sku_id, reservation.quantity, reservation.id, reservation.user_id],
  );
  return true;
}

async function commitOrderReservations(client: DbClient, orderId: string) {
  const { rows } = await client.query(
    `UPDATE reservations SET status='committed'
     WHERE order_id=$1 AND status='reserved' RETURNING *`,
    [orderId],
  );
  for (const reservation of rows) {
    await client.query(
      'UPDATE inventory SET reserved_quantity=reserved_quantity-$2, updated_at=now() WHERE sku_id=$1',
      [reservation.sku_id, reservation.quantity],
    );
    await client.query(
      `INSERT INTO stock_ledger(sku_id, event_type, quantity_delta, reference_type, reference_id, actor_user_id)
       VALUES ($1, 'sold', $2, 'order', $3, $4)`,
      [reservation.sku_id, -reservation.quantity, orderId, reservation.user_id],
    );
  }
}

export async function applyPaymentEventTx(
  client: DbClient,
  event: { id: string; type: 'payment.succeeded' | 'payment.failed'; data: { provider_ref: string } },
) {
  const inserted = await client.query(
    `INSERT INTO payment_webhook_events(provider_event_id, event_type, payload)
     VALUES ($1,$2,$3::jsonb) ON CONFLICT (provider_event_id) DO NOTHING
     RETURNING provider_event_id`,
    [event.id, event.type, JSON.stringify(event)],
  );
  if (!inserted.rows[0]) return { duplicate: true, outcome: 'duplicate' };

  const { rows } = await client.query(
    `SELECT p.*, o.user_id
       FROM payments p JOIN orders o ON o.id=p.order_id
      WHERE p.provider_ref=$1 FOR UPDATE OF p`,
    [event.data.provider_ref],
  );
  const payment = rows[0];
  if (!payment) throw notFound('Payment');
  let outcome = 'ignored';
  if (payment.status === 'pending') {
    if (event.type === 'payment.succeeded') {
      await client.query("UPDATE payments SET status='paid', updated_at=now() WHERE id=$1", [payment.id]);
      await client.query("UPDATE orders SET status='paid', updated_at=now() WHERE id=$1 AND status='pending_payment'", [payment.order_id]);
      await commitOrderReservations(client, payment.order_id);
      await client.query(
        `INSERT INTO settlements(seller_id, order_id, amount)
         SELECT oi.seller_id, oi.order_id,
                round(sum(oi.line_total)*(1-s.commission_rate/100),2)
           FROM order_items oi JOIN sellers s ON s.id=oi.seller_id
          WHERE oi.order_id=$1
          GROUP BY oi.seller_id, oi.order_id, s.commission_rate
         HAVING round(sum(oi.line_total)*(1-s.commission_rate/100),2)>0
         ON CONFLICT (seller_id, order_id) DO NOTHING`,
        [payment.order_id],
      );
    } else {
      await client.query("UPDATE payments SET status='failed', updated_at=now() WHERE id=$1", [payment.id]);
      await client.query("UPDATE orders SET status='cancelled', updated_at=now() WHERE id=$1 AND status='pending_payment'", [payment.order_id]);
      const reservations = await client.query(
        "SELECT id FROM reservations WHERE order_id=$1 AND status='reserved' FOR UPDATE",
        [payment.order_id],
      );
      for (const reservation of reservations.rows) await releaseReservation(client, reservation.id);
    }
    outcome = 'applied';
  }
  await client.query(
    'UPDATE payment_webhook_events SET outcome=$2 WHERE provider_event_id=$1',
    [event.id, outcome],
  );
  return { duplicate: false, outcome };
}

export async function applyPaymentEvent(event: { id: string; type: 'payment.succeeded' | 'payment.failed'; data: { provider_ref: string } }) {
  return withTx((client) => applyPaymentEventTx(client, event));
}

export async function createRefundTx(
  client: DbClient,
  input: { paymentId: string; idempotencyKey: string; amount: string; actorId: string },
) {
  const { rows } = await client.query(
    `SELECT p.*, o.user_id
       FROM payments p JOIN orders o ON o.id=p.order_id
      WHERE p.id=$1 FOR UPDATE OF p`,
    [input.paymentId],
  );
  const payment = rows[0];
  if (!payment) throw notFound('Payment');

  const existing = await client.query(
    'SELECT * FROM refunds WHERE payment_id=$1 AND idempotency_key=$2',
    [input.paymentId, input.idempotencyKey],
  );
  if (existing.rows[0]) return { refund: existing.rows[0], replayed: true };

  const paymentUpdate = await client.query(
    `UPDATE payments
       SET refunded_amount=refunded_amount+$2,
           status=CASE WHEN refunded_amount+$2=amount THEN 'refunded' ELSE 'partially_refunded' END,
           updated_at=now()
     WHERE id=$1 AND status IN ('paid','partially_refunded')
       AND refunded_amount+$2 <= amount
     RETURNING id`,
    [input.paymentId, input.amount],
  );
  if (!paymentUpdate.rows[0]) throw conflict('REFUND_NOT_ALLOWED', 'Refund exceeds the paid amount or payment is not refundable');

  const inserted = await client.query(
    `INSERT INTO refunds(payment_id, idempotency_key, amount, created_by)
     VALUES ($1,$2,$3,$4) ON CONFLICT (payment_id, idempotency_key) DO NOTHING RETURNING *`,
    [input.paymentId, input.idempotencyKey, input.amount, input.actorId],
  );
  if (!inserted.rows[0]) {
    const duplicate = await client.query(
      'SELECT * FROM refunds WHERE payment_id=$1 AND idempotency_key=$2',
      [input.paymentId, input.idempotencyKey],
    );
    return { refund: duplicate.rows[0], replayed: true };
  }
  const refund = inserted.rows[0];
  return { refund, replayed: false };
}

export async function createRefund(input: { paymentId: string; idempotencyKey: string; amount: string; actorId: string }) {
  return withTx((client) => createRefundTx(client, input));
}

export async function checkoutTx(client: DbClient, userId: string, skuId: string, quantity: number) {
  const item = await client.query(
    `SELECT s.id AS sku_id, s.price, s.currency, p.id AS product_id, p.seller_id, p.name
       FROM skus s JOIN products p ON p.id=s.product_id
      WHERE s.id=$1 AND p.status='active'`,
    [skuId],
  );
  if (!item.rows[0]) throw notFound('Product');
  const sku = item.rows[0];
  const reservation = await reserveInventory(client, { skuId, quantity, userId });
  const orderResult = await client.query(
    `INSERT INTO orders(user_id, subtotal, total_amount)
     VALUES ($1, $2::numeric * $3, $2::numeric * $3) RETURNING *`,
    [userId, sku.price, quantity],
  );
  const order = orderResult.rows[0];
  await client.query('UPDATE reservations SET order_id=$2 WHERE id=$1', [reservation.id, order.id]);
  reservation.order_id = order.id;
  const { rows: orderItems } = await client.query(
    `INSERT INTO order_items(order_id, sku_id, seller_id, quantity, unit_price, line_total)
     VALUES ($1,$2,$3,$4,$5,$5::numeric*$4::integer) RETURNING *`,
    [order.id, sku.sku_id, sku.seller_id, quantity, sku.price],
  );
  const providerRef = `mpay_${crypto.randomBytes(16).toString('hex')}`;
  const { rows: payments } = await client.query(
    'INSERT INTO payments(order_id, provider_ref, amount) VALUES ($1,$2,$3) RETURNING *',
    [order.id, providerRef, order.total_amount],
  );
  return { order, item: orderItems[0], payment: payments[0], reservation };
}

export async function checkout(userId: string, skuId: string, quantity: number) {
  return withTx((client) => checkoutTx(client, userId, skuId, quantity));
}

export async function checkoutCartTx(client: DbClient, userId: string, couponCode?: string) {
  const { rows: cartItems } = await client.query(
    `SELECT ci.sku_id, ci.quantity, s.price, p.seller_id
       FROM carts c JOIN cart_items ci ON ci.cart_id=c.id
       JOIN skus s ON s.id=ci.sku_id JOIN products p ON p.id=s.product_id
      WHERE c.user_id=$1
      ORDER BY ci.sku_id`,
    [userId],
  );
  if (!cartItems.length) throw conflict('CART_EMPTY', 'Add items to your cart before checking out');
  const activeItems = await client.query(
    `SELECT count(*)::int AS count FROM carts c JOIN cart_items ci ON ci.cart_id=c.id
      JOIN skus s ON s.id=ci.sku_id JOIN products p ON p.id=s.product_id
     WHERE c.user_id=$1 AND p.status='active'`,
    [userId],
  );
  if (activeItems.rows[0].count !== cartItems.length) {
    throw conflict('CART_ITEM_UNAVAILABLE', 'Remove unavailable products before checking out');
  }

  const { rows: [totals] } = await client.query(
    `SELECT COALESCE(SUM(s.price*ci.quantity),0)::text AS subtotal
       FROM carts c JOIN cart_items ci ON ci.cart_id=c.id JOIN skus s ON s.id=ci.sku_id
      WHERE c.user_id=$1`,
    [userId],
  );
  let discountAmount = '0.00';
  let couponId: string | null = null;
  if (couponCode) {
    const couponResult = await client.query(
      `SELECT * FROM coupons WHERE code=$1 AND active AND starts_at<=now()
         AND (expires_at IS NULL OR expires_at>now())
         AND (max_uses IS NULL OR uses_count<max_uses) FOR UPDATE`,
      [couponCode.toUpperCase()],
    );
    const coupon = couponResult.rows[0];
    if (!coupon) throw conflict('COUPON_INVALID', 'Coupon is invalid, expired, or has reached its use limit');
    const discount = await client.query(
      `SELECT CASE WHEN $2='percentage'
                   THEN round($1::numeric*$3::numeric/100,2)
                   ELSE LEAST($1::numeric,$3::numeric) END::text AS amount`,
      [totals.subtotal, coupon.discount_type, coupon.discount_value],
    );
    discountAmount = discount.rows[0].amount;
    couponId = coupon.id;
  }

  const reservations: any[] = [];
  for (const item of cartItems) {
    reservations.push(await reserveInventory(client, {
      skuId: item.sku_id, quantity: item.quantity, userId,
    }));
  }
  const { rows: [order] } = await client.query(
    `INSERT INTO orders(user_id, subtotal, discount_amount, total_amount, coupon_id)
     VALUES ($1,$2,$3,$2::numeric-$3::numeric,$4) RETURNING *`,
    [userId, totals.subtotal, discountAmount, couponId],
  );
  const orderItems: any[] = [];
  for (let index = 0; index < cartItems.length; index++) {
    const item = cartItems[index];
    const { rows: [orderItem] } = await client.query(
      `INSERT INTO order_items(order_id, sku_id, seller_id, quantity, unit_price, line_total)
       VALUES ($1,$2,$3,$4,$5,$5::numeric*$4::integer) RETURNING *`,
      [order.id, item.sku_id, item.seller_id, item.quantity, item.price],
    );
    orderItems.push(orderItem);
    await client.query('UPDATE reservations SET order_id=$2 WHERE id=$1', [reservations[index].id, order.id]);
  }
  const providerRef = `mpay_${crypto.randomBytes(16).toString('hex')}`;
  const { rows: [payment] } = await client.query(
    'INSERT INTO payments(order_id, provider_ref, amount) VALUES ($1,$2,$3) RETURNING *',
    [order.id, providerRef, order.total_amount],
  );
  if (couponId) await client.query('UPDATE coupons SET uses_count=uses_count+1 WHERE id=$1', [couponId]);
  await client.query('DELETE FROM cart_items WHERE cart_id=(SELECT id FROM carts WHERE user_id=$1)', [userId]);
  return { order, items: orderItems, payment, reservations };
}

export async function checkoutCart(userId: string, couponCode?: string) {
  return withTx((client) => checkoutCartTx(client, userId, couponCode));
}

export async function releaseExpiredReservations() {
  return withTx(async (client) => {
    const { rows } = await client.query(
      `SELECT id FROM reservations
        WHERE status='reserved' AND expires_at <= now()
        ORDER BY expires_at FOR UPDATE SKIP LOCKED LIMIT 100`,
    );
    let released = 0;
    for (const reservation of rows) if (await releaseReservation(client, reservation.id)) released++;
    return released;
  });
}
