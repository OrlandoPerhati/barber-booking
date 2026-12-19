/**
 * Minimal in-memory, fixed-window rate limiter keyed by client IP.
 * Good enough for a single-instance deployment; use a shared store (e.g. Redis)
 * if the app is ever scaled to multiple instances.
 */
function rateLimit({ windowMs, max, message = 'Too many requests. Try again later.', skip = () => false }) {
  const hits = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, windowMs);
  sweep.unref();

  return function rateLimitMiddleware(req, res, next) {
    if (skip(req)) return next();

    const key = req.ip || 'unknown';
    const now = Date.now();
    let entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;

    if (entry.count > max) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ success: false, message });
    }

    next();
  };
}

module.exports = { rateLimit };
