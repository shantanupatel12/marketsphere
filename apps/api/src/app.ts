import express from 'express';
import cors from 'cors';
import { loadConfig } from './lib/config.js';
import { AppError } from './lib/errors.js';
import { log } from './lib/logger.js';
import { metrics } from './lib/metrics.js';
import { query } from './lib/db.js';
import { createRateLimiter } from './lib/rateLimit.js';
import { requestId, authenticate } from './auth/middleware.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/accounts.js';
import { transferRoutes } from './routes/transfers.js';
import { paymentRoutes, webhookRoutes } from './routes/payments.js';
import { disputeRoutes } from './routes/disputes.js';
import { operationsRoutes } from './routes/operations.js';
import { aiRoutes } from './routes/ai.js';
import { mountDocs } from './docs/mount.js';
import { marketplacePublicRoutes, marketplaceRoutes, marketplaceWebhookRoutes } from './routes/marketplace.js';

export function buildApp(overrides = {}) {
  const cfg = { ...loadConfig(), ...overrides };
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(requestId);
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      metrics.inc('http_requests_total', { status: `${Math.floor(res.statusCode / 100)}xx` });
      log('info', 'request', { requestId: req.id, method: req.method, path: req.path, status: res.statusCode, ms: Math.round(ms) });
    });
    next();
  });
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const allowedOrigins = Array.from(new Set([
    ...cfg.corsOrigin.split(',').map((origin) => origin.trim()).filter(Boolean),
    'https://marketsphere-chi.vercel.app',
  ]));
  app.use(cors({ origin: allowedOrigins, allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Reauth-Token', 'X-Request-Id'], exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed', 'RateLimit-Remaining', 'Retry-After'] }));

  const globalLimiter = createRateLimiter({ max: cfg.rateLimitMax });
  app.use(globalLimiter);

  // Health, readiness and metrics sit outside /api/v1 and need no login.
  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'fincore-api', requestId: req.id }));
  app.get('/ready', async (req, res) => {
    try { await query('SELECT 1'); res.json({ status: 'ready', database: 'up' }); }
    catch { res.status(503).json({ status: 'not_ready', database: 'down' }); }
  });
  app.get('/metrics', (_req, res) => res.type('text/plain').send(metrics.render()));

  const v1 = express.Router();
  v1.use(webhookRoutes(cfg)); // raw body, before express.json
  v1.use(marketplaceWebhookRoutes(cfg)); // signed mock payment webhook, raw body
  v1.use(express.json({ limit: '100kb' }));
  const auth = authRoutes(cfg);
  v1.use('/auth', auth);
  mountDocs(v1);
  v1.use(marketplacePublicRoutes(cfg));
  v1.use(authenticate(cfg));
  v1.use(marketplaceRoutes(cfg));
  v1.use(accountRoutes());
  v1.use(transferRoutes(cfg));
  v1.use(paymentRoutes(cfg));
  v1.use(disputeRoutes(cfg));
  v1.use(operationsRoutes());
  v1.use('/ai', aiRoutes(cfg));
  app.use('/api/v1', v1);

  app.use((req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    let e = err;
    if (err.type === 'entity.parse.failed') e = new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
    else if (err.type === 'entity.too.large') e = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    else if (!(err instanceof AppError)) {
      // Database constraint failures are expected business-rule violations, not server bugs.
      if (err.code === '23514' || err.code === '23503' || err.code === '23505' || err.code === '22P02') {
        e = new AppError(422, 'CONSTRAINT_VIOLATION', 'The request violates a data rule');
      } else {
        log('error', 'unhandled error', { requestId: req.id, name: err.name, code: err.code, message: err.message });
        e = new AppError(500, 'INTERNAL', 'Something went wrong on our side');
      }
    }
    res.status(e.status).json({ error: { code: e.code, message: e.message, requestId: req.id, ...(e.details ? { details: e.details } : {}) } });
  });

  app.locals.resetRateLimits = () => { globalLimiter.reset(); (auth as any).loginLimiter.reset(); (auth as any).demoLimiter.reset(); };
  return app;
}
