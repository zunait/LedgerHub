const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const VALID_DIRECTIONS = new Set(['lent', 'borrowed']);
const LOAN_COLUMNS =
  'id, user_id, direction, counterparty_name, amount_cents, due_date, status, note, repaid_at, created_at';

router.use(requireAuth);

function getTodayYYYYMMDD() {
  return new Date().toISOString().slice(0, 10);
}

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

/**
 * Formats a loan DB row for API responses.
 * DB stores `status` as `'pending' | 'repaid'`.
 * When `row.status === 'pending'` and `row.due_date < todayYYYYMMDD`,
 * `status` / `effective_status` is computed dynamically as `'overdue'`.
 * `db_status` preserves the underlying persisted status.
 */
function formatLoan(row, today = getTodayYYYYMMDD()) {
  const effectiveStatus =
    row.status === 'pending' && row.due_date < today ? 'overdue' : row.status;

  return {
    id: row.id,
    user_id: row.user_id,
    direction: row.direction,
    counterparty_name: row.counterparty_name,
    amount_cents: row.amount_cents,
    due_date: row.due_date,
    status: effectiveStatus,
    effective_status: effectiveStatus,
    db_status: row.status,
    note: row.note,
    repaid_at: row.repaid_at,
    created_at: row.created_at,
  };
}

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT ${LOAN_COLUMNS}
       FROM loans
       WHERE user_id = ?
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, due_date ASC, id DESC`
    )
    .all(req.user.id);

  const today = getTodayYYYYMMDD();
  const loans = [];
  let activeCount = 0;
  let overdueCount = 0;
  let totalLentPendingCents = 0;
  let totalBorrowedPendingCents = 0;

  for (const row of rows) {
    const loan = formatLoan(row, today);
    loans.push(loan);

    if (row.status === 'pending') {
      activeCount += 1;
      if (loan.effective_status === 'overdue') {
        overdueCount += 1;
      }
      if (row.direction === 'lent') {
        totalLentPendingCents += row.amount_cents;
      } else if (row.direction === 'borrowed') {
        totalBorrowedPendingCents += row.amount_cents;
      }
    }
  }

  return res.json({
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

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO loans (user_id, direction, counterparty_name, amount_cents, due_date, status, note)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(req.user.id, direction, counterpartyName, amountCents, dueDate, note);

  const created = db
    .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ?`)
    .get(Number(result.lastInsertRowid));

  return res.status(201).json({ loan: formatLoan(created) });
});

router.patch('/:id/repay', (req, res) => {
  const loanId = parsePositiveIntId(req.params.id);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }

  const db = getDb();
  const existing = db
    .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ?`)
    .get(loanId, req.user.id);

  if (!existing) {
    return res.status(404).json({ error: 'Loan not found' });
  }
  if (existing.status === 'repaid') {
    return res.status(409).json({ error: 'Loan is already repaid' });
  }

  db.prepare(
    `UPDATE loans
     SET status = 'repaid', repaid_at = datetime('now')
     WHERE id = ? AND user_id = ?`
  ).run(loanId, req.user.id);

  const updated = db
    .prepare(`SELECT ${LOAN_COLUMNS} FROM loans WHERE id = ? AND user_id = ?`)
    .get(loanId, req.user.id);

  return res.status(200).json({ loan: formatLoan(updated) });
});

router.delete('/:id', (req, res) => {
  const loanId = parsePositiveIntId(req.params.id);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }

  const db = getDb();
  const result = db
    .prepare('DELETE FROM loans WHERE id = ? AND user_id = ?')
    .run(loanId, req.user.id);

  if (result.changes === 0) {
    return res.status(404).json({ error: 'Loan not found' });
  }

  return res.status(200).json({ deleted: true });
});

module.exports = router;
