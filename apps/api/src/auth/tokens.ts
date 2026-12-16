import jwt from 'jsonwebtoken';

const ALG: jwt.VerifyOptions = { algorithms: ['HS256'] };

export const signAccess = (user, cfg) =>
  jwt.sign({ sub: user.id, role: user.role, tv: user.token_version, typ: 'access' }, cfg.jwtSecret,
    { algorithm: 'HS256', expiresIn: cfg.accessTokenTtlSeconds });

export const signReauth = (user, cfg) =>
  jwt.sign({ sub: user.id, tv: user.token_version, typ: 'reauth' }, cfg.jwtSecret,
    { algorithm: 'HS256', expiresIn: cfg.reauthTtlSeconds });

export const signMfaChallenge = (user, cfg) =>
  jwt.sign({ sub: user.id, typ: 'mfa' }, cfg.jwtSecret, { algorithm: 'HS256', expiresIn: 300 });

export function verifyToken(token, cfg, expectedType) {
  const payload = (jwt.verify(token, cfg.jwtSecret, ALG) as any);
  if (payload.typ !== expectedType) throw new Error('wrong token type');
  return payload;
}
