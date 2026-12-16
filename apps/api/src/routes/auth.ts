import { Router } from 'express';
import { z } from 'zod';
import { query, withTx } from '../lib/db.js';
import { AppError, conflict, unauthorized } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { hashPassword, verifyPassword, DUMMY_HASH } from '../lib/password.js';
import { createRateLimiter } from '../lib/rateLimit.js';
import { signAccess, signReauth, signMfaChallenge, verifyToken } from '../auth/tokens.js';
import { authenticate } from '../auth/middleware.js';
import { newSecret, codeFor, verifyCode } from '../auth/totp.js';
import { audit } from '../ledger/engine.js';
import { DEMO_PERSONAS, DEMO_KEYS, ensureDemoDataOnce } from '../demo/seedDemo.js';

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254)
    .refine((e) => !e.endsWith('@fincore.demo'), 'This email domain is reserved for demo accounts'),
  fullName: z.string().trim().min(2).max(100),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
});
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(128) });

export function authRoutes(cfg) {
  const r = Router();
  const auth = authenticate(cfg);
  // 8 attempts a minute per IP + email: slows password guessing without locking real users out for long.
  const loginLimiter = createRateLimiter({
    max: Number(process.env.LOGIN_RATE_MAX || 8),
    keyFn: (req) => `${req.ip}|${String(req.body?.email || '').toLowerCase()}`,
    code: 'LOGIN_RATE_LIMITED',
  });
  (r as any).loginLimiter = loginLimiter;

  r.post('/register', async (req, res, next) => {
    try {
      const body = parse(registerSchema, req.body);
      const user = await withTx(async (c) => {
        try {
          const { rows } = await c.query(
            `INSERT INTO users(email, full_name, password_hash) VALUES ($1,$2,$3)
             RETURNING id, email, full_name, role, mfa_enabled, created_at`,
            [body.email, body.fullName, hashPassword(body.password)],
          );
          await c.query("INSERT INTO accounts(owner_user_id, kind, name) VALUES ($1,'wallet','Main wallet')", [rows[0].id]);
          await audit(c, { actorId: rows[0].id, action: 'user.registered', entityType: 'user', entityId: rows[0].id, requestId: req.id });
          return rows[0];
        } catch (err) {
          if (err.code === '23505') throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
          throw err;
        }
      });
      res.status(201).json({ user });
    } catch (err) { next(err); }
  });

  r.post('/login', loginLimiter, async (req, res, next) => {
    try {
      const body = parse(loginSchema, req.body);
      const { rows } = await query('SELECT * FROM users WHERE email=$1', [body.email]);
      const user = rows[0];
      const ok = verifyPassword(body.password, user ? user.password_hash : DUMMY_HASH) && !!user;
      if (!ok) {
        await audit({ query }, { action: 'auth.login_failed', entityType: 'user', metadata: { email: body.email }, requestId: req.id });
        throw unauthorized('Invalid email or password');
      }
      if (user.mfa_enabled) return res.json({ mfaRequired: true, mfaToken: signMfaChallenge(user, cfg) });
      await audit({ query }, { actorId: user.id, action: 'auth.login', entityType: 'user', entityId: user.id, requestId: req.id });
      res.json({ accessToken: signAccess(user, cfg), tokenType: 'Bearer', expiresIn: cfg.accessTokenTtlSeconds,
        user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role } });
    } catch (err) { next(err); }
  });

  r.post('/mfa/verify', loginLimiter, async (req, res, next) => {
    try {
      const body = parse(z.object({ mfaToken: z.string().min(10), code: z.string().regex(/^\d{6}$/) }), req.body);
      let payload;
      try { payload = verifyToken(body.mfaToken, cfg, 'mfa'); } catch { throw unauthorized('MFA challenge expired'); }
      const { rows } = await query('SELECT * FROM users WHERE id=$1', [payload.sub]);
      const user = rows[0];
      if (!user || !user.mfa_enabled || !verifyCode(user.mfa_secret, body.code)) {
        await audit({ query }, { actorId: payload.sub, action: 'auth.mfa_failed', entityType: 'user', entityId: payload.sub, requestId: req.id });
        throw unauthorized('Invalid verification code');
      }
      await audit({ query }, { actorId: user.id, action: 'auth.login_mfa', entityType: 'user', entityId: user.id, requestId: req.id });
      res.json({ accessToken: signAccess(user, cfg), tokenType: 'Bearer', expiresIn: cfg.accessTokenTtlSeconds,
        user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role } });
    } catch (err) { next(err); }
  });

  // Optional demo login. Disabled unless DEMO_LOGIN_ENABLED=true. It only works for the six fixed @fincore.demo accounts,
  // which hold simulated money. It skips the password on purpose, so it must never be switched on for real users.
  const demoLimiter = createRateLimiter({ max: 30, code: 'DEMO_RATE_LIMITED' });
  (r as any).demoLimiter = demoLimiter;
  r.get('/demo', (_req, res) => {
    res.json({
      enabled: cfg.demoLoginEnabled,
      personas: cfg.demoLoginEnabled ? DEMO_PERSONAS.map(({ key, role, email, name, blurb }) => ({ key, role, email, name, blurb })) : [],
    });
  });
  r.post('/demo-login', (req, res, next) => {
    if (!cfg.demoLoginEnabled) return next(new AppError(404, 'NOT_FOUND', 'Not found'));
    return demoLimiter(req, res, next);
  }, async (req, res, next) => {
    try {
      const { persona } = parse(z.object({ persona: z.enum(DEMO_KEYS) }), req.body);
      await ensureDemoDataOnce(cfg.demoPassword);
      const email = DEMO_PERSONAS.find((p) => p.key === persona)!.email;
      const { rows } = await query('SELECT * FROM users WHERE email=$1', [email]);
      const user = rows[0];
      if (!user) throw new AppError(500, 'DEMO_NOT_READY', 'Demo accounts are not ready');
      await audit({ query }, { actorId: user.id, action: 'auth.demo_login', entityType: 'user', entityId: user.id, requestId: req.id });
      res.json({ accessToken: signAccess(user, cfg), tokenType: 'Bearer', expiresIn: cfg.accessTokenTtlSeconds,
        user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role } });
    } catch (err) { next(err); }
  });

  // MarketSphere's demo path only signs in pre-seeded users; it never creates or mutates demo accounts.
  r.post('/marketplace-demo-login', async (req, res, next) => {
    try {
      if (!cfg.marketplaceDemoLoginEnabled) throw new AppError(404, 'NOT_FOUND', 'Not found');
      const { role } = parse(z.object({ role: z.enum(['customer', 'seller', 'warehouse', 'support', 'admin']) }), req.body);
      if (cfg.env === 'production' && role !== 'customer' && role !== 'seller') {
        throw new AppError(404, 'NOT_FOUND', 'Not found');
      }
      const email = `${role}@marketsphere.demo`;
      const { rows } = await query('SELECT * FROM users WHERE email=$1 AND role=$2', [email, role]);
      const user = rows[0];
      if (!user) throw new AppError(404, 'MARKETPLACE_DEMO_NOT_SEEDED', 'Run the MarketSphere seed script before using demo accounts');
      res.json({
        accessToken: signAccess(user, cfg),
        tokenType: 'Bearer',
        expiresIn: cfg.accessTokenTtlSeconds,
        user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role },
      });
    } catch (err) { next(err); }
  });

  r.get('/me', auth, (req, res) => res.json({ user: req.user }));

  // MFA enrolment (simulated): generate a secret, then prove you can produce a code to switch it on.
  r.post('/mfa/enroll', auth, async (req, res, next) => {
    try {
      if (req.user.mfa_enabled) throw conflict('MFA_ALREADY_ENABLED', 'MFA is already enabled');
      await query('UPDATE users SET mfa_secret=$2 WHERE id=$1', [req.user.id, newSecret()]);
      res.json({ status: 'pending_confirmation', note: 'Simulated authenticator. In the sandbox, GET /auth/mfa/demo-code returns the current code.' });
    } catch (err) { next(err); }
  });
  r.post('/mfa/confirm', auth, async (req, res, next) => {
    try {
      const { code } = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
      const { rows } = await query('SELECT mfa_secret FROM users WHERE id=$1', [req.user.id]);
      if (!rows[0].mfa_secret || !verifyCode(rows[0].mfa_secret, code)) throw unauthorized('Invalid verification code');
      await query('UPDATE users SET mfa_enabled=TRUE WHERE id=$1', [req.user.id]);
      await audit({ query }, { actorId: req.user.id, action: 'auth.mfa_enabled', entityType: 'user', entityId: req.user.id, requestId: req.id });
      res.json({ mfaEnabled: true });
    } catch (err) { next(err); }
  });
  r.get('/mfa/demo-code', auth, async (req, res, next) => {
    try {
      if (cfg.env === 'production') throw new AppError(404, 'NOT_FOUND', 'Not found');
      const { rows } = await query('SELECT mfa_secret FROM users WHERE id=$1', [req.user.id]);
      if (!rows[0].mfa_secret) throw conflict('MFA_NOT_ENROLLED', 'Call POST /auth/mfa/enroll first');
      res.json({ code: codeFor(rows[0].mfa_secret), simulated: true });
    } catch (err) { next(err); }
  });

  // Step-up: prove you still know the password right now. Needed for large transfers and reversals.
  r.post('/reauth', auth, loginLimiter, async (req, res, next) => {
    try {
      const { password } = parse(z.object({ password: z.string().min(1).max(128) }), req.body);
      const { rows } = await query('SELECT * FROM users WHERE id=$1', [req.user.id]);
      if (!verifyPassword(password, rows[0].password_hash)) {
        await audit({ query }, { actorId: req.user.id, action: 'auth.reauth_failed', entityType: 'user', entityId: req.user.id, requestId: req.id });
        throw unauthorized('Password incorrect');
      }
      await audit({ query }, { actorId: req.user.id, action: 'auth.reauth', entityType: 'user', entityId: req.user.id, requestId: req.id });
      res.json({ reauthToken: signReauth(rows[0], cfg), expiresIn: cfg.reauthTtlSeconds });
    } catch (err) { next(err); }
  });

  // Revoke every session: bumping token_version invalidates all tokens issued earlier.
  r.post('/logout-all', auth, async (req, res, next) => {
    try {
      await query('UPDATE users SET token_version = token_version + 1 WHERE id=$1', [req.user.id]);
      await audit({ query }, { actorId: req.user.id, action: 'auth.sessions_revoked', entityType: 'user', entityId: req.user.id, requestId: req.id });
      res.status(204).end();
    } catch (err) { next(err); }
  });
  return r;
}
