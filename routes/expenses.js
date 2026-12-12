const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { getMonthInTimeZone } = require('../services/time');
const {
  normalizeCurrency,
  getFxMicrosForCurrency,
  convertCents,
} = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const EXPENSE_COLUMNS =
  'id, user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date, replaces_id, version, created_at';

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

function resolveOptionalMonthQuery(rawMonth, timezone = 'UTC') {
  if (rawMonth === undefined || rawMonth === '') {
    return { month: getMonthInTimeZone(timezone), error: null };
  }
  if (!isValidMonth(rawMonth)) {
    return { month: null, error: 'Invalid month format. Expected YYYY-MM' };
  }
  return { month: rawMonth, error: null };
}

function formatExpenseRow(row, reportingCurrency) {
  const rowCurrency = row.currency || reportingCurrency || 'USD';
  const fxMicros = Number(row.fx_rate_micros || getFxMicrosForCurrency(rowCurrency));
  const amountCents = Number(row.amount_cents);
  const convertedAmountCents = convertCents(
    amountCents,
    rowCurrency,
    reportingCurrency,
    fxMicros
  );
  return {
    id: row.id,
    user_id: row.user_id,
    amount_cents: amountCents,
    currency: rowCurrency,
    fx_rate_micros: fxMicros,
    converted_amount_cents: convertedAmountCents,
    reporting_currency: reportingCurrency,
    category: row.category,
    note: row.note,
    expense_date: row.expense_date,
    replaces_id: row.replaces_id || null,
    version: Number(row.version || 1),
    created_at: row.created_at,
  };
}

function getSpentCentsForMonth(db, userId, month, reportingCurrency) {
  const rows = db
    .prepare(
      `SELECT amount_cents, currency, fx_rate_micros
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL`
    )
    .all(userId, `${month}-%`);

  return rows.reduce(
    (sum, r) =>
      sum +
      convertCents(r.amount_cents, r.currency || reportingCurrency, reportingCurrency, r.fx_rate_micros),
    0
  );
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
router.use(idempotencyMiddleware);

router.get('/', (req, res) => {
  const { month } = req.query;
  const db = getDb();
  const reportingCurrency = req.user.currency || 'USD';

  if (month !== undefined && month !== '') {
    if (!isValidMonth(month)) {
      return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
    }
    const rows = db
      .prepare(
        `SELECT ${EXPENSE_COLUMNS}
         FROM personal_expenses
         WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL
         ORDER BY expense_date DESC, id DESC`
      )
      .all(req.user.id, `${month}-%`);
    return res.json({
      expenses: rows.map((row) => formatExpenseRow(row, reportingCurrency)),
    });
  }

  const rows = db
    .prepare(
      `SELECT ${EXPENSE_COLUMNS}
       FROM personal_expenses
       WHERE user_id = ? AND voided_at IS NULL
       ORDER BY expense_date DESC, id DESC`
    )
    .all(req.user.id);
  return res.json({
    expenses: rows.map((row) => formatExpenseRow(row, reportingCurrency)),
  });
});

router.post('/', (req, res) => {
  const {
    amount_cents: amountCents,
    category,
    expense_date: expenseDate,
    note,
    currency: rawCurrency,
  } = req.body ?? {};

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

  const rowCurrency =
    rawCurrency !== undefined && rawCurrency !== ''
      ? normalizeCurrency(rawCurrency)
      : req.user.currency || 'USD';
  if (!rowCurrency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }
  const fxMicros = getFxMicrosForCurrency(rowCurrency);

  const db = getDb();
  const expense = withTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO personal_expenses
           (user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(req.user.id, amountCents, rowCurrency, fxMicros, cleanCategory, cleanNote, expenseDate);

    const row = db
      .prepare(`SELECT ${EXPENSE_COLUMNS} FROM personal_expenses WHERE id = ?`)
      .get(Number(result.lastInsertRowid));

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'personal_expense',
      entityId: row.id,
      action: 'create',
      after: row,
      req,
    });
    return formatExpenseRow(row, req.user.currency || 'USD');
  });

  return res.status(201).json({ expense });
});

