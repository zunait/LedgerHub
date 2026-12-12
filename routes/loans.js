const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { getDateInTimeZone } = require('../services/time');
const {
  normalizeCurrency,
  getFxMicrosForCurrency,
  convertCents,
} = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

const VALID_DIRECTIONS = new Set(['lent', 'borrowed']);
const LOAN_COLUMNS =
  'id, user_id, direction, counterparty_name, amount_cents, repaid_cents, currency, fx_rate_micros, due_date, status, note, repaid_at, version, created_at';

router.use(requireAuth);
router.use(idempotencyMiddleware);

function isValidDateYYYYMMDD(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parsePositiveIntId(rawId) {
  if (typeof rawId !== 'string' || !/^\d+$/.test(rawId)) {
    return null;
  }
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function formatLoan(row, today, reportingCurrency = 'USD') {
  const effectiveStatus =
    row.status === 'pending' && row.due_date < today ? 'overdue' : row.status;
  const amountCents = Number(row.amount_cents || 0);
  const repaidCents = row.status === 'repaid' ? amountCents : Number(row.repaid_cents || 0);
  const remainingCents = Math.max(0, amountCents - repaidCents);
  const rowCurrency = row.currency || reportingCurrency || 'USD';
  const fxMicros = Number(row.fx_rate_micros || getFxMicrosForCurrency(rowCurrency));

  return {
    id: row.id,
    user_id: row.user_id,
    direction: row.direction,
    counterparty_name: row.counterparty_name,
    amount_cents: amountCents,
    repaid_cents: repaidCents,
    remaining_cents: remainingCents,
    currency: rowCurrency,
    fx_rate_micros: fxMicros,
    converted_amount_cents: convertCents(amountCents, rowCurrency, reportingCurrency, fxMicros),
    converted_remaining_cents: convertCents(remainingCents, rowCurrency, reportingCurrency, fxMicros),
    reporting_currency: reportingCurrency,
    due_date: row.due_date,
    status: effectiveStatus,
    effective_status: effectiveStatus,
    db_status: row.status,
    note: row.note,
    repaid_at: row.repaid_at,
    version: Number(row.version || 1),
    created_at: row.created_at,
  };
}

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ${LOAN_COLUMNS}
       FROM loans
       WHERE user_id = ? AND voided_at IS NULL
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, due_date ASC, id DESC`
    )
    .all(req.user.id);

  const today = getDateInTimeZone(req.user.timezone);
  const reportingCurrency = req.user.currency || 'USD';
  const loans = [];
  let activeCount = 0;
  let overdueCount = 0;
  let totalLentPendingCents = 0;
  let totalBorrowedPendingCents = 0;

  for (const row of rows) {
    const loan = formatLoan(row, today, reportingCurrency);
    loans.push(loan);

    if (row.status === 'pending') {
      activeCount += 1;
      if (loan.effective_status === 'overdue') {
        overdueCount += 1;
      }
      if (row.direction === 'lent') {
        totalLentPendingCents += loan.converted_remaining_cents;
      } else if (row.direction === 'borrowed') {
        totalBorrowedPendingCents += loan.converted_remaining_cents;
      }
    }
  }

  return res.json({
    currency: reportingCurrency,
    loans,
    summary: {
      activeCount,
      overdueCount,
      totalLentPendingCents,
      totalBorrowedPendingCents,
    },
  });
});

router.post('/', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const direction = typeof body.direction === 'string' ? body.direction.trim() : '';
  const counterpartyName =
    typeof body.counterparty_name === 'string' ? body.counterparty_name.trim() : '';
  const amountCents = body.amount_cents;
  const dueDate = typeof body.due_date === 'string' ? body.due_date.trim() : '';

  if (!VALID_DIRECTIONS.has(direction)) {
    return res.status(400).json({ error: "direction must be 'lent' or 'borrowed'" });
  }
  if (!counterpartyName) {
    return res.status(400).json({ error: 'counterparty_name is required' });
  }
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return res.status(400).json({ error: 'amount_cents must be a positive integer' });
  }
  if (!isValidDateYYYYMMDD(dueDate)) {
    return res.status(400).json({ error: 'due_date must be a valid YYYY-MM-DD date' });
  }

  let note = '';
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') {
      return res.status(400).json({ error: 'note must be a string' });
    }
    note = body.note.trim();
  }

  const rowCurrency =
    body.currency !== undefined && body.currency !== ''
      ? normalizeCurrency(body.currency)
      : req.user.currency || 'USD';
  if (!rowCurrency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }
  const fxMicros = getFxMicrosForCurrency(rowCurrency);

  const db = getDb();
  const today = getDateInTimeZone(req.user.timezone);
  const loan = withTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO loans
           (user_id, direction, counterparty_name, amount_cents, currency, fx_rate_micros, due_date, status, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        req.user.id,
        direction,
        counterpartyName,
        amountCents,
        rowCurrency,
        fxMicros,
        dueDate,
        note
      );

    const created = db
      .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ?`)
      .get(Number(result.lastInsertRowid));

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'loan',
      entityId: created.id,
      action: 'create',
      after: created,
      req,
    });
    return formatLoan(created, today, req.user.currency || 'USD');
  });

  return res.status(201).json({ loan });
});

