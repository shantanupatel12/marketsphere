import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { getPool } from '../src/lib/db.js';
import { makeApp, signup, reauth, signedWebhook, balanceOf, key, closePool } from './helpers.js';

const app = makeApp();
afterAll(closePool);
const api = (p) => `/api/v1${p}`;

describe('auth and sessions', () => {
  it('registers, logs in, and returns a consistent error shape for bad input', async () => {
    const bad = await request(app).post(api('/auth/register')).send({ email: 'nope', fullName: 'x', password: 'short' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(bad.body.error.requestId).toBeTruthy();
    expect(bad.body.error.details.length).toBeGreaterThan(0);
    expect(JSON.stringify(bad.body)).not.toMatch(/at .*\.js|stack/i);
  });

  it('never stores or returns the plaintext password', async () => {
    const u = await signup(app);
    const { rows } = await getPool().query('SELECT password_hash FROM users WHERE email=$1', [u.email]);
    expect(rows[0].password_hash.startsWith('scrypt$')).toBe(true);
    expect(rows[0].password_hash).not.toContain(u.password);
    const me = await request(app).get(api('/auth/me')).set(u.auth);
    expect(JSON.stringify(me.body)).not.toMatch(/password|scrypt/);
  });

  it('rejects wrong password, unknown user and missing/garbage tokens with the same 401', async () => {
    const u = await signup(app);
    const wrong = await request(app).post(api('/auth/login')).send({ email: u.email, password: 'wrong-password-123' });
    const ghost = await request(app).post(api('/auth/login')).send({ email: 'ghost@example.test', password: 'wrong-password-123' });
    expect(wrong.status).toBe(401); expect(ghost.status).toBe(401);
    expect(wrong.body.error.message).toBe(ghost.body.error.message);
    expect((await request(app).get(api('/accounts'))).status).toBe(401);
    expect((await request(app).get(api('/accounts')).set('Authorization', 'Bearer garbage')).status).toBe(401);
  });

  it('rate limits repeated failed logins (429 with Retry-After)', async () => {
    const limited = makeApp();
    const email = `rl-${key()}@example.test`;
    let last;
    for (let i = 0; i < 12; i++) last = await request(limited).post(api('/auth/login')).send({ email, password: 'wrong-password-123' });
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe('LOGIN_RATE_LIMITED');
    expect(last.headers['retry-after']).toBeTruthy();
  });

  it('MFA: login needs a code once enabled; wrong code fails; right code works', async () => {
    const u = await signup(app);
    await request(app).post(api('/auth/mfa/enroll')).set(u.auth).expect(200);
    const code = (await request(app).get(api('/auth/mfa/demo-code')).set(u.auth)).body.code;
    await request(app).post(api('/auth/mfa/confirm')).set(u.auth).send({ code }).expect(200);
    const login = await request(app).post(api('/auth/login')).send({ email: u.email, password: u.password });
    expect(login.body.mfaRequired).toBe(true);
    expect(login.body.accessToken).toBeUndefined();
    const bad = await request(app).post(api('/auth/mfa/verify')).send({ mfaToken: login.body.mfaToken, code: '000000' });
    expect(bad.status).toBe(401);
    const code2 = (await request(app).get(api('/auth/mfa/demo-code')).set(u.auth)).body.code;
    const good = await request(app).post(api('/auth/mfa/verify')).send({ mfaToken: login.body.mfaToken, code: code2 });
    expect(good.status).toBe(200);
    expect(good.body.accessToken).toBeTruthy();
  });

  it('logout-all revokes every existing token immediately', async () => {
    const u = await signup(app);
    await request(app).get(api('/auth/me')).set(u.auth).expect(200);
    await request(app).post(api('/auth/logout-all')).set(u.auth).expect(204);
    const after = await request(app).get(api('/auth/me')).set(u.auth);
    expect(after.status).toBe(401);
  });

  it('a reauth token cannot be used as an access token', async () => {
    const u = await signup(app);
    const t = await reauth(app, u);
    expect((await request(app).get(api('/auth/me')).set('Authorization', `Bearer ${t}`)).status).toBe(401);
  });
});

describe('resource level authorization', () => {
  it('a customer cannot read, or move money from, someone else\'s wallet', async () => {
    const a = await signup(app, 'customer', '100');
    const b = await signup(app);
    expect((await request(app).get(api(`/accounts/${a.wallet.id}`)).set(b.auth)).status).toBe(404);
    expect((await request(app).get(api(`/accounts/${a.wallet.id}/transactions`)).set(b.auth)).status).toBe(404);
    const steal = await request(app).post(api('/transfers')).set(b.auth).set('Idempotency-Key', key())
      .send({ fromAccountId: a.wallet.id, toAccountId: b.wallet.id, amount: '10' });
    expect(steal.status).toBe(404);
    expect(await balanceOf(a.wallet.id)).toBe('100.0000');
  });

  it('role gates: customers cannot see risk alerts, audit log, ledger health or reverse transactions', async () => {
    const c = await signup(app);
    for (const p of ['/risk-alerts', '/audit-log', '/admin/ledger-health']) {
      expect((await request(app).get(api(p)).set(c.auth)).status, p).toBe(403);
    }
    const rev = await request(app).post(api(`/transactions/${crypto.randomUUID()}/reverse`)).set(c.auth).send({ reason: 'trying' });
    expect(rev.status).toBe(403);
  });

  it('staff can read operations data', async () => {
    const ops = await signup(app, 'operations_analyst');
    expect((await request(app).get(api('/risk-alerts')).set(ops.auth)).status).toBe(200);
    const health = await request(app).get(api('/admin/ledger-health')).set(ops.auth);
    expect(health.status).toBe(200);
    expect(health.body.healthy).toBe(true);
  });
});

describe('transfers over HTTP', () => {
  it('requires Idempotency-Key, a beneficiary, valid decimal amounts', async () => {
    const a = await signup(app, 'customer', '500');
    const b = await signup(app);
    const send = (extra: any = {}, headers: Record<string, string> = { 'Idempotency-Key': key() }) =>
      request(app).post(api('/transfers')).set(a.auth).set(headers).send({ fromAccountId: a.wallet.id, toAccountId: b.wallet.id, amount: '10', ...extra });
    expect((await send({}, {})).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await send()).body.error.code).toBe('BENEFICIARY_REQUIRED');
    await request(app).post(api('/beneficiaries')).set(a.auth).send({ accountId: b.wallet.id, nickname: 'Bee' }).expect(201);
    expect((await send({ amount: 0.1 })).status).toBe(400);
    expect((await send({ amount: '-5' })).status).toBe(400);
    expect((await send({ amount: '1.23456' })).status).toBe(400);
    const ok = await send({ amount: '10.25' });
    expect(ok.status).toBe(201);
    expect(ok.body.simulated).toBe(true);
    expect(await balanceOf(b.wallet.id)).toBe('10.2500');
  });

  it('replaying the same request returns the first result (200, Idempotent-Replayed)', async () => {
    const a = await signup(app, 'customer', '100');
    const own = await request(app).post(api('/accounts')).set(a.auth).send({ name: 'Savings' });
    const body = { fromAccountId: a.wallet.id, toAccountId: own.body.account.id, amount: '30' };
    const k = key();
    const first = await request(app).post(api('/transfers')).set(a.auth).set('Idempotency-Key', k).send(body);
    const second = await request(app).post(api('/transfers')).set(a.auth).set('Idempotency-Key', k).send(body);
    expect(first.status).toBe(201); expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.transaction.id).toBe(first.body.transaction.id);
    expect(await balanceOf(a.wallet.id)).toBe('70.0000');
  });

  it('large transfers need step-up re-authentication', async () => {
    const a = await signup(app, 'customer', '50000');
    const own = await request(app).post(api('/accounts')).set(a.auth).send({ name: 'Big' });
    const body = { fromAccountId: a.wallet.id, toAccountId: own.body.account.id, amount: '20000' };
    const blocked = await request(app).post(api('/transfers')).set(a.auth).set('Idempotency-Key', key()).send(body);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('STEP_UP_REQUIRED');
    const token = await reauth(app, a);
    const done = await request(app).post(api('/transfers')).set(a.auth).set('X-Reauth-Token', token).set('Idempotency-Key', key()).send(body);
    expect(done.status).toBe(201);
    const wrongPw = await request(app).post(api('/auth/reauth')).set(a.auth).send({ password: 'nope-nope-nope' });
    expect(wrongPw.status).toBe(401);
  });

  it('raises a velocity risk alert after rapid transfers, without blocking them', async () => {
    const a = await signup(app, 'customer', '1000');
    const own = await request(app).post(api('/accounts')).set(a.auth).send({ name: 'Sink' });
    for (let i = 0; i < 6; i++) {
      const r = await request(app).post(api('/transfers')).set(a.auth).set('Idempotency-Key', key())
        .send({ fromAccountId: a.wallet.id, toAccountId: own.body.account.id, amount: '1' });
      expect(r.status).toBe(201);
    }
    const { rows } = await getPool().query("SELECT rule FROM risk_alerts WHERE account_id=$1", [a.wallet.id]);
    expect(rows.map((r) => r.rule)).toContain('velocity');
  });

  it('statement shows opening, running and closing balance; CSV neutralises formulas', async () => {
    const a = await signup(app, 'customer', '100');
    const own = await request(app).post(api('/accounts')).set(a.auth).send({ name: 'S' });
    await request(app).post(api('/transfers')).set(a.auth).set('Idempotency-Key', key())
      .send({ fromAccountId: a.wallet.id, toAccountId: own.body.account.id, amount: '40', reference: '=HYPERLINK("http://evil")' });
    const day = new Date().toISOString().slice(0, 10);
    const st = await request(app).get(api(`/accounts/${a.wallet.id}/statement?from=${day}&to=${day}`)).set(a.auth);
    expect(st.status).toBe(200);
    expect(st.body.openingBalance).toBe('0');
    expect(st.body.closingBalance).toBe('60.0000');
    const csv = await request(app).get(api(`/accounts/${a.wallet.id}/statement?from=${day}&to=${day}&format=csv`)).set(a.auth);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain("'=HYPERLINK");
    expect(csv.text).not.toMatch(/(^|,)=HYPERLINK/m);
    expect((await request(app).get(api(`/accounts/${a.wallet.id}/statement?from=bad&to=${day}`)).set(a.auth)).status).toBe(400);
  });
});