router.get('/budget', (req, res) => {
  const { month, error } = resolveOptionalMonthQuery(req.query.month, req.user.timezone);
  if (error) {
    return res.status(400).json({ error });
  }

  const db = getDb();
  const reportingCurrency = req.user.currency || 'USD';
  const budgetRow = db
    .prepare('SELECT limit_cents, currency FROM budgets WHERE user_id = ? AND month = ?')
    .get(req.user.id, month);

  const limitCents = budgetRow
    ? convertCents(Number(budgetRow.limit_cents), budgetRow.currency || reportingCurrency, reportingCurrency)
    : null;
  const spentCents = getSpentCentsForMonth(db, req.user.id, month, reportingCurrency);

  return res.json(buildBudgetPayload(month, limitCents, spentCents, reportingCurrency));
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
  const reportingCurrency = req.user.currency || 'USD';
  withTransaction(db, () => {
    const before = db
      .prepare('SELECT limit_cents, currency, version FROM budgets WHERE user_id = ? AND month = ?')
      .get(req.user.id, month);

    db.prepare(
      `INSERT INTO budgets (user_id, month, limit_cents, currency, version)
       VALUES (?, ?, ?, ?, 1)
       ON CONFLICT (user_id, month) DO UPDATE SET
         limit_cents = excluded.limit_cents,
         currency = excluded.currency,
         version = budgets.version + 1`
    ).run(req.user.id, month, limitCents, reportingCurrency);

    const after = db
      .prepare('SELECT id, limit_cents, currency, version FROM budgets WHERE user_id = ? AND month = ?')
      .get(req.user.id, month);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'budget',
      entityId: after.id,
      action: before ? 'update' : 'create',
      before: before || null,
      after,
      req,
    });
  });

  const spentCents = getSpentCentsForMonth(db, req.user.id, month, reportingCurrency);
  return res.json(buildBudgetPayload(month, limitCents, spentCents, reportingCurrency));
});

router.get('/summary', (req, res) => {
  const { month, error } = resolveOptionalMonthQuery(req.query.month, req.user.timezone);
  if (error) {
    return res.status(400).json({ error });
  }

  const db = getDb();
  const monthPattern = `${month}-%`;
  const reportingCurrency = req.user.currency || 'USD';

  const rows = db
    .prepare(
      `SELECT amount_cents, currency, fx_rate_micros, category, expense_date
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL
       ORDER BY expense_date ASC`
    )
    .all(req.user.id, monthPattern);

  let totalCents = 0;
  const catMap = new Map();
  const dailyMap = new Map();

  for (const row of rows) {
    const converted = convertCents(
      row.amount_cents,
      row.currency || reportingCurrency,
      reportingCurrency,
      row.fx_rate_micros
    );
    totalCents += converted;
    catMap.set(row.category, (catMap.get(row.category) || 0) + converted);
    dailyMap.set(row.expense_date, (dailyMap.get(row.expense_date) || 0) + converted);
  }

  const byCategory = Array.from(catMap.entries())
    .map(([category, total_cents]) => ({ category, total_cents }))
    .sort((a, b) => b.total_cents - a.total_cents || a.category.localeCompare(b.category));

  const dailySeries = Array.from(dailyMap.entries())
    .map(([date, total_cents]) => ({ date, total_cents }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return res.json({
    month,
    total_cents: totalCents,
    byCategory,
    dailySeries,
  });
});

function escapeCsvCell(raw) {
  let str = String(raw ?? '');
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

router.get('/export', (req, res) => {
  const { month, error } = resolveOptionalMonthQuery(req.query.month, req.user.timezone);
  if (error) {
    return res.status(400).json({ error });
  }

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT expense_date, category, note, amount_cents, currency
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL
       ORDER BY expense_date DESC, id DESC`
    )
    .all(req.user.id, `${month}-%`);

  const lines = ['Date,Category,Note,Amount,Currency'];
  for (const r of rows) {
    const amount = (Number(r.amount_cents) / 100).toFixed(2);
    lines.push(
      [
        escapeCsvCell(r.expense_date),
        escapeCsvCell(r.category),
        escapeCsvCell(r.note || ''),
        escapeCsvCell(amount),
        escapeCsvCell(r.currency || req.user.currency || 'USD'),
      ].join(',')
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ledgerhub-expenses-${month}.csv"`);
  return res.send(`${lines.join('\n')}\n`);
});

router.delete('/budget', (req, res) => {
  const { month, error } = resolveOptionalMonthQuery(req.query.month, req.user.timezone);
  if (error) {
    return res.status(400).json({ error });
  }

  const db = getDb();
  const before = db
    .prepare('SELECT id, month, limit_cents, currency FROM budgets WHERE user_id = ? AND month = ?')
    .get(req.user.id, month);

  if (!before) {
    return res.status(404).json({ error: 'No budget set for that month' });
  }

  withTransaction(db, () => {
    db.prepare('DELETE FROM budgets WHERE user_id = ? AND month = ?').run(req.user.id, month);
    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'budget',
      entityId: before.id,
      action: 'delete',
      before,
      req,
    });
  });

  const reportingCurrency = req.user.currency || 'USD';
  const spentCents = getSpentCentsForMonth(db, req.user.id, month, reportingCurrency);
  return res.json(buildBudgetPayload(month, null, spentCents, reportingCurrency));
});

