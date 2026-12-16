import { getPool, closePool, withTx } from '../src/lib/db.js';
import { hashPassword } from '../src/lib/password.js';
import { migrate } from './migrate.js';

const password = process.env.MARKETPLACE_SEED_PASSWORD;
if (!password || password.length < 12) {
  console.error('Set MARKETPLACE_SEED_PASSWORD (at least 12 characters) before seeding.');
  process.exit(1);
}

const demoUsers = [
  { email: 'customer@marketsphere.demo', name: 'MarketSphere Customer', role: 'customer' },
  { email: 'seller@marketsphere.demo', name: 'MarketSphere Seller', role: 'seller' },
  { email: 'warehouse@marketsphere.demo', name: 'MarketSphere Warehouse', role: 'warehouse' },
  { email: 'support@marketsphere.demo', name: 'MarketSphere Support', role: 'support' },
  { email: 'admin@marketsphere.demo', name: 'MarketSphere Admin', role: 'admin' },
];
const sellerNames = ['Northstar Goods', 'Blue Oak Supply', 'Cedar & Stone'];

getPool();
try {
  await migrate();
  await withTx(async (client) => {
    const users = new Map<string, string>();
    for (const entry of demoUsers) {
      const { rows } = await client.query(
        `INSERT INTO users(email, full_name, password_hash, role)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT(email) DO UPDATE
           SET full_name=EXCLUDED.full_name, password_hash=EXCLUDED.password_hash, role=EXCLUDED.role
         RETURNING id`,
        [entry.email, entry.name, hashPassword(password), entry.role],
      );
      users.set(entry.role, rows[0].id);
    }
    const sellerUserId = users.get('seller')!;
    for (let sellerIndex = 0; sellerIndex < sellerNames.length; sellerIndex++) {
      const seller = await client.query(
        `INSERT INTO sellers(user_id, business_name, status)
         SELECT $1,$2,'active' WHERE NOT EXISTS (SELECT 1 FROM sellers WHERE user_id=$1 AND business_name=$2)
         RETURNING id`,
        [sellerUserId, sellerNames[sellerIndex]],
      );
      const sellerId = seller.rows[0]?.id || (await client.query(
        'SELECT id FROM sellers WHERE user_id=$1 AND business_name=$2',
        [sellerUserId, sellerNames[sellerIndex]],
      )).rows[0].id;
      for (let productIndex = 1; productIndex <= 10; productIndex++) {
        const code = `MS-${sellerIndex + 1}-${String(productIndex).padStart(2, '0')}`;
        const existing = await client.query('SELECT id FROM skus WHERE sku_code=$1', [code]);
        if (existing.rows[0]) continue;
        const product = await client.query(
          `INSERT INTO products(seller_id, name, description, category)
           VALUES ($1,$2,$3,$4) RETURNING id`,
          [sellerId, `${sellerNames[sellerIndex]} Product ${productIndex}`, 'MarketSphere sample catalog item', ['home', 'apparel', 'outdoor'][sellerIndex]],
        );
        const sku = await client.query(
          'INSERT INTO skus(product_id, sku_code, price) VALUES ($1,$2,$3) RETURNING id',
          [product.rows[0].id, code, `${(productIndex * 12) + sellerIndex + 5}.00`],
        );
        await client.query('INSERT INTO inventory(sku_id, available_quantity) VALUES ($1,10)', [sku.rows[0].id]);
        await client.query(
          `INSERT INTO stock_ledger(sku_id, event_type, quantity_delta, reference_type, actor_user_id)
           VALUES ($1,'stocked',10,'seed',$2)`,
          [sku.rows[0].id, sellerUserId],
        );
      }
    }
  });
  console.log('Seeded 5 MarketSphere users, 3 sellers, and 30 products.');
} catch (error) {
  console.error('MarketSphere seed failed:', error.message || error);
  process.exitCode = 1;
} finally {
  await closePool();
}
