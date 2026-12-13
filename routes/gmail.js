const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const {
  GMAIL_SCOPES,
  isGoogleConfigured,
  buildGoogleAuthUrl,
} = require('../services/googleOAuth');
const { getGeminiConfig, syncUserGmail } = require('../services/gmailSync');
const { parsePositiveInt } = require('../services/validators');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

router.use(requireAuth);

router.get('/status', (req, res) => {
  const db = getDb();
  const google = isGoogleConfigured();
  const gemini = getGeminiConfig();

  const conn = db
    .prepare(
      `SELECT gmail_email, auto_sync_enabled, last_synced_at, created_at
       FROM gmail_connections
       WHERE user_id = ?`
    )
    .get(req.user.id);

  const recentEmails = db
    .prepare(
      `SELECT id, gmail_message_id, subject, sender, received_at, status, is_subscription,
              amount_cents, currency, category, expense_id, recurring_id, ai_summary, created_at
       FROM gmail_synced_emails
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 12`
    )
    .all(req.user.id);

  return res.json({
    googleConfigured: google.configured,
    geminiConfigured: gemini.configured,
    geminiModel: gemini.model,
    connected: Boolean(conn),
    gmailEmail: conn?.gmail_email || null,
    autoSyncEnabled: Boolean(conn?.auto_sync_enabled),
    lastSyncedAt: conn?.last_synced_at || null,
    recentEmails,
  });
});

router.get('/connect', (req, res) => {
  if (!isGoogleConfigured().configured) {
    return res.redirect('/#more?gmail_error=google_not_configured');
  }
  const authUrl = buildGoogleAuthUrl({
    req,
    purpose: 'gmail_connect',
    userId: req.user.id,
    scopes: GMAIL_SCOPES,
    offline: true,
  });
  return res.redirect(authUrl);
});

router.post('/sync', async (req, res) => {
  const mode = req.body?.mode === 'previous' ? 'previous' : 'new';
  const daysBack = [7, 30, 90].includes(Number(req.body?.days_back))
    ? Number(req.body.days_back)
    : 30;
  const maxResults = Math.min(25, Math.max(1, Number(req.body?.max_results) || 15));

  const gemini = getGeminiConfig();
  if (!gemini.configured) {
    return res.status(400).json({
      error: 'GEMINI_API_KEY is not configured on the server yet.',
    });
  }

  try {
    const db = getDb();
    const summary = await syncUserGmail(db, req.user, {
      mode,
      daysBack,
      maxResults,
      req,
    });
    return res.json(summary);
  } catch (err) {
    const status = err?.status && err.status >= 400 ? err.status : 500;
    return res.status(status).json({ error: err.message || 'Gmail sync failed' });
  }
});

router.delete('/synced/:id', (req, res) => {
  const syncedId = parsePositiveInt(req.params.id);
  if (!syncedId) {
    return res.status(400).json({ error: 'Invalid synced item ID' });
  }

  const db = getDb();
  const row = db
    .prepare(
      'SELECT id, user_id, expense_id, status FROM gmail_synced_emails WHERE id = ? AND user_id = ?'
    )
    .get(syncedId, req.user.id);

  if (!row) {
    return res.status(404).json({ error: 'Synced email record not found' });
  }

  withTransaction(db, () => {
    if (row.expense_id) {
      db.prepare(
        "UPDATE personal_expenses SET voided_at = COALESCE(voided_at, datetime('now')) WHERE id = ? AND user_id = ?"
      ).run(row.expense_id, req.user.id);
    }
    db.prepare(
      "UPDATE gmail_synced_emails SET status = 'ignored', expense_id = NULL WHERE id = ? AND user_id = ?"
    ).run(row.id, req.user.id);
  });

  return res.json({ undone: true });
});

router.delete('/connection', (req, res) => {
  const db = getDb();
  const resDel = db.prepare('DELETE FROM gmail_connections WHERE user_id = ?').run(req.user.id);
  if (resDel.changes > 0) {
    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'gmail_connection',
      entityId: req.user.id,
      action: 'disconnect_gmail',
      req,
    });
  }
  return res.json({ disconnected: true });
});

module.exports = router;