router.patch('/:id', (req, res) => {
  const idStr = req.params.id;
  if (!/^\d+$/.test(idStr)) {
    return res.status(400).json({ error: 'Invalid expense ID' });
  }
  const expenseId = Number(idStr);
  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    return res.status(400).json({ error: 'Invalid expense ID' });
  }

  const db = getDb();
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  let out;
  try {
    out = withTransaction(db, () => {
      const existing = db
        .prepare(
          `SELECT ${EXPENSE_COLUMNS}
           FROM personal_expenses
           WHERE id = ? AND user_id = ? AND voided_at IS NULL`
        )
        .get(expenseId, req.user.id);

      if (!existing) {
        return { status: 404, error: 'Expense not found' };
      }

      if (body.expected_version !== undefined && Number(body.expected_version) !== Number(existing.version)) {
        return { status: 409, error: 'Expense was modified concurrently. Please refresh.' };
      }

      const amountCents = body.amount_cents !== undefined ? body.amount_cents : existing.amount_cents;
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        return { status: 400, error: 'amount_cents must be a positive integer' };
      }

      const cleanCategory =
        body.category !== undefined
          ? (typeof body.category === 'string' ? body.category.trim() : '')
          : existing.category;
      if (!cleanCategory) {
        return { status: 400, error: 'category is required' };
      }

      const expenseDate = body.expense_date !== undefined ? body.expense_date : existing.expense_date;
      if (!isValidDate(expenseDate)) {
        return { status: 400, error: 'expense_date must be a valid YYYY-MM-DD date' };
      }

      if (body.note !== undefined && typeof body.note !== 'string') {
        return { status: 400, error: 'note must be a string' };
      }
      const cleanNote = body.note !== undefined ? body.note.trim() : existing.note;

      const rowCurrency =
        body.currency !== undefined && body.currency !== ''
          ? normalizeCurrency(body.currency)
          : existing.currency || req.user.currency || 'USD';
      if (!rowCurrency) {
        return { status: 400, error: 'Unsupported currency code' };
      }
      const fxMicros =
        rowCurrency === existing.currency && existing.fx_rate_micros
          ? Number(existing.fx_rate_micros)
          : getFxMicrosForCurrency(rowCurrency);

      // Immutable ledger replacement: void prior entry and insert replacement referencing prior id
      const voidRes = db
        .prepare(
          `UPDATE personal_expenses
           SET voided_at = datetime('now'), voided_by = ?, version = version + 1
           WHERE id = ? AND user_id = ? AND voided_at IS NULL AND version = ?`
        )
        .run(req.user.id, expenseId, req.user.id, Number(existing.version || 1));

      if (voidRes.changes === 0) {
        return { status: 409, error: 'Expense was modified concurrently. Please refresh.' };
      }

      const insRes = db
        .prepare(
          `INSERT INTO personal_expenses
             (user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date, replaces_id, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          req.user.id,
          amountCents,
          rowCurrency,
          fxMicros,
          cleanCategory,
          cleanNote,
          expenseDate,
          existing.id,
          Number(existing.version || 1) + 1
        );

      const replaced = db
        .prepare(`SELECT ${EXPENSE_COLUMNS} FROM personal_expenses WHERE id = ?`)
        .get(Number(insRes.lastInsertRowid));

      recordAuditLog(db, {
        actorUserId: req.user.id,
        entityType: 'personal_expense',
        entityId: replaced.id,
        action: 'replace',
        before: existing,
        after: replaced,
        req,
      });

      return { status: 200, expense: formatExpenseRow(replaced, req.user.currency || 'USD') };
    });
  } catch (err) {
    throw err;
  }

  if (out.error) {
    return res.status(out.status).json({ error: out.error });
  }
  return res.json({ expense: out.expense });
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
  const voided = withTransaction(db, () => {
    const existing = db
      .prepare(
        `SELECT ${EXPENSE_COLUMNS}
         FROM personal_expenses
         WHERE id = ? AND user_id = ? AND voided_at IS NULL`
      )
      .get(expenseId, req.user.id);

    if (!existing) return false;

    const result = db
      .prepare(
        `UPDATE personal_expenses
         SET voided_at = datetime('now'), voided_by = ?, version = version + 1
         WHERE id = ? AND user_id = ? AND voided_at IS NULL`
      )
      .run(req.user.id, expenseId, req.user.id);

    if (result.changes === 0) return false;

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'personal_expense',
      entityId: expenseId,
      action: 'void',
      before: existing,
      req,
    });
    return true;
  });

  if (!voided) {
    return res.status(404).json({ error: 'Expense not found' });
  }

  return res.json({ deleted: true });
});

module.exports = router;
