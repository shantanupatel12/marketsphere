// Small in-memory fixed-window limiter. It is per process (documented limitation):
// behind several instances you would move the counters to Redis.
export function createRateLimiter({ windowMs = 60_000, max, keyFn = (req) => req.ip, code = 'RATE_LIMITED' }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs);
  timer.unref();
  const middleware = (req, res, next) => {
    const key = keyFn(req);
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) { entry = { count: 0, reset: now + windowMs }; hits.set(key, entry); }
    entry.count += 1;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      const retry = Math.ceil((entry.reset - now) / 1000);
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({ error: { code, message: 'Too many requests. Please slow down.', requestId: req.id } });
    }
    return next();
  };
  middleware.reset = () => hits.clear();
  return middleware;
}
