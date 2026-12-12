const crypto = require('node:crypto');
const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { hashPassword, verifyPassword } = require('../services/password');
const { isValidTimeZone, normalizeTimeZone } = require('../services/time');
const { normalizeCurrency } = require('../services/currency');
const { sendTransactionalMessage } = require('../services/mailer');
const { recordAuditLog } = require('../services/audit');
const { createRateLimiter } = require('../middleware/rateLimit');
const { requireCsrf } = require('../middleware/csrf');
const { SESSION_COOKIE, isAdminUser, loadActiveSession, requireAuth } = require('../middleware/auth');

const router = express.Router();

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_TTL_MS = 15 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const getAuthLimit = () => {
  const envVal = Number(process.env.RATE_LIMIT_AUTH_MAX);
  return Number.isInteger(envVal) && envVal > 0 ? envVal : 25;
};

const loginLimiter = createRateLimiter({ bucket: 'auth-login', max: getAuthLimit });
const registerLimiter = createRateLimiter({ bucket: 'auth-register', max: getAuthLimit });
const recoveryLimiter = createRateLimiter({
  bucket: 'auth-recovery',
  max: () => {
    const envVal = Number(process.env.RATE_LIMIT_RECOVERY_MAX);
    return Number.isInteger(envVal) && envVal > 0 ? envVal : 10;
  },
});

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function formatUserRow(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    currency: row.currency || 'USD',
    timezone: normalizeTimeZone(row.timezone),
    email_verified: Boolean(row.email_verified_at),
    email_verified_at: row.email_verified_at || null,
    is_admin: isAdminUser(row),
  };
}

function createSessionCookie(req, res, db, userId) {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const userAgent = String(req.get('user-agent') || '').slice(0, 200);
  const ipAddress = String(req.ip || req.socket?.remoteAddress || '').slice(0, 64);

  db.prepare(
    `INSERT INTO sessions (id, user_id, expires_at, csrf_token, user_agent, ip_address, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(sessionId, userId, expiresAt, csrfToken, userAgent, ipAddress);

  res.cookie(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(req.secure || req.get('x-forwarded-proto') === 'https'),
    path: '/',
    maxAge: SESSION_TTL_MS,
  });

  return csrfToken;
}

router.post('/register', registerLimiter, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const rawTz = req.body?.timezone;

  if (!name) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).json({ error: 'Valid email is required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const currency =
    req.body?.currency !== undefined ? normalizeCurrency(req.body.currency) : 'USD';
  if (!currency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }

  let timezone = 'UTC';
  if (rawTz !== undefined && rawTz !== '') {
    if (!isValidTimeZone(rawTz)) {
      return res.status(400).json({ error: 'Invalid timezone identifier' });
    }
    timezone = rawTz.trim();
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  const passwordHash = hashPassword(password);
  const result = db
    .prepare(
      'INSERT INTO users (name, email, password_hash, currency, timezone) VALUES (?, ?, ?, ?, ?)'
    )
    .run(name, email, passwordHash, currency, timezone);

  const user = {
    id: Number(result.lastInsertRowid),
    name,
    email,
    currency,
    timezone,
    email_verified: false,
    email_verified_at: null,
    is_admin: isAdminUser({ email, is_admin: 0 }),
  };

  const csrfToken = createSessionCookie(req, res, db, user.id);
  recordAuditLog(db, {
    actorUserId: user.id,
    entityType: 'user',
    entityId: user.id,
    action: 'register',
    after: { email, currency, timezone },
    req,
  });

  return res.status(201).json({ user, csrfToken });
});

router.post('/login', loginLimiter, (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const db = getDb();
  const userRow = db
    .prepare(
      'SELECT id, name, email, password_hash, currency, timezone, email_verified_at, is_admin FROM users WHERE email = ?'
    )
    .get(email);

  if (!userRow || !verifyPassword(password, userRow.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const csrfToken = createSessionCookie(req, res, db, userRow.id);
  return res.json({
    user: formatUserRow(userRow),
    csrfToken,
  });
});

router.post('/logout', (req, res, next) => {
  const session = loadActiveSession(req);
  if (session) {
    req.sessionId = session.sid;
    req.csrfToken = session.csrfToken;
    req.user = session.user;
    return requireCsrf(req, res, () => {
      const db = getDb();
      db.prepare('DELETE FROM sessions WHERE id = ?').run(session.sid);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      return res.json({ message: 'Logged out' });
    });
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  return res.json({ message: 'Logged out' });
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user, csrfToken: req.csrfToken });
});

router.patch('/currency', requireAuth, (req, res) => {
  const currency = normalizeCurrency(req.body?.currency);
  if (!currency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }

  const db = getDb();
  db.prepare('UPDATE users SET currency = ? WHERE id = ?').run(currency, req.user.id);
  recordAuditLog(db, {
    actorUserId: req.user.id,
    entityType: 'user',
    entityId: req.user.id,
    action: 'update_currency',
    before: { currency: req.user.currency },
    after: { currency },
    req,
  });

  return res.json({
    user: {
      ...req.user,
      currency,
    },
  });
});

router.patch('/timezone', requireAuth, (req, res) => {
  const rawTz = req.body?.timezone;
  if (!isValidTimeZone(rawTz)) {
    return res.status(400).json({ error: 'Invalid timezone identifier' });
  }
  const timezone = rawTz.trim();

  const db = getDb();
  db.prepare('UPDATE users SET timezone = ? WHERE id = ?').run(timezone, req.user.id);

  return res.json({
    user: {
      ...req.user,
      timezone,
    },
  });
});

router.post('/password', requireAuth, (req, res) => {
  const currentPassword =
    typeof req.body?.current_password === 'string' ? req.body.current_password : '';
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }

  const db = getDb();
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }

  const nextHash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
    req.user.id,
    req.sessionId
  );

  recordAuditLog(db, {
    actorUserId: req.user.id,
    entityType: 'user',
    entityId: req.user.id,
    action: 'change_password',
    req,
  });

  return res.json({ updated: true });
});

router.get('/sessions', requireAuth, (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, user_agent, ip_address, created_at, last_seen_at, expires_at
       FROM sessions
       WHERE user_id = ? AND expires_at > ?
       ORDER BY COALESCE(last_seen_at, created_at) DESC`
    )
    .all(req.user.id, new Date().toISOString());

  const sessions = rows.map((row) => ({
    id: `${row.id.slice(0, 8)}...`,
    session_ref: row.id.slice(0, 12),
    user_agent: row.user_agent || 'Unknown device',
    ip_address: row.ip_address || 'Unknown IP',
    created_at: row.created_at,
    last_seen_at: row.last_seen_at || row.created_at,
    expires_at: row.expires_at,
    is_current: row.id === req.sessionId,
  }));

  return res.json({ sessions });
});

