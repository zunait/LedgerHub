const crypto = require('node:crypto');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function constantTimeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies the per-session Synchronizer CSRF token on authenticated state-changing requests.
 */
function requireCsrf(req, res, next) {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }

  if (!req.sessionId || !req.csrfToken) {
    return next();
  }

  const headerToken = req.get('x-csrf-token');
  if (!constantTimeMatch(headerToken, req.csrfToken)) {
    return res.status(403).json({ error: 'Invalid or missing CSRF token' });
  }

  return next();
}

module.exports = {
  requireCsrf,
  constantTimeMatch,
};