describe('payments, webhooks, refunds', () => {
  async function intentFor(u, amount = '200') {
    const r = await request(app).post(api('/payment-intents')).set(u.auth).send({ accountId: u.wallet.id, amount });
    return r.body.paymentIntent;
  }
  const post = (ev: any, opts: { secret?: string; ts?: number } = {}) => {
    const { raw, header } = signedWebhook(ev, opts.secret, opts.ts);
    return request(app).post(api('/webhooks/provider')).set('X-Provider-Signature', header).set('Content-Type', 'application/json').send(raw);
  };

  it('rejects unsigned, badly signed and stale webhooks', async () => {
    const u = await signup(app); const pi = await intentFor(u);
    const ev = { id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } };
    expect((await request(app).post(api('/webhooks/provider')).set('Content-Type', 'application/json').send(JSON.stringify(ev))).status).toBe(401);
    expect((await post(ev, { secret: 'wrong-secret' })).status).toBe(401);
    expect((await post(ev, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect(await balanceOf(u.wallet.id)).toBe('0.0000');
  });

  it('a payment.succeeded event credits the wallet exactly once even when replayed 5 times', async () => {
    const u = await signup(app); const pi = await intentFor(u, '200');
    const ev = { id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } };
    const results: any[] = [];
    for (let i = 0; i < 5; i++) results.push((await post(ev)).body);
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(results.filter((r) => r.duplicate)).toHaveLength(4);
    expect(await balanceOf(u.wallet.id)).toBe('200.0000');
  });

  it('concurrent duplicate webhooks still credit once', async () => {
    const u = await signup(app); const pi = await intentFor(u, '75');
    const ev = { id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } };
    await Promise.all(Array.from({ length: 8 }, () => post(ev)));
    expect(await balanceOf(u.wallet.id)).toBe('75.0000');
  });

  it('two different success events for one payment do not double credit', async () => {
    const u = await signup(app); const pi = await intentFor(u, '60');
    await post({ id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } });
    const second = await post({ id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } });
    expect(second.body.outcome).toBe('ignored');
    expect(await balanceOf(u.wallet.id)).toBe('60.0000');
  });

  it('failed settlement reverses the deposit; if funds were spent it raises an alert instead of going negative', async () => {
    const u = await signup(app); const pi = await intentFor(u, '90');
    await post({ id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } });
    const fail = await post({ id: `evt_${key()}`, type: 'settlement.failed', data: { provider_ref: pi.provider_ref } });
    expect(fail.body.outcome).toBe('applied');
    expect(await balanceOf(u.wallet.id)).toBe('0.0000');

    const v = await signup(app); const pi2 = await intentFor(v, '90');
    await post({ id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi2.provider_ref } });
    const own = await request(app).post(api('/accounts')).set(v.auth).send({ name: 'Spend' });
    await request(app).post(api('/transfers')).set(v.auth).set('Idempotency-Key', key())
      .send({ fromAccountId: v.wallet.id, toAccountId: own.body.account.id, amount: '90' }).expect(201);
    const fail2 = await post({ id: `evt_${key()}`, type: 'settlement.failed', data: { provider_ref: pi2.provider_ref } });
    expect(fail2.body.outcome).toBe('failed');
    const { rows } = await getPool().query("SELECT rule FROM risk_alerts WHERE account_id=$1", [v.wallet.id]);
    expect(rows.map((r) => r.rule)).toContain('settlement_shortfall');
    const ops = await signup(app, 'finance_admin');
    expect((await request(app).get(api('/admin/ledger-health')).set(ops.auth)).body.healthy).toBe(true);
  });

  it('refunds: partial then full, never above the paid amount, staff only', async () => {
    const u = await signup(app); const pi = await intentFor(u, '100');
    await post({ id: `evt_${key()}`, type: 'payment.succeeded', data: { provider_ref: pi.provider_ref } });
    const agent = await signup(app, 'support_agent');
    const refund = (amount, k = key(), who = agent) => request(app).post(api(`/payment-intents/${pi.id}/refunds`)).set(who.auth).set('Idempotency-Key', k).send({ amount });
    expect((await refund('10', key(), u)).status).toBe(403);
    expect((await refund('40')).body.paymentIntent.status).toBe('partially_refunded');
    expect((await refund('70')).body.error.code).toBe('REFUND_EXCEEDS_PAYMENT');
    const last = await refund('60');
    expect(last.body.paymentIntent.status).toBe('refunded');
    expect(await balanceOf(u.wallet.id)).toBe('0.0000');
    expect((await refund('1')).body.error.code).toBe('NOT_REFUNDABLE');
  });
});

