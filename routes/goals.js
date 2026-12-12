const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { getMonthInTimeZone, getDateInTimeZone } = require('../services/time');
const {
  normalizeCurrency,
  getFxMicrosForCurrency,
  convertCents,
} = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

router.use(requireAuth);
router.use(idempotencyMiddleware);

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

function parsePositiveIntId(raw) {
  const str = String(raw ?? '');
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function formatGoalSummary(row, month, reportingCurrency = 'USD') {
  const db = getDb();
  const goalCurrency = row.currency || reportingCurrency || 'USD';

  const contribRows = db
    .prepare(
      `SELECT amount_cents, currency, fx_rate_micros, contributed_date
       FROM goal_contributions
       WHERE goal_id = ? AND user_id = ? AND voided_at IS NULL`
    )
    .all(row.id, row.user_id);

  let savedCents = 0;
  let monthSavedCents = 0;
  let convertedMonthSavedCents = 0;

  for (const c of contribRows) {
    const cCur = c.currency || goalCurrency;
    const inGoal = convertCents(c.amount_cents, cCur, goalCurrency, c.fx_rate_micros);
    savedCents += inGoal;
    if (String(c.contributed_date).startsWith(`${month}-`)) {
      monthSavedCents += inGoal;
      convertedMonthSavedCents += convertCents(
        c.amount_cents,
        cCur,
        reportingCurrency,
        c.fx_rate_micros
      );
    }
  }

  const targetCents = Number(row.target_cents);
  const percent = targetCents > 0 ? Math.min(100, Math.round((savedCents / targetCents) * 100)) : 0;

  return {
    id: row.id,
    user_id: row.user_id,
    title: row.title,
    target_cents: targetCents,
    currency: goalCurrency,
    converted_target_cents: convertCents(targetCents, goalCurrency, reportingCurrency),
    converted_saved_cents: convertCents(savedCents, goalCurrency, reportingCurrency),
    converted_month_saved_cents: convertedMonthSavedCents,
    reporting_currency: reportingCurrency,
    saved_cents: savedCents,
    month_saved_cents: monthSavedCents,
    percent,
    achieved: savedCents >= targetCents,
    version: Number(row.version || 1),
    created_at: row.created_at,
  };
}

router.get('/', (req, res) => {
  const rawMonth = req.query.month;
  const month =
    rawMonth === undefined || rawMonth === '' ? getMonthInTimeZone(req.user.timezone) : rawMonth;
  if (!isValidMonth(month)) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const db = getDb();
  const reportingCurrency = req.user.currency || 'USD';
  const goalRows = db
    .prepare(
      `SELECT id, user_id, title, target_cents, currency, version, created_at
       FROM goals
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(req.user.id);

  const goals = goalRows.map((row) => formatGoalSummary(row, month, reportingCurrency));
  const savedThisMonthCents = goals.reduce((sum, g) => sum + g.converted_month_saved_cents, 0);

  const recentContributions = db
    .prepare(
      `SELECT gc.id, gc.goal_id, g.title AS goal_title, gc.amount_cents, gc.currency, gc.note, gc.contributed_date, gc.created_at
       FROM goal_contributions gc
       JOIN goals g ON g.id = gc.goal_id
       WHERE gc.user_id = ? AND gc.contributed_date LIKE ? AND gc.voided_at IS NULL
       ORDER BY gc.contributed_date DESC, gc.id DESC
       LIMIT 10`
    )
    .all(req.user.id, `${month}-%`);

  return res.json({
    month,
    currency: reportingCurrency,
    goals,
    savedThisMonthCents,
    recentContributions,
  });
});

router.post('/', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const targetCents = body.target_cents;

  if (!title) {
    return res.status(400).json({ error: 'Goal title is required' });
  }
  if (title.length > 80) {
    return res.status(400).json({ error: 'Goal title must be 80 characters or fewer' });
  }
  if (!Number.isSafeInteger(targetCents) || targetCents <= 0) {
    return res.status(400).json({ error: 'target_cents must be a positive integer' });
  }

  const goalCurrency =
    body.currency !== undefined && body.currency !== ''
      ? normalizeCurrency(body.currency)
      : req.user.currency || 'USD';
  if (!goalCurrency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }

  const db = getDb();
  const currentMonth = getMonthInTimeZone(req.user.timezone);
  const goal = withTransaction(db, () => {
    const result = db
      .prepare('INSERT INTO goals (user_id, title, target_cents, currency) VALUES (?, ?, ?, ?)')
      .run(req.user.id, title, targetCents, goalCurrency);

    const row = db
      .prepare('SELECT id, user_id, title, target_cents, currency, version, created_at FROM goals WHERE id = ?')
      .get(Number(result.lastInsertRowid));

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'goal',
      entityId: row.id,
      action: 'create',
      after: row,
      req,
    });
    return formatGoalSummary(row, currentMonth, req.user.currency || 'USD');
  });

  return res.status(201).json({ goal });
});

router.post('/:id/contribute', (req, res) => {
  const goalId = parsePositiveIntId(req.params.id);
  if (!goalId) {
    return res.status(400).json({ error: 'Invalid goal id' });
  }

  const db = getDb();
  const goalRow = db
    .prepare('SELECT id, user_id, title, target_cents, currency, version, created_at FROM goals WHERE id = ? AND user_id = ?')
    .get(goalId, req.user.id);

  if (!goalRow) {
    return res.status(404).json({ error: 'Goal not found' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const amountCents = body.amount_cents;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return res.status(400).json({ error: 'amount_cents must be a positive integer' });
  }

  const contributedDate =
    body.contributed_date === undefined || body.contributed_date === ''
      ? getDateInTimeZone(req.user.timezone)
      : String(body.contributed_date).trim();

  if (!isValidDate(contributedDate)) {
    return res.status(400).json({ error: 'contributed_date must be a valid YYYY-MM-DD date' });
  }

  let note = '';
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') {
      return res.status(400).json({ error: 'note must be a string' });
    }
    note = body.note.trim();
  }

  const contribCurrency =
    body.currency !== undefined && body.currency !== ''
      ? normalizeCurrency(body.currency)
      : goalRow.currency || req.user.currency || 'USD';
  if (!contribCurrency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }
  const fxMicros = getFxMicrosForCurrency(contribCurrency);

  const contribution = withTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO goal_contributions (goal_id, user_id, amount_cents, currency, fx_rate_micros, note, contributed_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(goalId, req.user.id, amountCents, contribCurrency, fxMicros, note, contributedDate);

    const created = db
      .prepare(
        `SELECT id, goal_id, amount_cents, currency, fx_rate_micros, note, contributed_date, created_at
         FROM goal_contributions
         WHERE id = ?`
      )
      .get(Number(result.lastInsertRowid));

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'goal_contribution',
      entityId: created.id,
      action: 'create',
      after: created,
      req,
    });
    return created;
  });

  return res.status(201).json({
    contribution,
    goal: formatGoalSummary(goalRow, contributedDate.slice(0, 7), req.user.currency || 'USD'),
  });
});

router.patch('/:id', (req, res) => {
  const goalId = parsePositiveIntId(req.params.id);
  if (!goalId) {
    return res.status(400).json({ error: 'Invalid goal id' });
  }

  const db = getDb();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const currentMonth = getMonthInTimeZone(req.user.timezone);

  const out = withTransaction(db, () => {
    const existing = db
      .prepare('SELECT id, user_id, title, target_cents, currency, version, created_at FROM goals WHERE id = ? AND user_id = ?')
      .get(goalId, req.user.id);
    if (!existing) {
      return { status: 404, error: 'Goal not found' };
    }

    if (body.expected_version !== undefined && Number(body.expected_version) !== Number(existing.version)) {
      return { status: 409, error: 'Goal was modified concurrently. Please refresh.' };
    }

    const title = body.title !== undefined ? (typeof body.title === 'string' ? body.title.trim() : '') : existing.title;
    const targetCents = body.target_cents !== undefined ? body.target_cents : existing.target_cents;

    if (!title) {
      return { status: 400, error: 'Goal title is required' };
    }
    if (title.length > 80) {
      return { status: 400, error: 'Goal title must be 80 characters or fewer' };
    }
    if (!Number.isSafeInteger(targetCents) || targetCents <= 0) {
      return { status: 400, error: 'target_cents must be a positive integer' };
    }

    const upd = db
      .prepare('UPDATE goals SET title = ?, target_cents = ?, version = version + 1 WHERE id = ? AND user_id = ? AND version = ?')
      .run(title, targetCents, goalId, req.user.id, Number(existing.version || 1));

    if (upd.changes === 0) {
      return { status: 409, error: 'Goal was modified concurrently. Please refresh.' };
    }

    const updated = db
      .prepare('SELECT id, user_id, title, target_cents, currency, version, created_at FROM goals WHERE id = ?')
      .get(goalId);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'goal',
      entityId: goalId,
      action: 'update',
      before: existing,
      after: updated,
      req,
    });

    return { status: 200, goal: formatGoalSummary(updated, currentMonth, req.user.currency || 'USD') };
  });

  if (out.error) {
    return res.status(out.status).json({ error: out.error });
  }
  return res.json({ goal: out.goal });
});

router.delete('/contributions/:contributionId', (req, res) => {
  const contributionId = parsePositiveIntId(req.params.contributionId);
  if (!contributionId) {
    return res.status(400).json({ error: 'Invalid contribution id' });
  }

  const db = getDb();
  const voided = withTransaction(db, () => {
    const existing = db
      .prepare(
        `SELECT id, goal_id, amount_cents, currency, contributed_date
         FROM goal_contributions
         WHERE id = ? AND user_id = ? AND voided_at IS NULL`
      )
      .get(contributionId, req.user.id);

    if (!existing) return false;

    const result = db
      .prepare(
        `UPDATE goal_contributions
         SET voided_at = datetime('now'), voided_by = ?
         WHERE id = ? AND user_id = ? AND voided_at IS NULL`
      )
      .run(req.user.id, contributionId, req.user.id);

    if (result.changes === 0) return false;

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'goal_contribution',
      entityId: contributionId,
      action: 'void',
      before: existing,
      req,
    });
    return true;
  });

  if (!voided) {
    return res.status(404).json({ error: 'Goal contribution not found' });
  }

  return res.json({ deleted: true });
});

router.delete('/:id', (req, res) => {
  const goalId = parsePositiveIntId(req.params.id);
  if (!goalId) {
    return res.status(400).json({ error: 'Invalid goal id' });
  }

  const db = getDb();
  const deleted = withTransaction(db, () => {
    const existing = db
      .prepare('SELECT id, title, target_cents, currency FROM goals WHERE id = ? AND user_id = ?')
      .get(goalId, req.user.id);
    if (!existing) return false;

    const result = db
      .prepare('DELETE FROM goals WHERE id = ? AND user_id = ?')
      .run(goalId, req.user.id);

    if (result.changes === 0) return false;

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'goal',
      entityId: goalId,
      action: 'delete',
      before: existing,
      req,
    });
    return true;
  });

  if (!deleted) {
    return res.status(404).json({ error: 'Goal not found' });
  }

  return res.json({ deleted: true });
});

module.exports = router;
