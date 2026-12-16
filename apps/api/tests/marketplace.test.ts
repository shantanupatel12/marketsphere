import { describe, expect, it } from 'vitest';
import {
  applyPaymentEventTx,
  checkoutTx,
  createRefundTx,
  loadOwnedSeller,
  releaseReservation,
} from '../src/marketplace/service.js';
import { sign, verify } from '../src/lib/webhook.js';

class FakeClient {
  inventory = { available: 1, reserved: 0 };
  reservations: any[] = [];
  eventIds = new Set<string>();
  refundRows: any[] = [];
  payment: any = { id: 'payment-1', order_id: 'order-1', user_id: 'buyer-1', provider_ref: 'provider-1', amount: '10.00', refunded_amount: '0.00', status: 'pending' };
  orderStatus = 'pending_payment';
  seller: any = { id: 'seller-1', user_id: 'seller-owner' };
  orders: any[] = [];
  calls = 0;

  async query(sql: string, values: any[] = []) {
    this.calls++;
    if (sql.includes('UPDATE inventory') && sql.includes('available_quantity = available_quantity - $2')) {
      const amount = values[1];
      if (this.inventory.available < amount) return { rows: [], rowCount: 0 };
      this.inventory.available -= amount;
      this.inventory.reserved += amount;
      return { rows: [{ sku_id: values[0] }], rowCount: 1 };
    }
    if (sql.includes('SELECT s.id AS sku_id')) {
      return { rows: [{ sku_id: values[0], price: '10.00', currency: 'INR', product_id: 'product-1', seller_id: 'seller-1', name: 'Test product' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO reservations')) {
      const row = { id: `reservation-${this.reservations.length + 1}`, sku_id: values[0], user_id: values[1], order_id: values[2], quantity: values[3], status: 'reserved' };
      this.reservations.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO orders')) {
      const row = { id: `order-${this.orders.length + 1}`, user_id: values[0], total_amount: String(Number(values[1]) * Number(values[2])) };
      this.orders.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes('UPDATE reservations SET order_id')) {
      const reservation = this.reservations.find((row) => row.id === values[0]);
      if (reservation) reservation.order_id = values[1];
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('SELECT * FROM reservations WHERE id=$1 FOR UPDATE')) {
      const row = this.reservations.find((reservation) => reservation.id === values[0]);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes("UPDATE reservations SET status='released'")) {
      const row = this.reservations.find((reservation) => reservation.id === values[0] && reservation.status === 'reserved');
      if (row) row.status = 'released';
      return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('UPDATE inventory') && sql.includes('reserved_quantity=reserved_quantity-$2')) {
      this.inventory.reserved -= values[1];
      this.inventory.available += values[1];
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO order_items')) return { rows: [{ id: 'item-1', order_id: values[0] }], rowCount: 1 };
    if (sql.includes('INSERT INTO payments')) return { rows: [{ id: 'payment-1', order_id: values[0], amount: values[2] }], rowCount: 1 };
    if (sql.includes('INSERT INTO stock_ledger')) return { rows: [], rowCount: 1 };
    if (sql.includes('INSERT INTO payment_webhook_events')) {
      if (this.eventIds.has(values[0])) return { rows: [], rowCount: 0 };
      this.eventIds.add(values[0]);
      return { rows: [{ provider_event_id: values[0] }], rowCount: 1 };
    }
    if (sql.includes('SELECT p.*, o.user_id') && sql.includes('provider_ref')) return { rows: [this.payment], rowCount: 1 };
    if (sql.includes("UPDATE payments SET status='paid'")) { this.payment.status = 'paid'; return { rows: [], rowCount: 1 }; }
    if (sql.includes("UPDATE payments SET status='failed'")) { this.payment.status = 'failed'; return { rows: [], rowCount: 1 }; }
    if (sql.includes("UPDATE orders SET status='paid'")) { this.orderStatus = 'paid'; return { rows: [], rowCount: 1 }; }
    if (sql.includes("UPDATE reservations SET status='committed'")) return { rows: [], rowCount: 0 };
    if (sql.includes('INSERT INTO settlements')) return { rows: [], rowCount: 0 };
    if (sql.includes('UPDATE payment_webhook_events SET outcome')) return { rows: [], rowCount: 1 };
    if (sql.includes('SELECT p.*, o.user_id') && sql.includes('WHERE p.id=$1')) return { rows: [this.payment], rowCount: 1 };
    if (sql.includes('SELECT * FROM refunds')) {
      const found = this.refundRows.filter((row) => row.payment_id === values[0] && row.idempotency_key === values[1]);
      return { rows: found, rowCount: found.length };
    }
    if (sql.includes('INSERT INTO refunds')) {
      const row = { id: `refund-${this.refundRows.length + 1}`, payment_id: values[0], idempotency_key: values[1], amount: values[2] };
      this.refundRows.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes('UPDATE payments') && sql.includes('refunded_amount=refunded_amount')) {
      this.payment.refunded_amount = String(Number(this.payment.refunded_amount) + Number(values[1]));
      this.payment.status = Number(this.payment.refunded_amount) === Number(this.payment.amount) ? 'refunded' : 'partially_refunded';
      return { rows: [{ id: this.payment.id }], rowCount: 1 };
    }
    if (sql.includes('SELECT * FROM sellers WHERE id=$1 AND user_id=$2')) {
      return values[1] === this.seller.user_id ? { rows: [this.seller], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    throw new Error(`Unexpected SQL in fake: ${sql}`);
  }
}

describe('MarketSphere Phase 1 invariants', () => {
  it('only lets one parallel checkout create an order for the last item', async () => {
    const client = new FakeClient();
    const outcomes = await Promise.allSettled([
      checkoutTx(client as any, 'buyer-1', 'sku-1', 1),
      checkoutTx(client as any, 'buyer-2', 'sku-1', 1),
    ]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(client.inventory).toEqual({ available: 0, reserved: 1 });
    expect(client.reservations).toHaveLength(1);
    expect(client.orders).toHaveLength(1);
  });

  it('deduplicates repeated payment event IDs without creating another order', async () => {
    const client = new FakeClient();
    client.orders.push({ id: 'order-1' });
    const event = { id: 'event-123456', type: 'payment.succeeded' as const, data: { provider_ref: 'provider-1' } };
    expect(await applyPaymentEventTx(client as any, event)).toMatchObject({ duplicate: false, outcome: 'applied' });
    expect(await applyPaymentEventTx(client as any, event)).toMatchObject({ duplicate: true });
    expect(client.orderStatus).toBe('paid');
    expect(client.eventIds.size).toBe(1);
    expect(client.orders).toHaveLength(1);
  });

  it('returns the original refund for a repeated idempotency key', async () => {
    const client = new FakeClient();
    client.payment.status = 'paid';
    const input = { paymentId: 'payment-1', idempotencyKey: 'refund-request-1', amount: '3.00', actorId: 'support-1' };
    expect(await createRefundTx(client as any, input)).toMatchObject({ replayed: false });
    expect(await createRefundTx(client as any, input)).toMatchObject({ replayed: true });
    expect(client.refundRows).toHaveLength(1);
    expect(client.payment.refunded_amount).toBe('3');
  });

  it('releases a reservation at most once', async () => {
    const client = new FakeClient();
    client.inventory = { available: 0, reserved: 1 };
    client.reservations.push({ id: 'reservation-1', sku_id: 'sku-1', user_id: 'buyer-1', quantity: 1, status: 'reserved' });
    expect(await releaseReservation(client as any, 'reservation-1')).toBe(true);
    expect(await releaseReservation(client as any, 'reservation-1')).toBe(false);
    expect(client.inventory).toEqual({ available: 1, reserved: 0 });
  });

  it('verifies mock webhook signatures against the exact payload', () => {
    const raw = JSON.stringify({ id: 'event-123456', type: 'payment.succeeded', data: { provider_ref: 'provider-1' } });
    const signature = sign(raw, 'test-webhook-secret');
    expect(verify(raw, signature, 'test-webhook-secret').ok).toBe(true);
    expect(verify(`${raw} `, signature, 'test-webhook-secret').ok).toBe(false);
  });

  it('prevents a seller from loading another seller record', async () => {
    const client = new FakeClient();
    await expect(loadOwnedSeller('different-user', 'seller-1', client.query.bind(client))).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});
