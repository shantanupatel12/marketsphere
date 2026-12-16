import pg from 'pg';

// NUMERIC columns come back as strings (pg default). We keep them as strings end to end
// so money never passes through a binary float.
let pool: pg.Pool | undefined;

export function getPool(connectionString: string | undefined = process.env.DATABASE_URL): pg.Pool {
  if (!pool) {
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    pool = new pg.Pool({
      connectionString,
      max: Number(process.env.DB_POOL_MAX || 10),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return pool;
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}

export const query = (text: string, params?: any[]) => getPool().query(text, params);

// Runs fn inside a transaction. Retries on serialization failures and deadlocks, which are
// safe to retry because nothing has been committed.
export async function withTx<T = any>(fn: (client: pg.PoolClient) => Promise<T>, { retries = 3 } = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* connection already broken */ }
      if ((err.code === '40001' || err.code === '40P01') && attempt < retries) {
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
