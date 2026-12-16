import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { query } from '../src/lib/db.js';

vi.mock('../src/lib/db.js', () => ({
  closePool: vi.fn(),
  getPool: vi.fn(),
  query: vi.fn(),
  withTx: vi.fn(),
}));

const app = buildApp({ env: 'test', rateLimitMax: 1000 });

const userResult = (role: string) => ({
  command: 'SELECT',
  rowCount: 1,
  oid: 0,
  fields: [],
  rows: [{ id: `demo-${role}`, email: `${role}@marketsphere.demo`, role, full_name: `Demo ${role}` }],
});

beforeEach(() => vi.mocked(query).mockReset());

describe('CORS', () => {
  it('allows the production storefront origin without allowing arbitrary origins', async () => {
    const storefrontOrigin = 'https://marketsphere-chi.vercel.app';
    const preflight = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', storefrontOrigin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(storefrontOrigin);

    const untrusted = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', 'https://untrusted.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(untrusted.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('marketplace demo login', () => {
  it('stays disabled when the feature flag is off', async () => {
    const disabledApp = buildApp({ env: 'test', marketplaceDemoLoginEnabled: false, rateLimitMax: 1000 });
    const disabled = await request(disabledApp)
      .post('/api/v1/auth/marketplace-demo-login')
      .send({ role: 'customer' });
    expect(disabled.status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it('allows customer and seller in production but hides other roles', async () => {
    const productionApp = buildApp({ env: 'production', marketplaceDemoLoginEnabled: true, rateLimitMax: 1000 });

    vi.mocked(query).mockResolvedValueOnce(userResult('customer'));
    const customer = await request(productionApp)
      .post('/api/v1/auth/marketplace-demo-login')
      .send({ role: 'customer' });
    expect(customer.status).toBe(200);
    expect(customer.body.user.role).toBe('customer');

    vi.mocked(query).mockResolvedValueOnce(userResult('seller'));
    const seller = await request(productionApp)
      .post('/api/v1/auth/marketplace-demo-login')
      .send({ role: 'seller' });
    expect(seller.status).toBe(200);
    expect(seller.body.user.role).toBe('seller');

    for (const role of ['warehouse', 'support', 'admin']) {
      const denied = await request(productionApp)
        .post('/api/v1/auth/marketplace-demo-login')
        .send({ role });
      expect(denied.status).toBe(404);
    }
    expect(query).toHaveBeenCalledTimes(2);
  });
});
