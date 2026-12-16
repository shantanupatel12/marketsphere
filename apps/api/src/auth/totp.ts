// Simulated MFA: an RFC 6238 style time based code (HMAC-SHA1, 30 second steps, 6 digits).
// No real authenticator app is involved in the sandbox; /auth/mfa/demo-code plays that role outside production.
import crypto from 'node:crypto';

export const newSecret = () => crypto.randomBytes(20).toString('hex');

export function codeFor(secret, now = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const h = crypto.createHmac('sha1', Buffer.from(secret, 'hex')).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

export function verifyCode(secret, code, now = Date.now()) {
  const input = Buffer.from(String(code));
  // Accept the previous, current and next window to allow for clock skew.
  return [-30_000, 0, 30_000].some((skew) => {
    const expected = Buffer.from(codeFor(secret, now + skew));
    return expected.length === input.length && crypto.timingSafeEqual(expected, input);
  });
}
