const { getDb } = require('../db/database');

const SESSION_COOKIE = 'ledgerhub_sid';

/**
 * Parses a raw HTTP Cookie header into a key/value map.
 */
function parseCookies(cookieHeader = '') {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

/**
 * Verifies the session cookie against SQLite and attaches req.user.
 */
function requireAuth(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE];
  if (!sid) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.email, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(sid);

  if (!row) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  if (new Date(row.expires_at) <= new Date()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  req.user = { id: row.id, name: row.name, email: row.email };
  req.sessionId = sid;
  return next();
}

module.exports = {
  SESSION_COOKIE,
  parseCookies,
  requireAuth,
};
