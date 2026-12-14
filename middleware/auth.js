const crypto = require('node:crypto');
const { getDb } = require('../db/database');
const { requireCsrf } = require('./csrf');
const { normalizeTimeZone } = require('../services/time');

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

function isAdminUser(row) {
  if (!row) return false;
  if (Boolean(row.is_admin)) return true;
  const adminList = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return adminList.includes(String(row.email || '').trim().toLowerCase());
}

/**
 * Loads an active session row for the current request, backfilling a CSRF token if needed.
 */
function loadActiveSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE];
  if (!sid) return null;

  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.currency, u.timezone, u.email_verified_at, u.is_admin, u.avatar_url,
              s.expires_at, s.csrf_token, s.last_seen_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(sid);

  if (!row) return null;

  if (new Date(row.expires_at) <= new Date()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    return null;
  }

  let csrfToken = row.csrf_token;
  if (!csrfToken) {
    csrfToken = crypto.randomBytes(24).toString('hex');
    db.prepare('UPDATE sessions SET csrf_token = ? WHERE id = ?').run(csrfToken, sid);
  }

  // Throttle last_seen_at updates to at most once per minute
  const lastSeenMs = row.last_seen_at ? Date.parse(`${row.last_seen_at}Z`) : 0;
  if (!lastSeenMs || Date.now() - lastSeenMs > 60_000) {
    db.prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?").run(sid);
  }

  return {
    sid,
    csrfToken,
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      currency: row.currency || 'USD',
      timezone: normalizeTimeZone(row.timezone),
      email_verified: Boolean(row.email_verified_at),
      email_verified_at: row.email_verified_at || null,
      is_admin: isAdminUser(row),
      avatar_url: row.avatar_url || null,
    },
  };
}

/**
 * Verifies the session cookie against SQLite, attaches req.user, and enforces CSRF on mutations.
 */
function requireAuth(req, res, next) {
  const session = loadActiveSession(req);
  if (!session) {
    const cookies = parseCookies(req.headers.cookie);
    const statusMsg = cookies[SESSION_COOKIE]
      ? 'Invalid or expired session'
      : 'Authentication required';
    return res.status(401).json({ error: statusMsg });
  }

  req.user = session.user;
  req.sessionId = session.sid;
  req.csrfToken = session.csrfToken;
  return requireCsrf(req, res, next);
}

module.exports = {
  SESSION_COOKIE,
  parseCookies,
  isAdminUser,
  loadActiveSession,
  requireAuth,
};