router.delete('/sessions/:sessionRef', requireAuth, (req, res) => {
  const ref = String(req.params.sessionRef || '').trim();
  if (!/^[a-f0-9]{12,64}$/i.test(ref)) {
    return res.status(400).json({ error: 'Invalid session reference' });
  }

  const db = getDb();
  const target = db
    .prepare('SELECT id FROM sessions WHERE user_id = ? AND id LIKE ?')
    .get(req.user.id, `${ref}%`);

  if (!target) {
    return res.status(404).json({ error: 'Session not found' });
  }
  if (target.id === req.sessionId) {
    return res.status(409).json({ error: 'Use logout to end your current session' });
  }

  db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(target.id, req.user.id);
  return res.json({ revoked: true });
});

router.post('/verify-email/request', requireAuth, recoveryLimiter, async (req, res) => {
  const db = getDb();
  const rawToken = crypto.randomBytes(24).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();

  db.prepare('DELETE FROM email_verifications WHERE user_id = ? AND used_at IS NULL').run(
    req.user.id
  );
  db.prepare(
    'INSERT INTO email_verifications (user_id, token_hash, expires_at) VALUES (?, ?, ?)'
  ).run(req.user.id, tokenHash, expiresAt);

  await sendTransactionalMessage({
    type: 'verify-email',
    toEmail: req.user.email,
    userId: req.user.id,
    token: rawToken,
  });

  return res.json({
    sent: true,
    expiresAt,
    message: 'Verification token generated and queued.',
  });
});

router.post('/verify-email/confirm', recoveryLimiter, (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    return res.status(400).json({ error: 'Verification token is required' });
  }

  const db = getDb();
  const tokenHash = sha256Hex(token);
  const row = db
    .prepare(
      `SELECT id, user_id, expires_at, used_at
       FROM email_verifications
       WHERE token_hash = ?`
    )
    .get(tokenHash);

  if (!row || row.used_at || new Date(row.expires_at) <= new Date()) {
    return res.status(400).json({ error: 'Verification token is invalid or expired' });
  }

  withTransaction(db, () => {
    db.prepare("UPDATE email_verifications SET used_at = datetime('now') WHERE id = ?").run(row.id);
    db.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?").run(
      row.user_id
    );
    recordAuditLog(db, {
      actorUserId: row.user_id,
      entityType: 'user',
      entityId: row.user_id,
      action: 'verify_email',
      req,
    });
  });

  return res.json({ verified: true });
});

router.post('/forgot-password', recoveryLimiter, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).json({ error: 'Valid email is required' });
  }

  const db = getDb();
  const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
  if (user) {
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();

    db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(user.id);
    db.prepare(
      'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)'
    ).run(user.id, tokenHash, expiresAt);

    await sendTransactionalMessage({
      type: 'password-reset',
      toEmail: user.email,
      userId: user.id,
      token: rawToken,
    });
  }

  return res.json({
    sent: true,
    message: 'If an account matches that email, password reset instructions have been queued.',
  });
});

router.post('/reset-password', recoveryLimiter, (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

  if (!token) {
    return res.status(400).json({ error: 'Reset token is required' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }

  const db = getDb();
  const tokenHash = sha256Hex(token);
  const row = db
    .prepare(
      `SELECT id, user_id, expires_at, used_at
       FROM password_resets
       WHERE token_hash = ?`
    )
    .get(tokenHash);

  if (!row || row.used_at || new Date(row.expires_at) <= new Date()) {
    return res.status(400).json({ error: 'Reset token is invalid or expired' });
  }

  const nextHash = hashPassword(newPassword);
  withTransaction(db, () => {
    db.prepare("UPDATE password_resets SET used_at = datetime('now') WHERE id = ?").run(row.id);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, row.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
    recordAuditLog(db, {
      actorUserId: row.user_id,
      entityType: 'user',
      entityId: row.user_id,
      action: 'reset_password',
      req,
    });
  });

  return res.json({ reset: true });
});

module.exports = router;
