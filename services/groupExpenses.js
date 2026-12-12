/**
 * Verifies that a user is currently an active member (left_at IS NULL) of a group.
 */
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

/**
 * Loads active shared expenses together with their participant split rows.
 */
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

module.exports = {
  requireGroupMembership,
  fetchExpensesWithSplits,
};
