// Creates demo users (one per role), wallets and some history. Safe to run again.
// The demo password comes from SEED_DEMO_PASSWORD (12+ chars). It is never printed and never stored in git.
import { getPool, closePool } from '../src/lib/db.js';
import { migrate } from './migrate.js';
import { ensureDemoData } from '../src/demo/seedDemo.js';

const password = process.env.SEED_DEMO_PASSWORD;
if (!password || password.length < 12) {
  console.error('Set SEED_DEMO_PASSWORD (at least 12 characters) in your environment or .env first.');
  process.exit(1);
}

getPool();
try {
  await migrate();
  const n = await ensureDemoData({ password, bumpTokens: true });
  console.log(`Seeded ${n} demo accounts (alice, bob, support, ops, finance, admin @fincore.demo) with demo wallets and history.`);
} catch (err) {
  console.error('Seed failed:', err.message || err);
  process.exitCode = 1;
} finally { await closePool(); }
