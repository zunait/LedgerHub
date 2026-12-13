const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

router.get('/', (req, res) => {
  if (!req.user?.is_admin) {
    return res.status(403).json({ error: 'Admin access required' });
  }

  const rawLimit = Number(req.query.limit || 40);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 40;

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, actor_user_id, entity_type, entity_id, action, before_json, after_json, request_id, created_at
       FROM audit_logs
       WHERE actor_user_id = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(req.user.id, limit);

  const logs = rows.map((row) => ({
    id: row.id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    action: row.action,
    before: row.before_json ? JSON.parse(row.before_json) : null,
    after: row.after_json ? JSON.parse(row.after_json) : null,
    request_id: row.request_id,
    created_at: row.created_at,
  }));

  return res.json({ logs });
});

module.exports = router;
