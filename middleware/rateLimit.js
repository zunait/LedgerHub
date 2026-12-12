const buckets = new Map();

/**
 * Sliding-window in-memory rate limiter keyed by bucket + client identifier.
 */
function createRateLimiter({ bucket, max, windowMs = 15 * 60 * 1000, keyFn }) {
  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const limit = typeof max === 'function' ? max(req) : max;
    const rawKey = keyFn ? keyFn(req) : req.ip || req.socket?.remoteAddress || 'unknown';
    const mapKey = `${bucket}:${rawKey}`;

    const entry = buckets.get(mapKey) || [];
    const fresh = entry.filter((ts) => now - ts < windowMs);

    if (fresh.length >= limit) {
      const oldest = fresh[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', '0');
      buckets.set(mapKey, fresh);
      return res.status(429).json({
        error: 'Too many requests. Please wait before trying again.',
        retryAfterSec,
      });
    }

    fresh.push(now);
    buckets.set(mapKey, fresh);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - fresh.length)));

    if (buckets.size > 5000) {
      for (const [k, list] of buckets.entries()) {
        if (list.every((ts) => now - ts >= windowMs)) {
          buckets.delete(k);
        }
      }
    }

    return next();
  };
}

function resetRateLimits() {
  buckets.clear();
}

module.exports = {
  createRateLimiter,
  resetRateLimits,
};
