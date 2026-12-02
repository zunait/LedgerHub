const crypto = require('node:crypto');
const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { calculateEqualSplits, validateCustomSplits } = require('../services/splits');

const router = express.Router();

const INVITE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const INVITE_LENGTH = 8;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

router.use(requireAuth);

function parsePositiveIntParam(raw) {
  const str = String(raw ?? '');
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !DATE_REGEX.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day
  );
}

function generateInviteCode() {
  let code = '';
  for (let i = 0; i < INVITE_LENGTH; i += 1) {
    code += INVITE_ALPHABET[crypto.randomInt(0, INVITE_ALPHABET.length)];
  }
  return code;
}

function withTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction is no longer active
    }
    throw err;
  }
}

function requireGroupMembership(db, groupId, userId) {
  const group = db
    .prepare('SELECT id, name, invite_code, created_by, created_at FROM groups WHERE id = ?')
    .get(groupId);
  if (!group) {
    return { status: 404, error: 'Group not found' };
  }

  const membership = db
    .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
    .get(groupId, userId);
  if (!membership) {
    return { status: 403, error: 'You are not a member of this group' };
  }

  return { group };
}

function fetchExpensesWithSplits(db, { groupId, expenseId }) {
  const whereClause = expenseId ? 'WHERE se.id = ?' : 'WHERE se.group_id = ?';
  const param = expenseId || groupId;

  const expenseRows = db
    .prepare(
      `SELECT
         se.id,
         se.group_id,
         se.paid_by,
         u.name AS paid_by_name,
         u.email AS paid_by_email,
         se.description,
         se.total_cents,
         se.split_type,
         se.status,
         se.expense_date,
         se.created_at
       FROM shared_expenses se
       JOIN users u ON u.id = se.paid_by
       ${whereClause}
       ORDER BY se.expense_date DESC, se.id DESC`
    )
    .all(param);

  if (expenseRows.length === 0) return [];

  const splitRows = db
    .prepare(
      `SELECT
         ses.id,
         ses.expense_id,
         ses.user_id,
         u.name,
         u.email,
         ses.share_cents,
         ses.confirm_status,
         ses.confirmed_at
       FROM shared_expense_splits ses
       JOIN shared_expenses se ON se.id = ses.expense_id
       JOIN users u ON u.id = ses.user_id
       ${whereClause}
       ORDER BY ses.id ASC`
    )
    .all(param);

  const splitsByExpense = new Map();
  for (const split of splitRows) {
    if (!splitsByExpense.has(split.expense_id)) {
      splitsByExpense.set(split.expense_id, []);
    }
    splitsByExpense.get(split.expense_id).push(split);
  }

  return expenseRows.map((expense) => ({
    ...expense,
    splits: splitsByExpense.get(expense.id) || [],
  }));
}

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
         g.id,
         g.name,
         g.invite_code,
         g.created_by,
         g.created_at,
         (SELECT COUNT(*) FROM group_members gm_all WHERE gm_all.group_id = g.id) AS memberCount
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = ?
       ORDER BY g.created_at DESC, g.id DESC`
    )
    .all(req.user.id);

  const groups = rows.map((row) => ({
    ...row,
    memberCount: Number(row.memberCount),
  }));

  return res.json({ groups });
});

router.post('/', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) {
    return res.status(400).json({ error: 'Group name is required' });
  }

  const db = getDb();
  const maxAttempts = 5;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const inviteCode = generateInviteCode();
    try {
      const groupId = withTransaction(db, () => {
        const result = db
          .prepare('INSERT INTO groups (name, invite_code, created_by) VALUES (?, ?, ?)')
          .run(name, inviteCode, req.user.id);
        const newGroupId = Number(result.lastInsertRowid);
        db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)').run(
          newGroupId,
          req.user.id
        );
        return newGroupId;
      });

      const group = db
        .prepare('SELECT id, name, invite_code, created_by, created_at FROM groups WHERE id = ?')
        .get(groupId);

      return res.status(201).json({
        group: {
          ...group,
          memberCount: 1,
        },
      });
    } catch (err) {
      const isUniqueInviteConflict =
        err && /UNIQUE constraint failed: groups\.invite_code/i.test(String(err.message));
      if (!isUniqueInviteConflict || attempt === maxAttempts - 1) {
        throw err;
      }
    }
  }
});

router.post('/join', (req, res) => {
  const inviteCode =
    typeof req.body?.invite_code === 'string' ? req.body.invite_code.trim().toUpperCase() : '';
  if (!inviteCode) {
    return res.status(400).json({ error: 'Invite code is required' });
  }

  const db = getDb();
  const group = db
    .prepare(
      'SELECT id, name, invite_code, created_by, created_at FROM groups WHERE UPPER(TRIM(invite_code)) = ?'
    )
    .get(inviteCode);

  if (!group) {
    return res.status(404).json({ error: 'Group not found for that invite code' });
  }

  const existing = db
    .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
    .get(group.id, req.user.id);
  if (existing) {
    return res.status(409).json({ error: 'You are already a member of this group' });
  }

  db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)').run(
    group.id,
    req.user.id
  );

  const countRow = db
    .prepare('SELECT COUNT(*) AS count FROM group_members WHERE group_id = ?')
    .get(group.id);

  return res.status(200).json({
    group: {
      ...group,
      memberCount: Number(countRow.count),
    },
  });
});

router.get('/:groupId', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const members = db
    .prepare(
      `SELECT u.id, u.name, u.email, gm.joined_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ?
       ORDER BY gm.joined_at ASC, u.id ASC`
    )
    .all(groupId);

  const expenses = fetchExpensesWithSplits(db, { groupId });

  return res.json({
    group: {
      ...access.group,
      memberCount: members.length,
    },
    members,
    expenses,
  });
});

router.post('/:groupId/expenses', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const body = req.body || {};
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) {
    return res.status(400).json({ error: 'Description is required' });
  }

  const totalCents = body.total_cents;
  if (!Number.isInteger(totalCents) || totalCents <= 0) {
    return res.status(400).json({ error: 'total_cents must be a positive integer' });
  }

  const splitType = body.split_type;
  if (splitType !== 'equal' && splitType !== 'custom') {
    return res.status(400).json({ error: "split_type must be 'equal' or 'custom'" });
  }

  const expenseDate = body.expense_date;
  if (!isValidDateString(expenseDate)) {
    return res.status(400).json({ error: 'expense_date must be a valid YYYY-MM-DD date' });
  }

  const memberIds = db
    .prepare('SELECT user_id FROM group_members WHERE group_id = ? ORDER BY joined_at ASC, user_id ASC')
    .all(groupId)
    .map((row) => row.user_id);
  const memberIdSet = new Set(memberIds);

  const paidBy =
    body.paid_by === undefined || body.paid_by === null ? req.user.id : body.paid_by;
  if (!Number.isInteger(paidBy) || !memberIdSet.has(paidBy)) {
    return res.status(400).json({ error: 'paid_by must be a member of this group' });
  }

  let computedSplits;
  try {
    if (splitType === 'equal') {
      const participantIds =
        body.participant_ids === undefined || body.participant_ids === null
          ? memberIds
          : body.participant_ids;
      computedSplits = calculateEqualSplits(totalCents, participantIds);
    } else {
      computedSplits = validateCustomSplits(totalCents, body.splits);
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  for (const split of computedSplits) {
    if (!memberIdSet.has(split.user_id)) {
      return res.status(400).json({ error: 'All split participants must be members of this group' });
    }
  }

  const allConfirmed = computedSplits.every((split) => split.user_id === req.user.id);
  const initialStatus = allConfirmed ? 'confirmed' : 'pending';

  const expenseId = withTransaction(db, () => {
    const insertExpense = db
      .prepare(
        `INSERT INTO shared_expenses
           (group_id, paid_by, description, total_cents, split_type, status, expense_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(groupId, paidBy, description, totalCents, splitType, initialStatus, expenseDate);

    const newExpenseId = Number(insertExpense.lastInsertRowid);
    const insertConfirmedSplit = db.prepare(
      `INSERT INTO shared_expense_splits
         (expense_id, user_id, share_cents, confirm_status, confirmed_at)
       VALUES (?, ?, ?, 'confirmed', datetime('now'))`
    );
    const insertPendingSplit = db.prepare(
      `INSERT INTO shared_expense_splits
         (expense_id, user_id, share_cents, confirm_status, confirmed_at)
       VALUES (?, ?, ?, 'pending', NULL)`
    );

    for (const split of computedSplits) {
      if (split.user_id === req.user.id) {
        insertConfirmedSplit.run(newExpenseId, split.user_id, split.share_cents);
      } else {
        insertPendingSplit.run(newExpenseId, split.user_id, split.share_cents);
      }
    }

    return newExpenseId;
  });

  const [expense] = fetchExpensesWithSplits(db, { expenseId });
  return res.status(201).json({ expense });
});

