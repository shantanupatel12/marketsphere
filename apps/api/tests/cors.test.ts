import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';

const app = buildApp({ env: 'test', rateLimitMax: 1000 });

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
  it('is disabled by default and remains disabled in production even when explicitly enabled', async () => {
    const disabledApp = buildApp({ env: 'test', marketplaceDemoLoginEnabled: false, rateLimitMax: 1000 });
    const disabled = await request(disabledApp)
      .post('/api/v1/auth/marketplace-demo-login')
      .send({ role: 'customer' });
    expect(disabled.status).toBe(404);

    const productionApp = buildApp({ env: 'production', marketplaceDemoLoginEnabled: true, rateLimitMax: 1000 });
    const production = await request(productionApp)
      .post('/api/v1/auth/marketplace-demo-login')
      .send({ role: 'customer' });
    expect(production.status).toBe(404);
  });
});
