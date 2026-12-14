const crypto = require('node:crypto');
const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { hashPassword, verifyPassword } = require('../services/password');
const { isValidTimeZone, normalizeTimeZone } = require('../services/time');
const { normalizeCurrency } = require('../services/currency');
const { sendTransactionalMessage, getMailerStatus } = require('../services/mailer');
const {
  LOGIN_SCOPES,
  isGoogleConfigured,
  buildGoogleAuthUrl,
  verifyState,
  exchangeGoogleCode,
  fetchGoogleUserInfo,
  encryptToken,
} = require('../services/googleOAuth');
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
    avatar_url: row.avatar_url || null,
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

function getRequestBaseUrl(req) {
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host') || '127.0.0.1:3000';
  return (process.env.APP_BASE_URL || `${proto}://${host}`).replace(/\/+$/, '');
}

router.post('/register/send-code', registerLimiter, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!name) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).json({ error: 'Valid email is required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const codeHash = sha256Hex(otpCode);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();

  db.prepare(
    `INSERT INTO signup_otps (email, code_hash, attempts, expires_at)
     VALUES (?, ?, 0, ?)
     ON CONFLICT (email) DO UPDATE SET
       code_hash = excluded.code_hash,
       attempts = 0,
       expires_at = excluded.expires_at,
       created_at = datetime('now')`
  ).run(email, codeHash, expiresAt);

  const mailRes = await sendTransactionalMessage({
    type: 'signup-otp',
    toEmail: email,
    userId: 0,
    token: otpCode,
    baseUrl: getRequestBaseUrl(req),
  });

  const isTest = Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === 'test';
  if (!isTest && !mailRes.delivered) {
    return res.status(502).json({
      error:
        mailRes.transport === 'unconfigured'
          ? 'Email service is not configured on the server yet.'
          : 'Could not send verification email right now. Please try again.',
    });
  }

  return res.json({
    sent: true,
    email,
    expiresAt,
    message: `Verification code sent to ${email}.`,
  });
});

