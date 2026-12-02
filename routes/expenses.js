const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function getCurrentUtcMonth() {
  return new Date().toISOString().slice(0, 7);
}

function isValidMonth(value) {
  return typeof value === 'string' && MONTH_REGEX.test(value);
}

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_REGEX.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function resolveOptionalMonthQuery(rawMonth) {
  if (rawMonth === undefined || rawMonth === '') {
    return { month: getCurrentUtcMonth(), error: null };
  }
  if (!isValidMonth(rawMonth)) {
    return { month: null, error: 'Invalid month format. Expected YYYY-MM' };
  }
  return { month: rawMonth, error: null };
}

function getSpentCentsForMonth(db, userId, month) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS spent_cents
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ?`
    )
    .get(userId, `${month}-%`);
  return Number(row?.spent_cents ?? 0);
}

function buildBudgetPayload(month, limitCents, spentCents) {
  if (limitCents === null || limitCents === undefined) {
    return {
      month,
      limit_cents: null,
      spent_cents: spentCents,
      percentUsed: 0,
      warningState: 'none',
    };
  }

  let percentUsed = 0;
  let warningState = 'none';

  if (limitCents === 0) {
    if (spentCents > 0) {
      percentUsed = 100;
      warningState = 'over_limit';
    }
  } else {
    percentUsed = Math.round((spentCents / limitCents) * 100);
    if (percentUsed >= 100) {
      warningState = 'over_limit';
    } else if (percentUsed >= 80) {
      warningState = 'near_limit';
    }
  }

  return {
    month,
    limit_cents: limitCents,
    spent_cents: spentCents,
    percentUsed,
    warningState,
  };
}

router.use(requireAuth);

router.get('/', (req, res) => {
  const { month } = req.query;
  const db = getDb();

  if (month !== undefined && month !== '') {
    if (!isValidMonth(month)) {
      return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
    }
    const expenses = db
      .prepare(
        `SELECT id, user_id, amount_cents, category, note, expense_date, created_at
         FROM personal_expenses
         WHERE user_id = ? AND expense_date LIKE ?
         ORDER BY expense_date DESC, id DESC`
      )
      .all(req.user.id, `${month}-%`);
    return res.json({ expenses });
  }

  const expenses = db
    .prepare(
      `SELECT id, user_id, amount_cents, category, note, expense_date, created_at
       FROM personal_expenses
       WHERE user_id = ?
       ORDER BY expense_date DESC, id DESC`
    )
    .all(req.user.id);
  return res.json({ expenses });
});

router.post('/', (req, res) => {
  const { amount_cents: amountCents, category, expense_date: expenseDate, note } = req.body ?? {};

  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return res.status(400).json({ error: 'amount_cents must be a positive integer' });
  }

  const cleanCategory = typeof category === 'string' ? category.trim() : '';
  if (!cleanCategory) {
    return res.status(400).json({ error: 'category is required' });
  }

  if (!isValidDate(expenseDate)) {
    return res.status(400).json({ error: 'expense_date must be a valid YYYY-MM-DD date' });
  }

  if (note !== undefined && typeof note !== 'string') {
    return res.status(400).json({ error: 'note must be a string' });
  }
  const cleanNote = note === undefined ? '' : note.trim();

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO personal_expenses (user_id, amount_cents, category, note, expense_date)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(req.user.id, amountCents, cleanCategory, cleanNote, expenseDate);

  const expense = db
    .prepare(
      `SELECT id, user_id, amount_cents, category, note, expense_date, created_at
       FROM personal_expenses
       WHERE id = ?`
    )
    .get(Number(result.lastInsertRowid));

  return res.status(201).json({ expense });
});

router.get('/budget', (req, res) => {
  const { month, error } = resolveOptionalMonthQuery(req.query.month);
  if (error) {
    return res.status(400).json({ error });
  }

  const db = getDb();
  const budgetRow = db
    .prepare('SELECT limit_cents FROM budgets WHERE user_id = ? AND month = ?')
    .get(req.user.id, month);

  const limitCents = budgetRow ? Number(budgetRow.limit_cents) : null;
  const spentCents = getSpentCentsForMonth(db, req.user.id, month);

  return res.json(buildBudgetPayload(month, limitCents, spentCents));
});

router.put('/budget', (req, res) => {
  const { month, limit_cents: limitCents } = req.body ?? {};

  if (!isValidMonth(month)) {
    return res.status(400).json({ error: 'month must be a valid YYYY-MM string' });
  }
  if (!Number.isSafeInteger(limitCents) || limitCents < 0) {
    return res.status(400).json({ error: 'limit_cents must be a non-negative integer' });
  }

  const db = getDb();
  db.prepare(
    `INSERT INTO budgets (user_id, month, limit_cents)
     VALUES (?, ?, ?)
     ON CONFLICT (user_id, month) DO UPDATE SET limit_cents = excluded.limit_cents`
  ).run(req.user.id, month, limitCents);

  const spentCents = getSpentCentsForMonth(db, req.user.id, month);
  return res.json(buildBudgetPayload(month, limitCents, spentCents));
});

router.get('/summary', (req, res) => {
  const { month, error } = resolveOptionalMonthQuery(req.query.month);
  if (error) {
    return res.status(400).json({ error });
  }

  const db = getDb();
  const monthPattern = `${month}-%`;

  const totalCents = getSpentCentsForMonth(db, req.user.id, month);

  const byCategory = db
    .prepare(
      `SELECT category, SUM(amount_cents) AS total_cents
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ?
       GROUP BY category
       ORDER BY total_cents DESC, category ASC`
    )
    .all(req.user.id, monthPattern)
    .map((row) => ({
      category: row.category,
      total_cents: Number(row.total_cents),
    }));

  const dailySeries = db
    .prepare(
      `SELECT expense_date AS date, SUM(amount_cents) AS total_cents
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ?
       GROUP BY expense_date
       ORDER BY expense_date ASC`
    )
    .all(req.user.id, monthPattern)
    .map((row) => ({
      date: row.date,
      total_cents: Number(row.total_cents),
    }));

  return res.json({
    month,
    total_cents: totalCents,
    byCategory,
    dailySeries,
  });
});

router.delete('/:id', (req, res) => {
  const idStr = req.params.id;
  if (!/^\d+$/.test(idStr)) {
    return res.status(400).json({ error: 'Invalid expense ID' });
  }
  const expenseId = Number(idStr);
  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    return res.status(400).json({ error: 'Invalid expense ID' });
  }

  const db = getDb();
  const result = db
    .prepare('DELETE FROM personal_expenses WHERE id = ? AND user_id = ?')
    .run(expenseId, req.user.id);

  if (result.changes === 0) {
    return res.status(404).json({ error: 'Expense not found' });
  }

  return res.json({ deleted: true });
});

module.exports = router;