router.patch('/:id', (req, res) => {
  const loanId = parsePositiveIntId(req.params.id);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }

  const db = getDb();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const today = getDateInTimeZone(req.user.timezone);

  const out = withTransaction(db, () => {
    const existing = db
      .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ? AND voided_at IS NULL`)
      .get(loanId, req.user.id);
    if (!existing) {
      return { status: 404, error: 'Loan not found' };
    }

    if (body.expected_version !== undefined && Number(body.expected_version) !== Number(existing.version)) {
      return { status: 409, error: 'Loan was modified concurrently. Please refresh.' };
    }

    const direction =
      body.direction !== undefined
        ? (typeof body.direction === 'string' ? body.direction.trim() : '')
        : existing.direction;
    const counterpartyName =
      body.counterparty_name !== undefined
        ? (typeof body.counterparty_name === 'string' ? body.counterparty_name.trim() : '')
        : existing.counterparty_name;
    const amountCents = body.amount_cents !== undefined ? body.amount_cents : existing.amount_cents;
    const dueDate =
      body.due_date !== undefined
        ? (typeof body.due_date === 'string' ? body.due_date.trim() : '')
        : existing.due_date;
    const note =
      body.note !== undefined
        ? (typeof body.note === 'string' ? body.note.trim() : null)
        : existing.note;

    if (!VALID_DIRECTIONS.has(direction)) {
      return { status: 400, error: "direction must be 'lent' or 'borrowed'" };
    }
    if (!counterpartyName) {
      return { status: 400, error: 'counterparty_name is required' };
    }
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      return { status: 400, error: 'amount_cents must be a positive integer' };
    }
    const alreadyRepaid = Number(existing.repaid_cents || 0);
    if (amountCents < alreadyRepaid) {
      return { status: 400, error: 'amount_cents cannot be less than already repaid amount' };
    }
    if (!isValidDateYYYYMMDD(dueDate)) {
      return { status: 400, error: 'due_date must be a valid YYYY-MM-DD date' };
    }
    if (note === null) {
      return { status: 400, error: 'note must be a string' };
    }

    const nextStatus = amountCents <= alreadyRepaid ? 'repaid' : existing.status;
    const nextRepaidAt =
      nextStatus === 'repaid' ? existing.repaid_at || new Date().toISOString() : null;

    const upd = db
      .prepare(
        `UPDATE loans
         SET direction = ?, counterparty_name = ?, amount_cents = ?, due_date = ?, note = ?, status = ?, repaid_at = ?, version = version + 1
         WHERE id = ? AND user_id = ? AND version = ?`
      )
      .run(
        direction,
        counterpartyName,
        amountCents,
        dueDate,
        note,
        nextStatus,
        nextRepaidAt,
        loanId,
        req.user.id,
        Number(existing.version || 1)
      );

    if (upd.changes === 0) {
      return { status: 409, error: 'Loan was modified concurrently. Please refresh.' };
    }

    const updated = db
      .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ?`)
      .get(loanId, req.user.id);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'loan',
      entityId: loanId,
      action: 'update',
      before: existing,
      after: updated,
      req,
    });

    return { status: 200, loan: formatLoan(updated, today, req.user.currency || 'USD') };
  });

  if (out.error) {
    return res.status(out.status).json({ error: out.error });
  }
  return res.status(200).json({ loan: out.loan });
});

router.get('/:id/repayments', (req, res) => {
  const loanId = parsePositiveIntId(req.params.id);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }
  const db = getDb();
  const existing = db
    .prepare('SELECT id FROM loans WHERE id = ? AND user_id = ? AND voided_at IS NULL')
    .get(loanId, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: 'Loan not found' });
  }
  const repayments = db
    .prepare(
      `SELECT id, loan_id, amount_cents, note, repaid_at
       FROM loan_repayments
       WHERE loan_id = ? AND user_id = ? AND voided_at IS NULL
       ORDER BY id DESC`
    )
    .all(loanId, req.user.id);
  return res.json({ repayments });
});

