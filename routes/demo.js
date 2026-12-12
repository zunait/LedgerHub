const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { shiftMonth } = require('../services/analytics');
const { getMonthInTimeZone } = require('../services/time');
const { getFxMicrosForCurrency } = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

router.use(requireAuth);

function resolveMonth(rawMonth, timezone = 'UTC') {
  if (rawMonth === undefined || rawMonth === '') {
    return getMonthInTimeZone(timezone);
  }
  return typeof rawMonth === 'string' && MONTH_REGEX.test(rawMonth) ? rawMonth : null;
}

router.post('/seed', (req, res) => {
  const month = resolveMonth(req.body?.month || req.query.month, req.user.timezone);
  if (!month) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const prevMonth = shiftMonth(month, -1);
  const currency = req.user.currency || 'USD';
  const fxMicros = getFxMicrosForCurrency(currency);
  const db = getDb();

  withTransaction(db, () => {
    const upsertBudget = db.prepare(
      `INSERT INTO budgets (user_id, month, limit_cents, currency)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, month) DO UPDATE SET
         limit_cents = excluded.limit_cents,
         currency = excluded.currency,
         version = budgets.version + 1`
    );
    upsertBudget.run(req.user.id, month, 1200000, currency);
    upsertBudget.run(req.user.id, prevMonth, 1200000, currency);

    const insExp = db.prepare(
      `INSERT INTO personal_expenses (user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insExp.run(req.user.id, 18500, currency, fxMicros, 'Food & Dining', 'Hall Mess Lunch', `${month}-09`);
    insExp.run(req.user.id, 32000, currency, fxMicros, 'Coffee & Snacks', 'Lab Team Coffee', `${month}-09`);
    insExp.run(req.user.id, 50000, currency, fxMicros, 'Transport', 'Campus Bus Pass', `${month}-08`);
    insExp.run(req.user.id, 65000, currency, fxMicros, 'Textbooks & Study', 'Algorithms Textbook', `${month}-07`);
    insExp.run(req.user.id, 110000, currency, fxMicros, 'Groceries', 'Weekly groceries', `${month}-04`);
    insExp.run(req.user.id, 95000, currency, fxMicros, 'Food & Dining', 'Mess meals last month', `${prevMonth}-18`);
    insExp.run(req.user.id, 42000, currency, fxMicros, 'Transport', 'Bus fare last month', `${prevMonth}-11`);

    const goalRes = db
      .prepare('INSERT INTO goals (user_id, title, target_cents, currency) VALUES (?, ?, ?, ?)')
      .run(req.user.id, 'Laptop Savings Goal', 5000000, currency);
    const goalId = Number(goalRes.lastInsertRowid);
    db.prepare(
      `INSERT INTO goal_contributions (goal_id, user_id, amount_cents, currency, fx_rate_micros, note, contributed_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(goalId, req.user.id, 300000, currency, fxMicros, 'Prior savings', `${prevMonth}-22`);
    db.prepare(
      `INSERT INTO goal_contributions (goal_id, user_id, amount_cents, currency, fx_rate_micros, note, contributed_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(goalId, req.user.id, 150000, currency, fxMicros, 'Set aside from budget', `${month}-09`);

    const insLoan = db.prepare(
      `INSERT INTO loans (user_id, direction, counterparty_name, amount_cents, repaid_cents, currency, fx_rate_micros, due_date, status, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    );
    insLoan.run(req.user.id, 'lent', 'Reduan', 80000, 0, currency, fxMicros, `${month}-20`, 'Shared hostel supplies');
    insLoan.run(req.user.id, 'borrowed', 'Tariq', 35000, 0, currency, fxMicros, `${prevMonth}-25`, 'Bus fare');

    db.prepare(
      `INSERT INTO recurring_expenses (user_id, title, amount_cents, category, day_of_month)
       VALUES (?, ?, ?, ?, ?)`
    ).run(req.user.id, 'Hostel Seat Rent', 250000, 'Rent & Utilities', 5);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'demo',
      entityId: req.user.id,
      action: 'seed',
      after: { month, currency },
      req,
    });
  });

  return res.status(201).json({ seeded: true, month });
});

router.post('/reset', (req, res) => {
  const db = getDb();
  withTransaction(db, () => {
    db.prepare('DELETE FROM notification_dismissals WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM recurring_expenses WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM goal_contributions WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM goals WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM loan_repayments WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM loans WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM personal_expenses WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM budgets WHERE user_id = ?').run(req.user.id);
    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'demo',
      entityId: req.user.id,
      action: 'reset_personal',
      req,
    });
  });

  return res.json({ reset: true });
});

module.exports = router;
