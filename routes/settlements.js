const express = require('express');
const { getDb, withTransaction } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { idempotencyMiddleware } = require('../middleware/idempotency');
const { computeGroupBalances } = require('../services/groupBalances');
const { simplifyDebts } = require('../services/simplifyDebts');
const { getFxMicrosForCurrency, convertCents } = require('../services/currency');
const { recordAuditLog } = require('../services/audit');

const router = express.Router();

router.use(requireAuth);
router.use(idempotencyMiddleware);

function parsePositiveInt(val) {
  if (typeof val === 'number') {
    return Number.isInteger(val) && val > 0 ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

function isGroupMember(db, groupId, userId, { activeOnly = true } = {}) {
  const sql = activeOnly
    ? 'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL'
    : 'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?';
  const row = db.prepare(sql).get(groupId, userId);
  return Boolean(row);
}

function getGroupBalanceState(db, groupId) {
  const { balances, netMap } = computeGroupBalances(db, groupId);
  const nameByUserId = new Map(balances.map((b) => [b.userId, b.name]));
  const simplifiedTransfers = simplifyDebts(netMap).map((transfer) => ({
    fromUserId: transfer.fromUserId,
    fromName: nameByUserId.get(transfer.fromUserId) || '',
    toUserId: transfer.toUserId,
    toName: nameByUserId.get(transfer.toUserId) || '',
    amountCents: transfer.amountCents,
  }));

  return { balances, simplifiedTransfers };
}

router.get('/summary', (req, res) => {
  const db = getDb();
  const reportingCurrency = req.user.currency || 'USD';
  const memberGroups = db
    .prepare(
      `SELECT g.id AS groupId, g.name AS groupName, g.base_currency AS baseCurrency
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = ? AND gm.left_at IS NULL
       ORDER BY g.id ASC`
    )
    .all(req.user.id);

  let totalNetCents = 0;
  const groups = memberGroups.map((group) => {
    const groupId = Number(group.groupId);
    const { netMap } = computeGroupBalances(db, groupId);
    const netCents = netMap[req.user.id] || 0;
    const groupCurrency = group.baseCurrency || reportingCurrency;
    totalNetCents += convertCents(netCents, groupCurrency, reportingCurrency);
    return {
      groupId,
      groupName: group.groupName,
      netCents,
    };
  });

  return res.json({ totalNetCents, groups });
});

router.get('/pending', (req, res) => {
  const db = getDb();
  const reportingCurrency = req.user.currency || 'USD';
  const memberGroups = db
    .prepare(
      `SELECT g.id AS groupId, g.name AS groupName, g.base_currency AS baseCurrency
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = ? AND gm.left_at IS NULL
       ORDER BY g.id ASC`
    )
    .all(req.user.id);

  const pendingTransfers = [];
  for (const group of memberGroups) {
    const groupId = Number(group.groupId);
    const groupCurrency = group.baseCurrency || 'USD';
    const { simplifiedTransfers } = getGroupBalanceState(db, groupId);
    for (const transfer of simplifiedTransfers) {
      if (transfer.fromUserId === req.user.id || transfer.toUserId === req.user.id) {
        pendingTransfers.push({
          groupId,
          groupName: group.groupName,
          fromUserId: transfer.fromUserId,
          fromName: transfer.fromName,
          toUserId: transfer.toUserId,
          toName: transfer.toName,
          amountCents: transfer.amountCents,
          currency: groupCurrency,
          convertedAmountCents: convertCents(transfer.amountCents, groupCurrency, reportingCurrency),
          iAmPayer: transfer.fromUserId === req.user.id,
        });
      }
    }
  }

  return res.json({ pendingTransfers });
});

router.get('/group/:groupId', (req, res) => {
  const groupId = parsePositiveInt(req.params.groupId);
  if (!groupId) {
    return res.status(400).json({ error: 'Valid groupId is required' });
  }

  const db = getDb();
  const group = db
    .prepare('SELECT id, base_currency FROM groups WHERE id = ?')
    .get(groupId);
  if (!group) {
    return res.status(404).json({ error: 'Group not found' });
  }

  if (!isGroupMember(db, groupId, req.user.id, { activeOnly: true })) {
    return res.status(403).json({ error: 'You are not a member of this group' });
  }

  const { balances, simplifiedTransfers } = getGroupBalanceState(db, groupId);

  const history = db
    .prepare(
      `SELECT
         s.id,
         s.group_id,
         s.payer_id,
         payer.name AS payer_name,
         s.receiver_id,
         receiver.name AS receiver_name,
         s.amount_cents,
         s.currency,
         s.note,
         s.settled_at
       FROM settlements s
       JOIN users payer ON payer.id = s.payer_id
       JOIN users receiver ON receiver.id = s.receiver_id
       WHERE s.group_id = ?
       ORDER BY s.settled_at DESC, s.id DESC`
    )
    .all(groupId);

  return res.json({
    groupId,
    currency: group.base_currency || 'USD',
    balances,
    simplifiedTransfers,
    history,
  });
});

router.post('/', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const groupId = parsePositiveInt(body.group_id);
  if (!groupId) {
    return res.status(400).json({ error: 'Valid group_id is required' });
  }

  const payerId =
    body.payer_id === undefined || body.payer_id === null
      ? req.user.id
      : parsePositiveInt(body.payer_id);
  if (!payerId) {
    return res.status(400).json({ error: 'Valid payer_id is required' });
  }

  const receiverId = parsePositiveInt(body.receiver_id);
  if (!receiverId) {
    return res.status(400).json({ error: 'Valid receiver_id is required' });
  }

  if (payerId === receiverId) {
    return res
      .status(400)
      .json({ error: 'Payer and receiver must be different users' });
  }

  if (
    typeof body.amount_cents !== 'number' ||
    !Number.isInteger(body.amount_cents) ||
    body.amount_cents <= 0
  ) {
    return res
      .status(400)
      .json({ error: 'amount_cents must be a positive integer' });
  }

  if (
    body.note !== undefined &&
    body.note !== null &&
    typeof body.note !== 'string'
  ) {
    return res.status(400).json({ error: 'note must be a string' });
  }
  const note = typeof body.note === 'string' ? body.note.trim() : '';

  const db = getDb();
  const out = withTransaction(db, () => {
    const group = db
      .prepare('SELECT id, base_currency FROM groups WHERE id = ?')
      .get(groupId);
    if (!group) {
      return { status: 404, error: 'Group not found' };
    }

    if (!isGroupMember(db, groupId, req.user.id, { activeOnly: true })) {
      return { status: 403, error: 'You are not a member of this group' };
    }

    if (
      !isGroupMember(db, groupId, payerId, { activeOnly: false }) ||
      !isGroupMember(db, groupId, receiverId, { activeOnly: false })
    ) {
      return {
        status: 400,
        error: 'Both payer_id and receiver_id must be members of the group',
      };
    }

    const currency = group.base_currency || 'USD';
    const fxMicros = getFxMicrosForCurrency(currency);

    const insertResult = db
      .prepare(
        `INSERT INTO settlements (group_id, payer_id, receiver_id, amount_cents, currency, fx_rate_micros, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(groupId, payerId, receiverId, body.amount_cents, currency, fxMicros, note);

    const settlementId = Number(insertResult.lastInsertRowid);

    // Lock confirmed group expenses so settled historical bills cannot be altered post-settlement
    db.prepare(
      `UPDATE shared_expenses
       SET locked_at = datetime('now')
       WHERE group_id = ? AND status = 'confirmed' AND locked_at IS NULL AND voided_at IS NULL`
    ).run(groupId);

    const settlement = db
      .prepare(
        `SELECT
           s.id,
           s.group_id,
           s.payer_id,
           payer.name AS payer_name,
           s.receiver_id,
           receiver.name AS receiver_name,
           s.amount_cents,
           s.currency,
           s.note,
           s.settled_at
         FROM settlements s
         JOIN users payer ON payer.id = s.payer_id
         JOIN users receiver ON receiver.id = s.receiver_id
         WHERE s.id = ?`
      )
      .get(settlementId);

    recordAuditLog(db, {
      actorUserId: req.user.id,
      entityType: 'settlement',
      entityId: settlementId,
      action: 'settle',
      after: settlement,
      req,
    });

    const { simplifiedTransfers } = getGroupBalanceState(db, groupId);
    return { status: 201, settlement, simplifiedTransfers };
  });

  if (out.error) {
    return res.status(out.status).json({ error: out.error });
  }

  return res.status(201).json({
    settlement: out.settlement,
    simplifiedTransfers: out.simplifiedTransfers,
  });
});

module.exports = router;