router.patch('/:id/repay', (req, res) => {
  const loanId = parsePositiveIntId(req.params.id);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }

  const db = getDb();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const today = getDateInTimeZone(req.user.timezone);

  const out = withTransaction(db, () => {
    const existing = db
      .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ? AND voided_at IS NULL`)
      .get(loanId, req.user.id);

    if (!existing) {
      return { status: 404, error: 'Loan not found' };
    }
    if (body.expected_version !== undefined && Number(body.expected_version) !== Number(existing.version)) {
      return { status: 409, error: 'Loan was modified concurrently. Please refresh.' };
    }
    if (existing.status === 'repaid') {
      return { status: 409, error: 'Loan is already repaid' };
    }

    const currentRepaid = Number(existing.repaid_cents || 0);
    const remainingCents = Math.max(0, Number(existing.amount_cents) - currentRepaid);
    const payCents = body.amount_cents !== undefined ? body.amount_cents : remainingCents;

    if (!Number.isSafeInteger(payCents) || payCents <= 0) {
      return { status: 400, error: 'amount_cents must be a positive integer' };
    }
    if (payCents > remainingCents) {
      return { status: 400, error: 'Payment exceeds remaining loan balance' };
    }

    const payNote = typeof body.note === 'string' ? body.note.trim() : '';
    const nextRepaidCents = currentRepaid + payCents;
    const fullyRepaid = nextRepaidCents >= Number(existing.amount_cents);

    const upd = fullyRepaid
      ? db
          .prepare(
            `UPDATE loans
             SET repaid_cents = ?, status = 'repaid', repaid_at = datetime('now'), version = version + 1
             WHERE id = ? AND user_id = ? AND repaid_cents = ? AND version = ?`
          )
          .run(nextRepaidCents, loanId, req.user.id, currentRepaid, Number(existing.version || 1))
      : db
          .prepare(
            `UPDATE loans
             SET repaid_cents = ?, version = version + 1
             WHERE id = ? AND user_id = ? AND repaid_cents = ? AND version = ?`
          )
          .run(nextRepaidCents, loanId, req.user.id, currentRepaid, Number(existing.version || 1));

    if (upd.changes === 0) {
      return { status: 409, error: 'Concurrent repayment conflict. Please retry.' };
    }

    const repResult = db
      .prepare(
        `INSERT INTO loan_repayments (loan_id, user_id, amount_cents, note)
         VALUES (?, ?, ?, ?)`
      )
      .run(loanId, req.user.id, payCents, payNote);

    const updated = db
      .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ?`)
      .get(loanId, req.user.id);
    const repayment = db
      .prepare('SELECT id, loan_id, amount_cents, note, repaid_at FROM loan_repayments WHERE id = ?')
      .get(Number(repResult.lastInsertRowid));

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'loan',
      entityId: loanId,
      action: fullyRepaid ? 'repay_full' : 'repay_partial',
      before: existing,
      after: { loan: updated, repayment },
      req,
    });

    return {
      status: 200,
      loan: formatLoan(updated, today, req.user.currency || 'USD'),
      repayment,
    };
  });

  if (out.error) {
    return res.status(out.status).json({ error: out.error });
  }
  return res.status(200).json({ loan: out.loan, repayment: out.repayment });
});

router.delete('/:id', (req, res) => {
  const loanId = parsePositiveIntId(req.params.id);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }

  const db = getDb();
  const voided = withTransaction(db, () => {
    const existing = db
      .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ? AND voided_at IS NULL`)
      .get(loanId, req.user.id);
    if (!existing) return false;

    const result = db
      .prepare(
        `UPDATE loans
         SET voided_at = datetime('now'), voided_by = ?, version = version + 1
         WHERE id = ? AND user_id = ? AND voided_at IS NULL`
      )
      .run(req.user.id, loanId, req.user.id);

    if (result.changes === 0) return false;

    db.prepare(
      `UPDATE loan_repayments
       SET voided_at = datetime('now'), voided_by = ?
       WHERE loan_id = ? AND user_id = ? AND voided_at IS NULL`
    ).run(req.user.id, loanId, req.user.id);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'loan',
      entityId: loanId,
      action: 'void',
      before: existing,
      req,
    });
    return true;
  });

  if (!voided) {
    return res.status(404).json({ error: 'Loan not found' });
  }

  return res.status(200).json({ deleted: true });
});

module.exports = router;