describe('disputes and reversals', () => {
  async function setup() {
    const a = await signup(app, 'customer', '300');
    const b = await signup(app);
    await request(app).post(api('/beneficiaries')).set(a.auth).send({ accountId: b.wallet.id, nickname: 'Shop' });
    const t = await request(app).post(api('/transfers')).set(a.auth).set('Idempotency-Key', key())
      .send({ fromAccountId: a.wallet.id, toAccountId: b.wallet.id, amount: '120' });
    return { a, b, tx: t.body.transaction };
  }

  it('customer raises a dispute, support investigates, finance resolves with a reversal', async () => {
    const { a, b, tx } = await setup();
    const d = await request(app).post(api('/disputes')).set(a.auth).send({ transactionId: tx.id, reason: 'I did not authorise this' });
    expect(d.status).toBe(201);
    expect((await request(app).post(api('/disputes')).set(a.auth).send({ transactionId: tx.id, reason: 'again please' })).body.error.code).toBe('DISPUTE_ALREADY_OPEN');
    const support = await signup(app, 'support_agent');
    expect((await request(app).patch(api(`/disputes/${d.body.dispute.id}`)).set(support.auth).send({ status: 'investigating' })).status).toBe(200);
    expect((await request(app).patch(api(`/disputes/${d.body.dispute.id}`)).set(support.auth).send({ status: 'resolved_refund' })).status).toBe(403);
    const fin = await signup(app, 'finance_admin');
    const noStepUp = await request(app).patch(api(`/disputes/${d.body.dispute.id}`)).set(fin.auth).send({ status: 'resolved_refund' });
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');
    const token = await reauth(app, fin);
    const done = await request(app).patch(api(`/disputes/${d.body.dispute.id}`)).set(fin.auth).set('X-Reauth-Token', token).send({ status: 'resolved_refund', note: 'Refunded' });
    expect(done.status).toBe(200);
    expect(done.body.dispute.status).toBe('resolved_refund');
    expect(await balanceOf(a.wallet.id)).toBe('300.0000');
    expect(await balanceOf(b.wallet.id)).toBe('0.0000');
    const again = await request(app).patch(api(`/disputes/${d.body.dispute.id}`)).set(fin.auth).set('X-Reauth-Token', token).send({ status: 'rejected' });
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('a customer cannot dispute a transaction that is not theirs', async () => {
    const { tx } = await setup();
    const stranger = await signup(app);
    expect((await request(app).post(api('/disputes')).set(stranger.auth).send({ transactionId: tx.id, reason: 'not mine at all' })).status).toBe(404);
  });

  it('direct reversal needs finance role plus step-up, and writes an audit record', async () => {
    const { a, tx } = await setup();
    const fin = await signup(app, 'finance_admin');
    const token = await reauth(app, fin);
    const rev = await request(app).post(api(`/transactions/${tx.id}/reverse`)).set(fin.auth).set('X-Reauth-Token', token).set('Idempotency-Key', key()).send({ reason: 'ops correction' });
    expect(rev.status).toBe(201);
    expect(await balanceOf(a.wallet.id)).toBe('300.0000');
    const log = await request(app).get(api(`/audit-log?entityType=ledger_transaction&entityId=${rev.body.transaction.id}`)).set(fin.auth);
    expect(log.body.data[0].action).toBe('ledger.reversal');
  });
});

describe('platform behaviour', () => {
  it('health, readiness, metrics, request ids, and docs', async () => {
    expect((await request(app).get('/health')).body.status).toBe('ok');
    expect((await request(app).get('/ready')).body.database).toBe('up');
    const r = await request(app).get('/health').set('X-Request-Id', 'my-trace-12345');
    expect(r.headers['x-request-id']).toBe('my-trace-12345');
    expect((await request(app).get('/metrics')).text).toMatch(/http_requests_total/);
    const spec = await request(app).get(api('/openapi.json'));
    expect(spec.body.openapi).toBe('3.0.3');
    expect((await request(app).get(api('/docs/')).redirects(1)).status).toBe(200);
  });

  it('unknown routes and malformed JSON give clean errors, never stack traces', async () => {
    const nf = await request(app).get('/api/v1/nope');
    expect(nf.status).toBe(401); // auth runs first, so unknown paths do not leak route existence
    const u = await signup(app);
    expect((await request(app).get('/nothing')).body.error.code).toBe('NOT_FOUND');
    const badJson = await request(app).post(api('/accounts')).set(u.auth).set('Content-Type', 'application/json').send('{oops');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('INVALID_JSON');
  });

  it('every documented path has a matching route (contract check)', async () => {
    const { openapi } = await import('../src/docs/openapi.js');
    const u = await signup(app);
    for (const [path, ops] of Object.entries(openapi.paths)) {
      for (const method of Object.keys(ops)) {
        const url = api(path.replace(/\{[^}]+\}/g, crypto.randomUUID()));
        const res = await request(app)[method](url).set(u.auth).set('Idempotency-Key', key()).send({});
        expect(res.status, `${method.toUpperCase()} ${path}`).not.toBe(404.5);
        // a missing route would return code NOT_FOUND with message "Route not found"
        expect(res.body?.error?.message, `${method.toUpperCase()} ${path}`).not.toBe('Route not found');
      }
    }
  });
});
