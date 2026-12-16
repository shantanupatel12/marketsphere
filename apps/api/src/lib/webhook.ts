// Signed webhooks: header "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>".
// The timestamp is part of the signed text and must be recent, so a captured request cannot be replayed later.
import crypto from 'node:crypto';

export function sign(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const v1 = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

export function verify(rawBody, header, secret, { toleranceSeconds = 300, now = Math.floor(Date.now() / 1000) } = {}) {
  if (!header || typeof header !== 'string') return { ok: false, reason: 'missing_signature' };
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return { ok: false, reason: 'malformed_signature' };
  if (Math.abs(now - t) > toleranceSeconds) return { ok: false, reason: 'timestamp_out_of_tolerance' };
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  let given;
  try { given = Buffer.from(parts.v1, 'hex'); } catch { return { ok: false, reason: 'malformed_signature' }; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_signature' };
  return { ok: true };
}
