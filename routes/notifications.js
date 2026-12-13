const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { computeGroupBalances } = require('../services/groupBalances');
const { simplifyDebts } = require('../services/simplifyDebts');
const { getDateInTimeZone } = require('../services/time');
const { resolveMonthQuery } = require('../services/validators');
const { convertCents } = require('../services/currency');

const router = express.Router();

router.use(requireAuth);

function resolveMonth(rawMonth, timezone = 'UTC') {
  return resolveMonthQuery(rawMonth, timezone).month;
}

router.get('/', (req, res) => {
  const month = resolveMonth(req.query.month, req.user.timezone);
  if (!month) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const db = getDb();
  const reportingCurrency = req.user.currency || 'USD';
  const dismissedRows = db
    .prepare('SELECT alert_key FROM notification_dismissals WHERE user_id = ?')
    .all(req.user.id);
  const dismissed = new Set(dismissedRows.map((r) => r.alert_key));

  const alerts = [];

  // 1. Budget alert
  const budgetRow = db
    .prepare('SELECT limit_cents, currency FROM budgets WHERE user_id = ? AND month = ?')
    .get(req.user.id, month);
  if (budgetRow && Number(budgetRow.limit_cents) > 0) {
    const spentRows = db
      .prepare(
        `SELECT amount_cents, currency, fx_rate_micros
         FROM personal_expenses
         WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL`
      )
      .all(req.user.id, `${month}-%`);
    const spent = spentRows.reduce(
      (sum, r) =>
        sum + convertCents(r.amount_cents, r.currency || reportingCurrency, reportingCurrency, r.fx_rate_micros),
      0
    );
    const limit = convertCents(
      Number(budgetRow.limit_cents),
      budgetRow.currency || reportingCurrency,
      reportingCurrency
    );
    const pct = limit > 0 ? Math.round((spent / limit) * 100) : 0;
    if (pct >= 80) {
      alerts.push({
        key: `budget-${month}-${pct >= 100 ? 'over' : 'near'}`,
        type: 'budget',
        severity: pct >= 100 ? 'danger' : 'warning',
        title: pct >= 100 ? `Budget exceeded (${pct}%)` : `Approaching budget limit (${pct}%)`,
        detail: `${month} spending reached ${pct}% of your monthly limit.`,
        view: 'personal',
      });
    }
  }

  // 2. Pending group bill approvals
  const pendingBills = db
    .prepare(
      `SELECT se.id AS expenseId, se.group_id AS groupId, g.name AS groupName, se.description, se.currency, ses.share_cents
       FROM shared_expense_splits ses
       JOIN shared_expenses se ON se.id = ses.expense_id
       JOIN groups g ON g.id = se.group_id
       JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ses.user_id
       WHERE ses.user_id = ? AND gm.left_at IS NULL AND se.voided_at IS NULL AND se.status = 'pending' AND ses.confirm_status = 'pending'`
    )
    .all(req.user.id);

  for (const b of pendingBills) {
    alerts.push({
      key: `approval-${b.expenseId}`,
      type: 'approval',
      severity: 'info',
      title: `Approve "${b.description}"`,
      detail: b.groupName,
      amount_cents: Number(b.share_cents),
      currency: b.currency || 'USD',
      groupId: b.groupId,
      expenseId: b.expenseId,
      view: 'groups',
    });
  }

  // 3. Pending group settlements where user owes
  const memberGroups = db
    .prepare(
      `SELECT g.id AS groupId, g.name AS groupName, g.base_currency AS baseCurrency
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = ? AND gm.left_at IS NULL`
    )
    .all(req.user.id);

  for (const grp of memberGroups) {
    const { balances, netMap } = computeGroupBalances(db, Number(grp.groupId));
    const names = new Map(balances.map((b) => [b.userId, b.name]));
    const transfers = simplifyDebts(netMap);
    for (const tr of transfers) {
      if (tr.fromUserId === req.user.id) {
        const toName = names.get(tr.toUserId) || 'Member';
        alerts.push({
          key: `settle-${grp.groupId}-${tr.toUserId}-${tr.amountCents}`,
          type: 'settlement',
          severity: 'warning',
          title: `You owe ${toName}`,
          detail: grp.groupName,
          amount_cents: tr.amountCents,
          currency: grp.baseCurrency || 'USD',
          groupId: Number(grp.groupId),
          view: 'groups',
        });
      }
    }
  }

  // 3b. Pending QR group loan approvals
  const pendingGroupLoans = db
    .prepare(
      `SELECT glr.id, glr.group_id AS groupId, g.name AS groupName, g.base_currency AS currency,
              glr.amount_cents, glr.qr_token, reqUser.name AS requesterName,
              glr.lender_id, glr.borrower_id
       FROM group_loan_requests glr
       JOIN groups g ON g.id = glr.group_id
       JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = glr.approver_id
       JOIN users reqUser ON reqUser.id = glr.requested_by
       WHERE glr.approver_id = ? AND gm.left_at IS NULL AND glr.status = 'pending'
       ORDER BY glr.id DESC`
    )
    .all(req.user.id);

  for (const gl of pendingGroupLoans) {
    const isLending = Number(gl.lender_id) === req.user.id;
    alerts.push({
      key: `group-loan-${gl.id}`,
      type: 'group_loan',
      severity: 'info',
      title: isLending ? `${gl.requesterName} requested loan` : `Confirm loan from ${gl.requesterName}`,
      detail: gl.groupName,
      amount_cents: Number(gl.amount_cents),
      currency: gl.currency || reportingCurrency,
      groupId: Number(gl.groupId),
      qrToken: gl.qr_token,
      view: 'groups',
    });
  }

  // 4. Overdue loans
  const today = getDateInTimeZone(req.user.timezone);
  const overdueLoans = db
    .prepare(
      `SELECT id, direction, counterparty_name, amount_cents, repaid_cents, currency, fx_rate_micros, due_date
       FROM loans
       WHERE user_id = ? AND status = 'pending' AND voided_at IS NULL AND due_date < ?`
    )
    .all(req.user.id, today);

  for (const l of overdueLoans) {
    const rem = Math.max(0, Number(l.amount_cents) - Number(l.repaid_cents || 0));
    alerts.push({
      key: `loan-overdue-${l.id}`,
      type: 'loan',
      severity: 'danger',
      title:
        l.direction === 'lent'
          ? `${l.counterparty_name} owes you (overdue)`
          : `Overdue loan to ${l.counterparty_name}`,
      detail: `Due ${l.due_date}`,
      amount_cents: rem,
      currency: l.currency || reportingCurrency,
      view: 'loans',
    });
  }

  // 5. Unlogged recurring bills
  const recurringDue = db
    .prepare(
      `SELECT id, title, amount_cents, category, day_of_month, last_logged_month
       FROM recurring_expenses
       WHERE user_id = ?`
    )
    .all(req.user.id);

  for (const r of recurringDue) {
    if (r.last_logged_month !== month) {
      alerts.push({
        key: `recurring-${r.id}-${month}`,
        type: 'recurring',
        severity: 'info',
        title: `Recurring due: ${r.title}`,
        detail: `${r.category} · Day ${r.day_of_month}`,
        amount_cents: Number(r.amount_cents),
        currency: reportingCurrency,
        recurringId: r.id,
        month,
        view: 'personal',
      });
    }
  }

  const visible = alerts.filter((a) => !dismissed.has(a.key));
  return res.json({ count: visible.length, notifications: visible });
});

router.post('/dismiss', (req, res) => {
  const key = typeof req.body?.alert_key === 'string' ? req.body.alert_key.trim() : '';
  if (!key || key.length > 120) {
    return res.status(400).json({ error: 'Valid alert_key is required' });
  }

  const db = getDb();
  db.prepare(
    `INSERT INTO notification_dismissals (user_id, alert_key)
     VALUES (?, ?)
     ON CONFLICT (user_id, alert_key) DO NOTHING`
  ).run(req.user.id, key);

  return res.json({ dismissed: true });
});

router.post('/clear', (req, res) => {
  const keys = Array.isArray(req.body?.alert_keys) ? req.body.alert_keys : [];
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO notification_dismissals (user_id, alert_key)
     VALUES (?, ?)
     ON CONFLICT (user_id, alert_key) DO NOTHING`
  );
  for (const k of keys) {
    if (typeof k === 'string' && k.trim() && k.length <= 120) {
      stmt.run(req.user.id, k.trim());
    }
  }
  return res.json({ cleared: true });
});

module.exports = router;
