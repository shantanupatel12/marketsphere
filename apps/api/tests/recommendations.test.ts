import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/db.js', () => ({
  query: vi.fn(),
  withTx: vi.fn(),
}));

import { query } from '../src/lib/db.js';
import { marketplacePublicRoutes } from '../src/routes/marketplace.js';

const products = [{
  id: 'product-1',
  name: 'Popular product',
  description: '',
  category: 'home',
  seller_id: 'seller-1',
  sku_id: 'sku-1',
  sku_code: 'SKU-1',
  price: '10.00',
  currency: 'INR',
  available_quantity: 3,
  popularity: 12,
}];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('recommendation API fallback', () => {
  it('serves popular products when the optional FastAPI service is down', async () => {
    vi.mocked(query).mockResolvedValue({ rows: products } as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const app = express().use(marketplacePublicRoutes({ analyticsUrl: 'http://recommendations.invalid' }));

    const response = await request(app).get('/recommendations?limit=1');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      source: 'popular-fallback',
      reason: 'popular products',
      products,
    });
  });
});
