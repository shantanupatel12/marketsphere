import crypto from 'node:crypto';
import { query } from '../lib/db.js';
import { forbidden, unauthorized, AppError } from '../lib/errors.js';
import { verifyToken } from './tokens.js';

export const STAFF = ['support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'];

export const requestId = (req, res, next) => {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[\w.-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
};

// Loads the user on every request, so changing a role or revoking sessions (token_version) takes effect at once.
export const authenticate = (cfg) => async (req, _res, next) => {
  try {
    const header = req.get('authorization') || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw unauthorized();
    let payload;
    try { payload = verifyToken(token, cfg, 'access'); } catch { throw unauthorized('Invalid or expired token'); }
    const { rows } = await query('SELECT id, email, full_name, role, mfa_enabled, token_version FROM users WHERE id=$1', [payload.sub]);
    const user = rows[0];
    if (!user || user.token_version !== payload.tv) throw unauthorized('Session has been revoked');
    req.user = user;
    next();
  } catch (err) { next(err); }
};

export const requireRole = (...roles) => (req, _res, next) =>
  roles.includes(req.user.role) ? next() : next(forbidden('Your role cannot perform this action', 'ROLE_NOT_ALLOWED'));

// Step-up authentication: a fresh password re-check, proven by a short-lived token from POST /auth/reauth.
export const requireStepUp = (cfg) => (req, _res, next) => {
  try {
    const token = req.get('x-reauth-token');
    if (!token) throw new AppError(403, 'STEP_UP_REQUIRED', 'Re-enter your password (POST /auth/reauth) and send X-Reauth-Token');
    let payload;
    try { payload = verifyToken(token, cfg, 'reauth'); } catch { throw new AppError(403, 'STEP_UP_REQUIRED', 'Re-authentication expired'); }
    if (payload.sub !== req.user.id || payload.tv !== req.user.token_version) {
      throw new AppError(403, 'STEP_UP_REQUIRED', 'Re-authentication is not valid for this session');
    }
    next();
  } catch (err) { next(err); }
};