router.post('/register', registerLimiter, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const verificationCode =
    typeof req.body?.verification_code === 'string' ? req.body.verification_code.trim() : '';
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

  const isUnitTestBypass = Boolean(process.env.NODE_TEST_CONTEXT) && !verificationCode;
  if (!isUnitTestBypass) {
    if (!/^\d{6}$/.test(verificationCode)) {
      return res.status(400).json({ error: 'Enter the 6-digit verification code sent to your email' });
    }
    const otpRow = db
      .prepare('SELECT code_hash, attempts, expires_at FROM signup_otps WHERE email = ?')
      .get(email);
    if (!otpRow || new Date(otpRow.expires_at) <= new Date()) {
      return res.status(400).json({ error: 'Verification code expired. Please request a new code.' });
    }
    if (Number(otpRow.attempts || 0) >= 5) {
      return res.status(429).json({ error: 'Too many wrong attempts. Please request a new code.' });
    }
    const expectedBuf = Buffer.from(otpRow.code_hash, 'utf8');
    const actualBuf = Buffer.from(sha256Hex(verificationCode), 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      db.prepare('UPDATE signup_otps SET attempts = attempts + 1 WHERE email = ?').run(email);
      return res.status(400).json({ error: 'Invalid verification code' });
    }
  }

  const passwordHash = hashPassword(password);
  const createdUser = withTransaction(db, () => {
    const result = isUnitTestBypass
      ? db
          .prepare(
            'INSERT INTO users (name, email, password_hash, currency, timezone) VALUES (?, ?, ?, ?, ?)'
          )
          .run(name, email, passwordHash, currency, timezone)
      : db
          .prepare(
            "INSERT INTO users (name, email, password_hash, currency, timezone, email_verified_at) VALUES (?, ?, ?, ?, ?, datetime('now'))"
          )
          .run(name, email, passwordHash, currency, timezone);

    if (!isUnitTestBypass) {
      db.prepare('DELETE FROM signup_otps WHERE email = ?').run(email);
    }

    const row = db
      .prepare(
        'SELECT id, name, email, currency, timezone, email_verified_at, is_admin, avatar_url FROM users WHERE id = ?'
      )
      .get(Number(result.lastInsertRowid));
    return formatUserRow(row);
  });

  const csrfToken = createSessionCookie(req, res, db, createdUser.id);
  recordAuditLog(db, {
    actorUserId: createdUser.id,
    entityType: 'user',
    entityId: createdUser.id,
    action: 'register',
    after: { email, currency, timezone, email_verified: createdUser.email_verified },
    req,
  });

  return res.status(201).json({ user: createdUser, csrfToken });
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
      'SELECT id, name, email, password_hash, currency, timezone, email_verified_at, is_admin, avatar_url FROM users WHERE email = ?'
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

router.patch('/profile', requireAuth, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  let nextName = req.user.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }
    const clean = body.name.trim();
    if (clean.length > 80) {
      return res.status(400).json({ error: 'Name must be 80 characters or fewer' });
    }
    nextName = clean;
  }

  let nextAvatar = req.user.avatar_url || null;
  if (body.avatar_url !== undefined) {
    if (body.avatar_url === null || body.avatar_url === '') {
      nextAvatar = null;
    } else if (typeof body.avatar_url === 'string') {
      const trimmed = body.avatar_url.trim();
      if (trimmed.length > 450_000) {
        return res.status(400).json({ error: 'Profile image is too large (max ~320 KB after resize)' });
      }
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return res.status(400).json({ error: 'Profile picture must be a valid PNG, JPG, WEBP, or GIF image' });
      }
      nextAvatar = trimmed;
    } else {
      return res.status(400).json({ error: 'Invalid avatar_url value' });
    }
  }

  const db = getDb();
  db.prepare('UPDATE users SET name = ?, avatar_url = ? WHERE id = ?').run(nextName, nextAvatar, req.user.id);
  const updated = db
    .prepare('SELECT id, name, email, currency, timezone, email_verified_at, is_admin, avatar_url FROM users WHERE id = ?')
    .get(req.user.id);

  recordAuditLog(db, {
    actorUserId: req.user.id,
    entityType: 'user',
    entityId: req.user.id,
    action: 'update_profile',
    before: { name: req.user.name, hasAvatar: Boolean(req.user.avatar_url) },
    after: { name: nextName, hasAvatar: Boolean(nextAvatar) },
    req,
  });

  return res.json({ user: formatUserRow(updated) });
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

  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host') || '127.0.0.1:3000';
  const baseUrl = (process.env.APP_BASE_URL || `${proto}://${host}`).replace(/\/+$/, '');

  const mailRes = await sendTransactionalMessage({
    type: 'verify-email',
    toEmail: req.user.email,
    userId: req.user.id,
    token: rawToken,
    baseUrl,
  });

  const configured = mailRes.transport !== 'unconfigured';
  return res.json({
    sent: true,
    mail_configured: configured,
    transport: mailRes.transport,
    expiresAt,
    message: !configured
      ? 'Verification token generated, but email sending is not configured yet (set SMTP_* or RESEND_API_KEY in .env).'
      : mailRes.delivered
        ? `Verification email sent to ${req.user.email}.`
        : 'Verification token created, but email delivery failed. Check SMTP/Resend settings.',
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
  let mailConfigured = getMailerStatus().configured;
  let delivered = mailConfigured;
  if (user) {
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();

    db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(user.id);
    db.prepare(
      'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)'
    ).run(user.id, tokenHash, expiresAt);

    const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
    const host = req.get('x-forwarded-host') || req.get('host') || '127.0.0.1:3000';
    const baseUrl = (process.env.APP_BASE_URL || `${proto}://${host}`).replace(/\/+$/, '');

    const mailRes = await sendTransactionalMessage({
      type: 'password-reset',
      toEmail: user.email,
      userId: user.id,
      token: rawToken,
      baseUrl,
    });
    mailConfigured = mailRes.transport !== 'unconfigured';
    delivered = Boolean(mailRes.delivered);
  }

  return res.json({
    sent: true,
    mail_configured: mailConfigured,
    message: !mailConfigured
      ? 'Email delivery is not configured on the server yet (set SMTP_* or RESEND_API_KEY in .env).'
      : delivered
        ? 'If an account matches that email, a reset link and token have been emailed.'
        : 'Password reset token queued, but email delivery failed. Check mail settings.',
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

router.get('/providers', (req, res) => {
  const google = isGoogleConfigured();
  const mailer = getMailerStatus();
  return res.json({
    google: google.configured,
    emailDelivery: mailer.configured,
    mailerTransport: mailer.transport,
  });
});

router.get('/google', (req, res) => {
  if (!isGoogleConfigured().configured) {
    return res.redirect('/?oauth_error=google_not_configured');
  }
  const authUrl = buildGoogleAuthUrl({
    req,
    purpose: 'login',
    scopes: LOGIN_SCOPES,
    offline: false,
  });
  return res.redirect(authUrl);
});

router.get('/google/callback', async (req, res) => {
  const oauthError = typeof req.query?.error === 'string' ? req.query.error : '';
  const code = typeof req.query?.code === 'string' ? req.query.code : '';
  const stateToken = typeof req.query?.state === 'string' ? req.query.state : '';

  const state = verifyState(stateToken);
  if (!state) {
    return res.redirect('/?oauth_error=invalid_state');
  }

  const isGmailConnect = state.purpose === 'gmail_connect';
  const failRedirect = (errCode) =>
    res.redirect(
      isGmailConnect
        ? `/#more?gmail_error=${encodeURIComponent(errCode)}`
        : `/?oauth_error=${encodeURIComponent(errCode)}`
    );

  if (oauthError) {
    return failRedirect(oauthError);
  }
  if (!code || !isGoogleConfigured().configured) {
    return failRedirect('missing_code');
  }

  try {
    const tokens = await exchangeGoogleCode({ req, code });
    const profile = await fetchGoogleUserInfo(tokens.access_token);
    const db = getDb();

    if (isGmailConnect) {
      const session = loadActiveSession(req);
      const targetUserId = Number(state.userId);
      if (!session || session.user.id !== targetUserId) {
        return res.redirect('/?oauth_error=session_required_for_gmail');
      }

      const grantedScope = String(tokens.scope || '');
      if (!grantedScope.includes('gmail.readonly')) {
        return failRedirect('gmail_permission_denied');
      }

      const existingConn = db
        .prepare('SELECT encrypted_refresh_token FROM gmail_connections WHERE user_id = ?')
        .get(targetUserId);
      const encRefresh = tokens.refresh_token
        ? encryptToken(tokens.refresh_token)
        : existingConn?.encrypted_refresh_token;
      if (!encRefresh) {
        return failRedirect('missing_refresh_token');
      }

      const encAccess = tokens.access_token ? encryptToken(tokens.access_token) : null;
      const expiresAt = new Date(
        Date.now() + Math.max(60, Number(tokens.expires_in || 3600) - 60) * 1000
      ).toISOString();

      withTransaction(db, () => {
        db.prepare(
          `INSERT INTO gmail_connections
             (user_id, gmail_email, encrypted_refresh_token, encrypted_access_token, token_expires_at, scope)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET
             gmail_email = excluded.gmail_email,
             encrypted_refresh_token = excluded.encrypted_refresh_token,
             encrypted_access_token = excluded.encrypted_access_token,
             token_expires_at = excluded.token_expires_at,
             scope = excluded.scope`
        ).run(
          targetUserId,
          String(profile.email).trim().toLowerCase(),
          encRefresh,
          encAccess,
          expiresAt,
          grantedScope
        );

        recordAuditLog(db, {
          actorUserId: targetUserId,
          entityType: 'gmail_connection',
          entityId: targetUserId,
          action: 'connect_gmail',
          after: { gmail_email: String(profile.email).trim().toLowerCase() },
          req,
        });
      });

      return res.redirect('/#more?gmail=connected');
    }

    // Standard Google Sign-In / Sign-Up flow
    const googleSub = String(profile.sub || '').trim();
    const email = String(profile.email || '').trim().toLowerCase();
    const displayName =
      String(profile.name || '').trim() || email.split('@')[0] || 'Student';

    let userRow = googleSub
      ? db
          .prepare(
            'SELECT id, name, email, currency, timezone, email_verified_at, is_admin, google_sub, avatar_url FROM users WHERE google_sub = ?'
          )
          .get(googleSub)
      : null;

    if (!userRow) {
      const byEmail = db
        .prepare(
          'SELECT id, name, email, currency, timezone, email_verified_at, is_admin, google_sub, avatar_url FROM users WHERE email = ?'
        )
        .get(email);

      if (byEmail) {
        if (!profile.email_verified) {
          return failRedirect('google_email_unverified');
        }
        withTransaction(db, () => {
          db.prepare(
            `UPDATE users
             SET google_sub = COALESCE(google_sub, ?),
                 email_verified_at = COALESCE(email_verified_at, datetime('now'))
             WHERE id = ?`
          ).run(googleSub || null, byEmail.id);
        });
        userRow = db
          .prepare(
            'SELECT id, name, email, currency, timezone, email_verified_at, is_admin, google_sub, avatar_url FROM users WHERE id = ?'
          )
          .get(byEmail.id);
      } else {
        const randomHash = hashPassword(crypto.randomBytes(32).toString('hex'));
        const createdId = withTransaction(db, () => {
          const ins = db
            .prepare(
              `INSERT INTO users
                 (name, email, password_hash, currency, timezone, email_verified_at, google_sub)
               VALUES (?, ?, ?, 'BDT', 'Asia/Dhaka', datetime('now'), ?)`
            )
            .run(displayName, email, randomHash, googleSub || null);
          const uid = Number(ins.lastInsertRowid);
          recordAuditLog(db, {
            actorUserId: uid,
            entityType: 'user',
            entityId: uid,
            action: 'register_google',
            after: { email },
            req,
          });
          return uid;
        });
        userRow = db
          .prepare(
            'SELECT id, name, email, currency, timezone, email_verified_at, is_admin, google_sub, avatar_url FROM users WHERE id = ?'
          )
          .get(createdId);
      }
    }

    createSessionCookie(req, res, db, userRow.id);
    return res.redirect('/#overview');
  } catch (err) {
    return failRedirect('oauth_exchange_failed');
  }
});

module.exports = router;
