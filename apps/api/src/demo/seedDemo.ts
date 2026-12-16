// Demo data used by the seed script AND by the optional one-click demo login.
// It never contains a password. A password is only used if the deployer sets SEED_DEMO_PASSWORD (12+ chars).
import crypto from 'node:crypto';
import { getPool, withTx } from '../lib/db.js';
import { hashPassword } from '../lib/password.js';
import { ensureSystemAccounts, postEntry, transfer } from '../ledger/engine.js';

export const DEMO_PERSONAS = [
  { key: 'alice', role: 'customer', email: 'alice@fincore.demo', name: 'Alice Customer', blurb: 'Funded wallet, a saved beneficiary and transfer history' },
  { key: 'bob', role: 'customer', email: 'bob@fincore.demo', name: 'Bob Customer', blurb: 'Receives money from Alice' },
  { key: 'support', role: 'support_agent', email: 'support@fincore.demo', name: 'Sam Support', blurb: 'Reads disputes and moves them to investigating' },
  { key: 'ops', role: 'operations_analyst', email: 'ops@fincore.demo', name: 'Olivia Ops', blurb: 'Ledger health, risk alerts and the audit log' },
  { key: 'finance', role: 'finance_admin', email: 'finance@fincore.demo', name: 'Fiona Finance', blurb: 'Resolves disputes, reverses transactions' },
  { key: 'admin', role: 'platform_admin', email: 'admin@fincore.demo', name: 'Adam Admin', blurb: 'Everything above, plus wallet freezes' },
] as const;

export const DEMO_KEYS = DEMO_PERSONAS.map((p) => p.key) as [string, ...string[]];

export async function ensureDemoData(opts: { password?: string; bumpTokens?: boolean } = {}) {
  const pool = getPool();
  const { password, bumpTokens = true } = opts;
  const ids: Record<string, string> = {};
  for (const p of DEMO_PERSONAS) {
    // Without a password each demo account gets a fresh random secret nobody knows,
    // and any pre-existing password_hash is always overwritten so an attacker password can never survive.
    const hash = hashPassword(password || crypto.randomBytes(24).toString('hex'));
    const sql = `INSERT INTO users(email, full_name, password_hash, role) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO UPDATE SET
         full_name=EXCLUDED.full_name,
         password_hash=EXCLUDED.password_hash,
         role=EXCLUDED.role,
         mfa_enabled=FALSE,
         mfa_secret=NULL${bumpTokens ? ', token_version=users.token_version+1' : ''}
       RETURNING id`;
    const { rows } = await pool.query(sql, [p.email, p.name, hash, p.role]);
    ids[p.email] = rows[0].id;
  }
  await withTx((c) => ensureSystemAccounts(c));
  const external = (await pool.query("SELECT id FROM accounts WHERE kind='external' AND currency='INR'")).rows[0].id;

  const wallets: Record<string, string> = {};
  for (const email of ['alice@fincore.demo', 'bob@fincore.demo']) {
    const { rows } = await pool.query("SELECT id FROM accounts WHERE owner_user_id=$1 AND kind='wallet' ORDER BY created_at LIMIT 1", [ids[email]]);
    wallets[email] = rows[0]?.id
      ?? (await pool.query("INSERT INTO accounts(owner_user_id, kind, name, currency) VALUES ($1,'wallet','Main wallet','INR') RETURNING id", [ids[email]])).rows[0].id;
  }
  const { rows: bal } = await pool.query('SELECT count(*)::int AS n FROM ledger_entries WHERE account_id=$1', [wallets['alice@fincore.demo']]);
  if (bal[0].n === 0) {
    await withTx((c) => postEntry(c, { kind: 'deposit', fromId: external, toId: wallets['alice@fincore.demo'], amount: '5000.0000', actor: null, reference: 'Demo opening deposit' }));
    await pool.query('INSERT INTO beneficiaries(owner_user_id, account_id, nickname) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [ids['alice@fincore.demo'], wallets['bob@fincore.demo'], 'Bob']);
    for (const amt of ['250.0000', '99.5000', '40.2500']) {
      await transfer({ actor: { id: ids['alice@fincore.demo'], role: 'customer' }, fromAccountId: wallets['alice@fincore.demo'], toAccountId: wallets['bob@fincore.demo'], amount: amt, reference: 'Demo transfer', idempotencyKey: `seed-${amt}-v1` });
    }
  }
  return DEMO_PERSONAS.length;
}

// Used by the demo login: prepares the demo data once per server process (or when password config changes).
let ready: Promise<number> | null = null;
let readyKey: string | undefined;
export function ensureDemoDataOnce(password?: string) {
  const key = password ?? '';
  if (!ready || readyKey !== key) {
    readyKey = key;
    ready = ensureDemoData({ password }).catch((e) => { ready = null; readyKey = undefined; throw e; });
  }
  return ready;
}
