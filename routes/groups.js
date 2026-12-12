const crypto = require('node:crypto');
const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { calculateEqualSplits, validateCustomSplits } = require('../services/splits');
const { computeGroupBalances } = require('../services/groupBalances');
const { normalizeCurrency, getFxMicrosForCurrency } = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

const INVITE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const INVITE_LENGTH = 8;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

router.use(requireAuth);
router.use(idempotencyMiddleware);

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

function requireGroupMembership(db, groupId, userId) {
  const group = db
    .prepare(
      'SELECT id, name, invite_code, base_currency, created_by, created_at FROM groups WHERE id = ?'
    )
    .get(groupId);
  if (!group) {
    return { status: 404, error: 'Group not found' };
  }

  const membership = db
    .prepare(
      'SELECT role, joined_at, left_at FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL'
    )
    .get(groupId, userId);
  if (!membership) {
    return { status: 403, error: 'You are not an active member of this group' };
  }

  return { group, membership };
}

function fetchExpensesWithSplits(db, { groupId, expenseId }) {
  const whereClause = expenseId
    ? 'WHERE se.id = ? AND se.voided_at IS NULL'
    : 'WHERE se.group_id = ? AND se.voided_at IS NULL';
  const param = expenseId || groupId;

  const expenseRows = db
    .prepare(
      `SELECT
         se.id,
         se.group_id,
         se.paid_by,
         u.name AS paid_by_name,
         u.email AS paid_by_email,
         gm.left_at AS paid_by_left_at,
         se.description,
         se.total_cents,
         se.currency,
         se.fx_rate_micros,
         se.split_type,
         se.status,
         se.locked_at,
         se.adjustment_for_id,
         se.expense_date,
         se.version,
         se.created_at
       FROM shared_expenses se
       JOIN users u ON u.id = se.paid_by
       LEFT JOIN group_members gm ON gm.group_id = se.group_id AND gm.user_id = se.paid_by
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
         gm.left_at AS member_left_at,
         ses.share_cents,
         ses.confirm_status,
         ses.confirmed_at
       FROM shared_expense_splits ses
       JOIN shared_expenses se ON se.id = ses.expense_id
       JOIN users u ON u.id = ses.user_id
       LEFT JOIN group_members gm ON gm.group_id = se.group_id AND gm.user_id = ses.user_id
       ${whereClause}
       ORDER BY ses.id ASC`
    )
    .all(param);

  const splitsByExpense = new Map();
  for (const split of splitRows) {
    if (!splitsByExpense.has(split.expense_id)) {
      splitsByExpense.set(split.expense_id, []);
    }
    splitsByExpense.get(split.expense_id).push({
      ...split,
      is_former_member: Boolean(split.member_left_at),
    });
  }

  return expenseRows.map((expense) => ({
    ...expense,
    is_locked: Boolean(expense.locked_at),
    paid_by_former: Boolean(expense.paid_by_left_at),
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
         g.base_currency,
         g.created_by,
         g.created_at,
         gm.role AS my_role,
         (SELECT COUNT(*) FROM group_members gm_all WHERE gm_all.group_id = g.id AND gm_all.left_at IS NULL) AS memberCount
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = ? AND gm.left_at IS NULL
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

  const baseCurrency =
    req.body?.base_currency !== undefined && req.body?.base_currency !== ''
      ? normalizeCurrency(req.body.base_currency)
      : req.user.currency || 'USD';
  if (!baseCurrency) {
    return res.status(400).json({ error: 'Unsupported currency code' });
  }

  const db = getDb();
  const maxAttempts = 5;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const inviteCode = generateInviteCode();
    try {
      const groupId = withTransaction(db, () => {
        const result = db
          .prepare(
            'INSERT INTO groups (name, invite_code, base_currency, created_by) VALUES (?, ?, ?, ?)'
          )
          .run(name, inviteCode, baseCurrency, req.user.id);
        const newGroupId = Number(result.lastInsertRowid);
        db.prepare(
          "INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'owner')"
        ).run(newGroupId, req.user.id);
        recordAuditLog(db, {
          actorUserId: req.user.id,
          entityType: 'group',
          entityId: newGroupId,
          action: 'create',
          after: { name, baseCurrency },
          req,
        });
        return newGroupId;
      });

      const group = db
        .prepare(
          'SELECT id, name, invite_code, base_currency, created_by, created_at FROM groups WHERE id = ?'
        )
        .get(groupId);

      return res.status(201).json({
        group: {
          ...group,
          my_role: 'owner',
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
      'SELECT id, name, invite_code, base_currency, created_by, created_at FROM groups WHERE UPPER(TRIM(invite_code)) = ?'
    )
    .get(inviteCode);

  if (!group) {
    return res.status(404).json({ error: 'Group not found for that invite code' });
  }

  const existing = db
    .prepare('SELECT left_at, role FROM group_members WHERE group_id = ? AND user_id = ?')
    .get(group.id, req.user.id);

  if (existing && !existing.left_at) {
    return res.status(409).json({ error: 'You are already a member of this group' });
  }

  if (existing && existing.left_at) {
    db.prepare(
      "UPDATE group_members SET left_at = NULL, role = 'member', joined_at = datetime('now') WHERE group_id = ? AND user_id = ?"
    ).run(group.id, req.user.id);
  } else {
    db.prepare("INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'member')").run(
      group.id,
      req.user.id
    );
  }

  const countRow = db
    .prepare('SELECT COUNT(*) AS count FROM group_members WHERE group_id = ? AND left_at IS NULL')
    .get(group.id);

  return res.status(200).json({
    group: {
      ...group,
      my_role: 'member',
      memberCount: Number(countRow.count),
    },
  });
});

router.get('/pending', (req, res) => {
  const db = getDb();
  const pendingApprovals = db
    .prepare(
      `SELECT
         se.id AS expenseId,
         se.group_id AS groupId,
         g.name AS groupName,
         se.description,
         se.total_cents,
         se.currency,
         se.paid_by,
         payer.name AS paid_by_name,
         ses.share_cents,
         se.expense_date,
         ses.confirm_status AS my_confirm_status
       FROM shared_expense_splits ses
       JOIN shared_expenses se ON se.id = ses.expense_id
       JOIN groups g ON g.id = se.group_id
       JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ses.user_id
       JOIN users payer ON payer.id = se.paid_by
       WHERE ses.user_id = ?
         AND gm.left_at IS NULL
         AND se.voided_at IS NULL
         AND se.status = 'pending'
         AND ses.confirm_status = 'pending'
       ORDER BY se.expense_date DESC, se.id DESC`
    )
    .all(req.user.id);

  return res.json({ pendingApprovals });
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
      `SELECT u.id, u.name, u.email, gm.role, gm.joined_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ? AND gm.left_at IS NULL
       ORDER BY CASE WHEN gm.role = 'owner' THEN 0 ELSE 1 END, gm.joined_at ASC, u.id ASC`
    )
    .all(groupId);

  const formerMembers = db
    .prepare(
      `SELECT u.id, u.name, u.email, gm.left_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ? AND gm.left_at IS NOT NULL
       ORDER BY gm.left_at DESC`
    )
    .all(groupId);

  const expenses = fetchExpensesWithSplits(db, { groupId });

  return res.json({
    group: {
      ...access.group,
      my_role: access.membership.role,
      memberCount: members.length,
    },
    members,
    formerMembers,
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

  let adjustmentForId = null;
  if (body.adjustment_for_id !== undefined && body.adjustment_for_id !== null && body.adjustment_for_id !== '') {
    const parsedTarget = parsePositiveIntParam(body.adjustment_for_id);
    if (!parsedTarget) {
      return res.status(400).json({ error: 'Invalid adjustment_for_id' });
    }
    const targetExp = db
      .prepare('SELECT id FROM shared_expenses WHERE id = ? AND group_id = ? AND voided_at IS NULL')
      .get(parsedTarget, groupId);
    if (!targetExp) {
      return res.status(404).json({ error: 'Target expense for adjustment not found in group' });
    }
    adjustmentForId = parsedTarget;
  }

  const memberIds = db
    .prepare(
      'SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL ORDER BY joined_at ASC, user_id ASC'
    )
    .all(groupId)
    .map((row) => row.user_id);
  const memberIdSet = new Set(memberIds);

  const paidBy =
    body.paid_by === undefined || body.paid_by === null ? req.user.id : body.paid_by;
  if (!Number.isInteger(paidBy) || !memberIdSet.has(paidBy)) {
    return res.status(400).json({ error: 'paid_by must be an active member of this group' });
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
      return res.status(400).json({ error: 'All split participants must be active members of this group' });
    }
  }

  const allConfirmed = computedSplits.every((split) => split.user_id === req.user.id);
  const initialStatus = allConfirmed ? 'confirmed' : 'pending';
  const currency = access.group.base_currency || 'USD';
  const fxMicros = getFxMicrosForCurrency(currency);

  const expenseId = withTransaction(db, () => {
    const insertExpense = db
      .prepare(
        `INSERT INTO shared_expenses
           (group_id, paid_by, description, total_cents, currency, fx_rate_micros, split_type, status, adjustment_for_id, expense_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        groupId,
        paidBy,
        description,
        totalCents,
        currency,
        fxMicros,
        splitType,
        initialStatus,
        adjustmentForId,
        expenseDate
      );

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

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'shared_expense',
      entityId: newExpenseId,
      action: adjustmentForId ? 'create_adjustment' : 'create',
      after: { groupId, description, totalCents, splitType, adjustmentForId },
      req,
    });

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

  const out = withTransaction(db, () => {
    const expenseRow = db
      .prepare(
        'SELECT id, status, locked_at, version FROM shared_expenses WHERE id = ? AND group_id = ? AND voided_at IS NULL'
      )
      .get(expenseId, groupId);
    if (!expenseRow) {
      return { status: 404, error: 'Shared expense not found' };
    }
    if (expenseRow.locked_at) {
      return {
        status: 409,
        error: 'This expense is locked after group settlement. Post an adjustment bill instead.',
      };
    }

    const splitRow = db
      .prepare('SELECT id, confirm_status FROM shared_expense_splits WHERE expense_id = ? AND user_id = ?')
      .get(expenseId, req.user.id);
    if (!splitRow) {
      return { status: 403, error: 'You are not a participant in this expense' };
    }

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

    db.prepare('UPDATE shared_expenses SET status = ?, version = version + 1 WHERE id = ?').run(
      parentStatus,
      expenseId
    );

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'shared_expense',
      entityId: expenseId,
      action: `split_${nextStatus}`,
      before: { status: expenseRow.status, myStatus: splitRow.confirm_status },
      after: { status: parentStatus, myStatus: nextStatus },
      req,
    });
    return { status: 200 };
  });

  if (out.error) {
    return res.status(out.status).json({ error: out.error });
  }

  const [expense] = fetchExpensesWithSplits(db, { expenseId });
  return res.json({ expense });
});

router.delete('/:groupId/expenses/:expenseId', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  const expenseId = parsePositiveIntParam(req.params.expenseId);
  if (!groupId || !expenseId) {
    return res.status(400).json({ error: 'Invalid group ID or expense ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const expense = db
    .prepare(
      'SELECT id, paid_by, status, locked_at, description, total_cents FROM shared_expenses WHERE id = ? AND group_id = ? AND voided_at IS NULL'
    )
    .get(expenseId, groupId);
  if (!expense) {
    return res.status(404).json({ error: 'Shared expense not found' });
  }

  if (expense.paid_by !== req.user.id && access.membership.role !== 'owner') {
    return res.status(403).json({ error: 'Only the payer or group owner can delete this bill' });
  }

  if (expense.locked_at) {
    return res.status(409).json({
      error: 'Settled expenses cannot be deleted; post an adjustment bill instead',
    });
  }

  if (expense.status === 'confirmed') {
    return res.status(409).json({
      error: 'Approved bills in group balances cannot be deleted; dispute the bill first',
    });
  }

  withTransaction(db, () => {
    db.prepare(
      `UPDATE shared_expenses
       SET voided_at = datetime('now'), voided_by = ?, version = version + 1
       WHERE id = ? AND group_id = ? AND voided_at IS NULL`
    ).run(req.user.id, expenseId, groupId);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'shared_expense',
      entityId: expenseId,
      action: 'void',
      before: expense,
      req,
    });
  });

  return res.json({ deleted: true });
});

router.post('/:groupId/members', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid friend email is required' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const targetUser = db
    .prepare('SELECT id, name, email FROM users WHERE LOWER(email) = ?')
    .get(email);
  if (!targetUser) {
    return res.status(404).json({ error: 'No LedgerHub account found for that email' });
  }

  const existing = db
    .prepare('SELECT left_at FROM group_members WHERE group_id = ? AND user_id = ?')
    .get(groupId, targetUser.id);
  if (existing && !existing.left_at) {
    return res.status(409).json({ error: `${targetUser.name} is already in this group` });
  }

  if (existing && existing.left_at) {
    db.prepare(
      "UPDATE group_members SET left_at = NULL, role = 'member', joined_at = datetime('now') WHERE group_id = ? AND user_id = ?"
    ).run(groupId, targetUser.id);
  } else {
    db.prepare("INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'member')").run(
      groupId,
      targetUser.id
    );
  }

  return res.status(201).json({ member: { ...targetUser, role: 'member' } });
});

router.post('/:groupId/invite-code/rotate', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }
  if (access.membership.role !== 'owner') {
    return res.status(403).json({ error: 'Only the group owner can rotate the invite code' });
  }

  const newCode = generateInviteCode();
  db.prepare('UPDATE groups SET invite_code = ? WHERE id = ?').run(newCode, groupId);
  recordAuditLog(db, {
    actorUserId: req.user.id,
    entityType: 'group',
    entityId: groupId,
    action: 'rotate_invite',
    req,
  });

  return res.json({ invite_code: newCode });
});

router.post('/:groupId/transfer-ownership', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  const targetUserId = parsePositiveIntParam(req.body?.user_id);
  if (!groupId || !targetUserId) {
    return res.status(400).json({ error: 'Valid group ID and user_id are required' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }
  if (access.membership.role !== 'owner') {
    return res.status(403).json({ error: 'Only the group owner can transfer ownership' });
  }
  if (targetUserId === req.user.id) {
    return res.status(400).json({ error: 'You are already the owner' });
  }

  const target = db
    .prepare('SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL')
    .get(groupId, targetUserId);
  if (!target) {
    return res.status(404).json({ error: 'Target active member not found in group' });
  }

  withTransaction(db, () => {
    db.prepare("UPDATE group_members SET role = 'member' WHERE group_id = ? AND user_id = ?").run(
      groupId,
      req.user.id
    );
    db.prepare("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?").run(
      groupId,
      targetUserId
    );
    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'group',
      entityId: groupId,
      action: 'transfer_ownership',
      before: { ownerId: req.user.id },
      after: { ownerId: targetUserId },
      req,
    });
  });

  return res.json({ transferred: true, new_owner_id: targetUserId });
});

router.delete('/:groupId/members/:memberId', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  const memberId = parsePositiveIntParam(req.params.memberId);
  if (!groupId || !memberId) {
    return res.status(400).json({ error: 'Invalid group ID or member ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }
  if (access.membership.role !== 'owner') {
    return res.status(403).json({ error: 'Only the group owner can remove members' });
  }
  if (memberId === req.user.id) {
    return res.status(400).json({ error: 'Use Leave Group to depart as owner' });
  }

  const target = db
    .prepare('SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL')
    .get(groupId, memberId);
  if (!target) {
    return res.status(404).json({ error: 'Active member not found' });
  }

  const { netMap } = computeGroupBalances(db, groupId);
  if ((netMap[memberId] || 0) !== 0) {
    return res.status(409).json({
      error: 'Cannot remove a member with an unsettled group balance',
    });
  }

  withTransaction(db, () => {
    db.prepare(
      "UPDATE group_members SET left_at = datetime('now'), role = 'member' WHERE group_id = ? AND user_id = ?"
    ).run(groupId, memberId);
    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'group_member',
      entityId: memberId,
      action: 'remove_member',
      before: { groupId, memberId },
      req,
    });
  });

  return res.json({ removed: true });
});

router.post('/:groupId/leave', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const { netMap } = computeGroupBalances(db, groupId);
  const myNet = netMap[req.user.id] || 0;
  if (myNet !== 0) {
    return res.status(409).json({
      error: 'Settle your remaining group balance before leaving this group',
    });
  }

  const otherActive = db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM group_members WHERE group_id = ? AND user_id != ? AND left_at IS NULL'
    )
    .get(groupId, req.user.id);
  const otherOwners = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM group_members WHERE group_id = ? AND user_id != ? AND left_at IS NULL AND role = 'owner'"
    )
    .get(groupId, req.user.id);

  if (access.membership.role === 'owner' && Number(otherActive?.cnt || 0) > 0 && Number(otherOwners?.cnt || 0) === 0) {
    return res.status(409).json({
      error: 'Transfer group ownership to another member before leaving',
    });
  }

  withTransaction(db, () => {
    db.prepare(
      "UPDATE group_members SET left_at = datetime('now') WHERE group_id = ? AND user_id = ?"
    ).run(groupId, req.user.id);
    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'group_member',
      entityId: req.user.id,
      action: 'leave_group',
      before: { groupId },
      req,
    });
  });

  return res.json({ left: true });
});

router.post('/:groupId/approve-all', (req, res) => {
  const groupId = parsePositiveIntParam(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Invalid group ID' });
  }

  const db = getDb();
  const access = requireGroupMembership(db, groupId, req.user.id);
  if (access.error) {
    return res.status(access.status).json({ error: access.error });
  }

  const approvedCount = withTransaction(db, () => {
    const pendingSplits = db
      .prepare(
        `SELECT ses.id AS split_id, ses.expense_id
         FROM shared_expense_splits ses
         JOIN shared_expenses se ON se.id = ses.expense_id
         WHERE se.group_id = ? AND ses.user_id = ?
           AND ses.confirm_status = 'pending'
           AND se.status != 'rejected'
           AND se.locked_at IS NULL
           AND se.voided_at IS NULL`
      )
      .all(groupId, req.user.id);

    if (pendingSplits.length === 0) return 0;

    const updateSplit = db.prepare(
      `UPDATE shared_expense_splits
       SET confirm_status = 'confirmed', confirmed_at = datetime('now')
       WHERE id = ?`
    );
    const checkAll = db.prepare(
      `SELECT
         SUM(CASE WHEN confirm_status != 'confirmed' THEN 1 ELSE 0 END) AS unconfirmed_count
       FROM shared_expense_splits
       WHERE expense_id = ?`
    );
    const markExpenseConfirmed = db.prepare(
      "UPDATE shared_expenses SET status = 'confirmed', version = version + 1 WHERE id = ?"
    );

    const touchedExpenses = new Set();
    for (const row of pendingSplits) {
      updateSplit.run(row.split_id);
      touchedExpenses.add(row.expense_id);
    }

    for (const expId of touchedExpenses) {
      const counts = checkAll.get(expId);
      if (Number(counts?.unconfirmed_count ?? 1) === 0) {
        markExpenseConfirmed.run(expId);
      }
    }

    return pendingSplits.length;
  });

  return res.json({ approvedCount });
});

module.exports = router;
