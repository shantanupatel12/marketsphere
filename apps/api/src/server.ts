import { buildApp } from './app.js';
import { loadConfig } from './lib/config.js';
import { closePool, withTx, getPool } from './lib/db.js';
import { ensureSystemAccounts } from './ledger/engine.js';
import { log } from './lib/logger.js';

const cfg = loadConfig();
getPool(cfg.databaseUrl);
await withTx((c) => ensureSystemAccounts(c));

const app = buildApp();
const server = app.listen(cfg.port, () => log('info', 'fincore-api listening', { port: cfg.port, env: cfg.env }));

// Graceful shutdown: stop taking new connections, let in-flight requests finish, then close the pool.
async function shutdown(signal) {
  log('info', 'shutting down', { signal });
  server.close(async () => { await closePool(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
