const crypto = require('node:crypto');
const { getDb } = require('../db/database');

const IDEMPOTENT_METHODS = new Set(['POST', 'PATCH', 'PUT']);

/**
 * Enforces Idempotency-Key deduplication on authenticated mutating requests.
 * Replays identical stored responses; returns 409 if the same key is reused with a different payload.
 */
function idempotencyMiddleware(req, res, next) {
  if (!req.user?.id || !IDEMPOTENT_METHODS.has(req.method)) {
    return next();
  }

  const rawKey = req.get('idempotency-key');
  if (rawKey === undefined) {
    return next();
  }

  const key = String(rawKey).trim();
  if (!key || key.length > 128) {
    return res.status(400).json({ error: 'Invalid Idempotency-Key header' });
  }

  const reqPath = req.originalUrl.split('?')[0];
  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(req.body ?? {}))
    .digest('hex');

  const db = getDb();
  const existing = db
    .prepare(
      `SELECT request_hash, status_code, response_json, expires_at
       FROM idempotency_keys
       WHERE user_id = ? AND key = ? AND method = ? AND path = ?`
    )
    .get(req.user.id, key, req.method, reqPath);

  if (existing && new Date(existing.expires_at) > new Date()) {
    if (existing.request_hash !== requestHash) {
      return res
        .status(409)
        .json({ error: 'Idempotency-Key already used with a different request payload' });
    }
    res.setHeader('X-Idempotent-Replayed', 'true');
    return res.status(existing.status_code).json(JSON.parse(existing.response_json));
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    const statusCode = res.statusCode || 200;
    if (statusCode < 500) {
      try {
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        db.prepare(
          `INSERT INTO idempotency_keys
             (user_id, key, method, path, request_hash, status_code, response_json, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, key, method, path) DO UPDATE SET
             request_hash = excluded.request_hash,
             status_code = excluded.status_code,
             response_json = excluded.response_json,
             expires_at = excluded.expires_at`
        ).run(
          req.user.id,
          key,
          req.method,
          reqPath,
          requestHash,
          statusCode,
          JSON.stringify(body ?? {}),
          expiresAt
        );
      } catch {
        // Never crash response delivery if key caching fails transiently
      }
    }
    return originalJson(body);
  };

  return next();
}

module.exports = {
  idempotencyMiddleware,
};
