import crypto from 'node:crypto';
import { getPool, withTx, closePool } from '../src/lib/db.js';
import { postEntry, ensureSystemAccounts } from '../src/ledger/engine.js';

export { closePool };

export async function makeUser(role = 'customer', name = 'Test User') {
  const email = `${role}-${crypto.randomUUID()}@example.test`;
  const { rows } = await getPool().query(
    `INSERT INTO users(email, full_name, password_hash, role) VALUES ($1,$2,'x',$3) RETURNING *`,
    [email, name, role],
  );
  return rows[0];
}

export async function systemAccounts() {
  await withTx((c) => ensureSystemAccounts(c));
  const { rows } = await getPool().query("SELECT * FROM accounts WHERE kind IN ('external','fee') AND currency='INR'");
  return Object.fromEntries(rows.map((r) => [r.kind, r]));
}

// A wallet funded straight from the external account, like a settled deposit.
export async function makeWallet(user, funds = '0') {
  const { rows } = await getPool().query(
    `INSERT INTO accounts(owner_user_id, kind, name) VALUES ($1,'wallet','Main wallet') RETURNING *`, [user.id]);
  const wallet = rows[0];
  if (Number(funds) > 0) {
    const { external } = await systemAccounts();
    await withTx((c) => postEntry(c, {
      kind: 'deposit', fromId: external.id, toId: wallet.id, amount: Number(funds).toFixed(4), actor: null, reference: 'test funding',
    }));
  }
  return wallet;
}

export async function balanceOf(id) {
  const { rows } = await getPool().query('SELECT balance FROM accounts WHERE id=$1', [id]);
  return rows[0].balance;
}

export const key = () => `test-${crypto.randomUUID()}`;

import request from 'supertest';
import { buildApp } from '../src/app.js';
import { sign } from '../src/lib/webhook.js';

export function makeApp(overrides = {}) {
  return buildApp({ env: 'test', rateLimitMax: 100000, ...overrides });
}

// Registers a user over HTTP, optionally promotes their role in the DB, logs in, returns token + wallet.
export async function signup(app, role = 'customer', funds = '0') {
  const email = `${role}-${crypto.randomUUID()}@example.test`;
  const password = 'correct-horse-battery';
  const reg = await request(app).post('/api/v1/auth/register').send({ email, fullName: 'Test Person', password });
  if (reg.status !== 201) throw new Error(`register failed ${reg.status} ${JSON.stringify(reg.body)}`);
  if (role !== 'customer') await getPool().query('UPDATE users SET role=$2 WHERE id=$1', [reg.body.user.id, role]);
  const login = await request(app).post('/api/v1/auth/login').send({ email, password });
  const token = login.body.accessToken;
  const accounts = await request(app).get('/api/v1/accounts').set('Authorization', `Bearer ${token}`);
  const wallet = accounts.body.data.find((a) => a.owner_user_id === reg.body.user.id);
  if (Number(funds) > 0) {
    const { external } = await systemAccounts();
    await withTx((c) => postEntry(c, { kind: 'deposit', fromId: external.id, toId: wallet.id, amount: Number(funds).toFixed(4), actor: null, reference: 'test funding' }));
  }
  return { email, password, token, user: reg.body.user, wallet, auth: { Authorization: `Bearer ${token}` } };
}

export const reauth = async (app, u) =>
  (await request(app).post('/api/v1/auth/reauth').set(u.auth).send({ password: u.password })).body.reauthToken;

export const signedWebhook = (event, secret = 'dev-only-webhook-secret', ts) => {
  const raw = JSON.stringify(event);
  return { raw, header: sign(raw, secret, ts) };
};