router.post('/:groupId/expenses/:expenseId/confirm', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  const expenseId = parsePositiveIntParam(req.params.expenseId);
  if (!groupId || !expenseId) {
    return res.status(400).json({ error: 'Invalid group ID or expense ID' });
  }

  const nextStatus = req.body?.status;
  if (nextStatus !== 'confirmed' && nextStatus !== 'rejected') {
    return res.status(400).json({ error: "status must be 'confirmed' or 'rejected'" });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const expenseRow = db
    .prepare('SELECT id FROM shared_expenses WHERE id = ? AND group_id = ?')
    .get(expenseId, groupId);
  if (!expenseRow) {
    return res.status(404).json({ error: 'Shared expense not found' });
  }

  const splitRow = db
    .prepare('SELECT id FROM shared_expense_splits WHERE expense_id = ? AND user_id = ?')
    .get(expenseId, req.user.id);
  if (!splitRow) {
    return res.status(403).json({ error: 'You are not a participant in this expense' });
  }

  withTransaction(db, () => {
    db.prepare(
      `UPDATE shared_expense_splits
       SET confirm_status = ?, confirmed_at = datetime('now')
       WHERE expense_id = ? AND user_id = ?`
    ).run(nextStatus, expenseId, req.user.id);

    const statuses = db
      .prepare('SELECT confirm_status FROM shared_expense_splits WHERE expense_id = ?')
      .all(expenseId)
      .map((row) => row.confirm_status);

    let parentStatus = 'pending';
    if (statuses.includes('rejected')) {
      parentStatus = 'rejected';
    } else if (statuses.length > 0 && statuses.every((s) => s === 'confirmed')) {
      parentStatus = 'confirmed';
    }

    db.prepare('UPDATE shared_expenses SET status = ? WHERE id = ?').run(parentStatus, expenseId);
  });

  const [expense] = fetchExpensesWithSplits(db, { expenseId });
  return res.json({ expense });
});

module.exports = router;
