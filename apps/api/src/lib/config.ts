// All configuration comes from environment variables. Nothing secret is hard coded.
export function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const jwtSecret = env.JWT_SECRET || (isProd ? '' : 'dev-only-jwt-secret-change-me-please-0123456789');
  const webhookSecret = env.WEBHOOK_SIGNING_SECRET || (isProd ? '' : 'dev-only-webhook-secret');
  if (isProd && (!jwtSecret || jwtSecret.length < 32)) throw new Error('JWT_SECRET must be set (32+ chars) in production');
  if (isProd && !webhookSecret) throw new Error('WEBHOOK_SIGNING_SECRET must be set in production');
  return {
    env: env.NODE_ENV || 'development',
    port: Number(env.PORT || 4000),
    databaseUrl: env.DATABASE_URL,
    jwtSecret,
    webhookSecret,
    accessTokenTtlSeconds: Number(env.ACCESS_TOKEN_TTL_SECONDS || 900),
    reauthTtlSeconds: Number(env.REAUTH_TTL_SECONDS || 300),
    // Transfers at or above this amount need a recent password re-check (step-up auth).
    stepUpThreshold: env.STEP_UP_THRESHOLD || '10000.0000',
    corsOrigin: env.CORS_ORIGIN || 'http://localhost:3000',
    aiEnabled: (env.AI_ENABLED || 'true') === 'true',
    aiProvider: env.AI_PROVIDER || 'mock',
    aiTimeoutMs: Number(env.AI_TIMEOUT_MS || 3000),
    analyticsUrl: env.ANALYTICS_SERVICE_URL || '',
    analyticsServiceKey: env.ANALYTICS_SERVICE_KEY || '',
    // Demo only: lets a hosted demo (NODE_ENV=production) expose the payment simulator. Off by default.
    allowSimulator: env.ALLOW_PAYMENT_SIMULATOR === 'true',
    // Demo only: one-click login for the six fixed demo accounts. OFF by default. Never enable on a real system.
    demoLoginEnabled: env.DEMO_LOGIN_ENABLED === 'true',
    marketplaceDemoLoginEnabled: env.MARKETPLACE_DEMO_LOGIN_ENABLED === 'true',
    demoPassword: env.SEED_DEMO_PASSWORD && env.SEED_DEMO_PASSWORD.length >= 12 ? env.SEED_DEMO_PASSWORD : undefined,
    rateLimitMax: Number(env.RATE_LIMIT_MAX || 300),
  };
}
