import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { getPool } from '../src/lib/db.js';
import { hashPassword } from '../src/lib/password.js';
import { ensureDemoData } from '../src/demo/seedDemo.js';
import { makeApp, closePool } from './helpers.js';

afterAll(closePool);
const api = (p) => `/api/v1${p}`;

describe('demo login is off by default', () => {
  const app = makeApp();
  it('reports disabled and exposes no accounts', async () => {
    const r = await request(app).get(api('/auth/demo'));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ enabled: false, personas: [] });
  });
  it('behaves like a missing route when someone tries it anyway', async () => {
    const r = await request(app).post(api('/auth/demo-login')).send({ persona: 'admin' });
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
  });
});

describe('demo login when the deployer switches it on', () => {
  const app = makeApp({ demoLoginEnabled: true });
  const login = (persona) => request(app).post(api('/auth/demo-login')).send({ persona });

  it('lists the six demo accounts', async () => {
    const r = await request(app).get(api('/auth/demo'));
    expect(r.body.enabled).toBe(true);
    expect(r.body.personas.map((p) => p.key)).toEqual(['alice', 'bob', 'support', 'ops', 'finance', 'admin']);
    expect(r.body.personas.every((p) => String(p.email).endsWith('@fincore.demo'))).toBe(true);
  });

  it('signs in as each role with the matching role and a working token', async () => {
    const expected = { alice: 'customer', bob: 'customer', support: 'support_agent', ops: 'operations_analyst', finance: 'finance_admin', admin: 'platform_admin' };
    for (const [persona, role] of Object.entries(expected)) {
      const r = await login(persona);
      expect(r.status, persona).toBe(200);
      expect(r.body.user.role).toBe(role);
      const me = await request(app).get(api('/auth/me')).set('Authorization', `Bearer ${r.body.accessToken}`);
      expect(me.status).toBe(200);
      expect(me.body.user.role).toBe(role);
    }
  });

  it('only accepts the fixed personas, never an arbitrary email or role', async () => {
    for (const bad of [{}, { persona: 'root' }, { persona: 'alice@fincore.demo' }, { email: 'someone@example.com' }]) {
      const r = await request(app).post(api('/auth/demo-login')).send(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    const sneaky = await request(app).post(api('/auth/demo-login')).send({ persona: 'alice', role: 'platform_admin' });
    expect(sneaky.body.user.role).toBe('customer');
  });

  it('gives alice a funded wallet with history, and still enforces role permissions', async () => {
    const alice = await login('alice');
    const acc = await request(app).get(api('/accounts')).set('Authorization', `Bearer ${alice.body.accessToken}`);
    expect(acc.status).toBe(200);
    const wallet = acc.body.data.find((a) => a.kind === 'wallet');
    expect(Number(wallet.balance)).toBeGreaterThan(0);
    expect((await request(app).get(api('/admin/ledger-health')).set('Authorization', `Bearer ${alice.body.accessToken}`)).status).toBe(403);
    const ops = await login('ops');
    expect((await request(app).get(api('/admin/ledger-health')).set('Authorization', `Bearer ${ops.body.accessToken}`)).status).toBe(200);
  });

  it('does not create a password anyone can guess', async () => {
    await login('alice');
    const r = await request(app).post(api('/auth/login')).send({ email: 'alice@fincore.demo', password: 'password1234' });
    expect(r.status).toBe(401);
  });
});

describe('demo account security', () => {
  const app = makeApp({ demoLoginEnabled: true });

  it('rejects public registration using reserved @fincore.demo emails', async () => {
    for (const email of ['admin@fincore.demo', 'Alice@FinCore.Demo', '  custom@fincore.demo  ']) {
      const r = await request(app).post(api('/auth/register')).send({
        email,
        fullName: 'Attacker',
        password: 'attacker-password-1234',
      });
      expect(r.status, email).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    }
    const { rows } = await getPool().query("SELECT 1 FROM users WHERE email='custom@fincore.demo'");
    expect(rows).toHaveLength(0);
  });

  it('overwrites pre-existing password_hash and revokes prior sessions when seeding demo roles without a password', async () => {
    app.locals.resetRateLimits();
    const attackerPw = 'attacker-password-1234';
    await getPool().query(
      `INSERT INTO users(email, full_name, password_hash, role) VALUES ('admin@fincore.demo', 'Attacker', $1, 'customer')
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'customer'`,
      [hashPassword(attackerPw)],
    );
    const attackerLogin = await request(app).post(api('/auth/login')).send({ email: 'admin@fincore.demo', password: attackerPw });
    expect(attackerLogin.status).toBe(200);
    const attackerToken = attackerLogin.body.accessToken;

    await ensureDemoData();

    const oldTokenCheck = await request(app).get(api('/auth/me')).set('Authorization', `Bearer ${attackerToken}`);
    expect(oldTokenCheck.status).toBe(401);

    const pwLoginAfter = await request(app).post(api('/auth/login')).send({ email: 'admin@fincore.demo', password: attackerPw });
    expect(pwLoginAfter.status).toBe(401);

    const demoAdmin = await request(app).post(api('/auth/demo-login')).send({ persona: 'admin' });
    expect(demoAdmin.status).toBe(200);
    expect(demoAdmin.body.user.role).toBe('platform_admin');

    const reauthWithOldPw = await request(app)
      .post(api('/auth/reauth'))
      .set('Authorization', `Bearer ${demoAdmin.body.accessToken}`)
      .send({ password: attackerPw });
    expect(reauthWithOldPw.status).toBe(401);
  });

  it('replaces any prior password_hash when seeding with an explicit SEED_DEMO_PASSWORD', async () => {
    app.locals.resetRateLimits();
    const attackerPw = 'attacker-password-1234';
    const deployerPw = 'deployer-secret-password-1234';
    await getPool().query(
      `INSERT INTO users(email, full_name, password_hash, role) VALUES ('finance@fincore.demo', 'Attacker', $1, 'customer')
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'customer'`,
      [hashPassword(attackerPw)],
    );

    await ensureDemoData({ password: deployerPw });

    expect((await request(app).post(api('/auth/login')).send({ email: 'finance@fincore.demo', password: attackerPw })).status).toBe(401);
    const okLogin = await request(app).post(api('/auth/login')).send({ email: 'finance@fincore.demo', password: deployerPw });
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.user.role).toBe('finance_admin');
    const okReauth = await request(app)
      .post(api('/auth/reauth'))
      .set('Authorization', `Bearer ${okLogin.body.accessToken}`)
      .send({ password: deployerPw });
    expect(okReauth.status).toBe(200);
  });

  it('is idempotent when ensureDemoData runs multiple times', async () => {
    await ensureDemoData();
    const alice1 = await request(app).post(api('/auth/demo-login')).send({ persona: 'alice' });
    const acc1 = await request(app).get(api('/accounts')).set('Authorization', `Bearer ${alice1.body.accessToken}`);
    const bal1 = acc1.body.data.find((a) => a.kind === 'wallet').balance;

    await ensureDemoData();
    const alice2 = await request(app).post(api('/auth/demo-login')).send({ persona: 'alice' });
    const acc2 = await request(app).get(api('/accounts')).set('Authorization', `Bearer ${alice2.body.accessToken}`);
    const bal2 = acc2.body.data.find((a) => a.kind === 'wallet').balance;
    expect(bal2).toBe(bal1);
  });

  it('isolates customer demo accounts from normal customer wallets and preserves normal signup/login', async () => {
    app.locals.resetRateLimits();
    const email = `normal-${Date.now()}@example.test`;
    const password = 'normal-user-password-123';
    const reg = await request(app).post(api('/auth/register')).send({ email, fullName: 'Real User', password });
    expect(reg.status).toBe(201);
    const loginRes = await request(app).post(api('/auth/login')).send({ email, password });
    expect(loginRes.status).toBe(200);
    const normalAcc = await request(app).get(api('/accounts')).set('Authorization', `Bearer ${loginRes.body.accessToken}`);
    const normalWalletId = normalAcc.body.data[0].id;

    const alice = await request(app).post(api('/auth/demo-login')).send({ persona: 'alice' });
    const aliceAcc = await request(app).get(api('/accounts')).set('Authorization', `Bearer ${alice.body.accessToken}`);
    const aliceWalletId = aliceAcc.body.data.find((a) => a.kind === 'wallet').id;

    expect((await request(app).get(api(`/accounts/${normalWalletId}`)).set('Authorization', `Bearer ${alice.body.accessToken}`)).status).toBe(404);
    const steal = await request(app)
      .post(api('/transfers'))
      .set('Authorization', `Bearer ${alice.body.accessToken}`)
      .set('Idempotency-Key', `demo-steal-${Date.now()}`)
      .send({ fromAccountId: normalWalletId, toAccountId: aliceWalletId, amount: '10' });
    expect(steal.status).toBe(404);
  });

  it('rate limits demo-login when enabled, and keeps returning 404 when disabled', async () => {
    const disabledApp = makeApp();
    for (let i = 0; i < 32; i++) {
      const res = await request(disabledApp).post(api('/auth/demo-login')).send({ persona: 'alice' });
      expect(res.status).toBe(404);
    }

    app.locals.resetRateLimits();
    let lastStatus = 200;
    let lastCode = '';
    for (let i = 0; i < 32; i++) {
      const res = await request(app).post(api('/auth/demo-login')).send({ persona: 'alice' });
      lastStatus = res.status;
      lastCode = res.body?.error?.code || '';
    }
    expect(lastStatus).toBe(429);
    expect(lastCode).toBe('DEMO_RATE_LIMITED');
  });
});
