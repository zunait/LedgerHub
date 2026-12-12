const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { getMonthInTimeZone } = require('../services/time');
const { getFxMicrosForCurrency } = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

router.use(requireAuth);
router.use(idempotencyMiddleware);

function resolveMonth(rawMonth, timezone = 'UTC') {
  if (rawMonth === undefined || rawMonth === '') {
    return getMonthInTimeZone(timezone);
  }
  return typeof rawMonth === 'string' && MONTH_REGEX.test(rawMonth) ? rawMonth : null;
}

function parsePositiveId(raw) {
  const str = String(raw ?? '');
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

router.get('/', (req, res) => {
  const month = resolveMonth(req.query.month, req.user.timezone);
  if (!month) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, user_id, title, amount_cents, category, day_of_month, last_logged_month, created_at
       FROM recurring_expenses
       WHERE user_id = ?
       ORDER BY day_of_month ASC, id DESC`
    )
    .all(req.user.id);

  const recurring = rows.map((r) => ({
    ...r,
    loggedThisMonth: r.last_logged_month === month,
  }));

  return res.json({ month, recurring });
});

router.post('/', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const amountCents = body.amount_cents;
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  const dayOfMonth = body.day_of_month !== undefined ? Number(body.day_of_month) : 1;

  if (!title || title.length > 80) {
    return res.status(400).json({ error: 'title is required (max 80 chars)' });
  }
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return res.status(400).json({ error: 'amount_cents must be a positive integer' });
  }
  if (!category) {
    return res.status(400).json({ error: 'category is required' });
  }
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
    return res.status(400).json({ error: 'day_of_month must be between 1 and 31' });
  }

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO recurring_expenses (user_id, title, amount_cents, category, day_of_month)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(req.user.id, title, amountCents, category, dayOfMonth);

  const created = db
    .prepare(
      `SELECT id, user_id, title, amount_cents, category, day_of_month, last_logged_month, created_at
       FROM recurring_expenses
       WHERE id = ?`
    )
    .get(Number(result.lastInsertRowid));

  return res.status(201).json({ item: { ...created, loggedThisMonth: false } });
});

router.post('/:id/log', (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid recurring bill ID' });
  }

  const month = resolveMonth(req.body?.month || req.query.month, req.user.timezone);
  if (!month) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, user_id, title, amount_cents, category, day_of_month, last_logged_month
       FROM recurring_expenses
       WHERE id = ? AND user_id = ?`
    )
    .get(id, req.user.id);

  if (!row) {
    return res.status(404).json({ error: 'Recurring bill not found' });
  }

  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clampedDay = Math.min(Number(row.day_of_month), daysInMonth);
  const expenseDate = `${month}-${String(clampedDay).padStart(2, '0')}`;
  const currency = req.user.currency || 'USD';
  const fxMicros = getFxMicrosForCurrency(currency);

  const expenseId = withTransaction(db, () => {
    const ins = db
      .prepare(
        `INSERT INTO personal_expenses
           (user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(req.user.id, row.amount_cents, currency, fxMicros, row.category, row.title, expenseDate);
    const createdId = Number(ins.lastInsertRowid);

    db.prepare('UPDATE recurring_expenses SET last_logged_month = ? WHERE id = ? AND user_id = ?').run(
      month,
      id,
      req.user.id
    );

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'personal_expense',
      entityId: createdId,
      action: 'log_recurring',
      after: { recurringId: id, month, amount_cents: row.amount_cents, currency },
      req,
    });
    return createdId;
  });

  const expense = db
    .prepare(
      `SELECT id, user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date, created_at
       FROM personal_expenses
       WHERE id = ?`
    )
    .get(expenseId);

  return res.status(201).json({ expense, loggedMonth: month });
});

router.delete('/:id', (req, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Invalid recurring bill ID' });
  }

  const db = getDb();
  const result = db
    .prepare('DELETE FROM recurring_expenses WHERE id = ? AND user_id = ?')
    .run(id, req.user.id);

  if (result.changes === 0) {
    return res.status(404).json({ error: 'Recurring bill not found' });
  }

  return res.json({ deleted: true });
});

module.exports = router;
