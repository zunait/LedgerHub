/**
 * Computes per-member group balances from confirmed shared expenses and
 * immutable settlement ledger rows.
 *
 * Net balance formula per GEMINI.md:
 *   net = (confirmed_paid) - (confirmed_owed) + (settlements_paid) - (settlements_received)
 *
 * Positive netCents = member is owed money.
 * Negative netCents = member owes money.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} groupId
 * @returns {{
 *   balances: Array<{
 *     userId: number,
 *     name: string,
 *     email: string,
 *     paidCents: number,
 *     owedCents: number,
 *     settlementsPaidCents: number,
 *     settlementsReceivedCents: number,
 *     netCents: number
 *   }>,
 *   netMap: Record<number, number>
 * }}
 */
function computeGroupBalances(db, groupId) {
  const members = db
    .prepare(
      `SELECT u.id AS userId, u.name, u.email
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ?
       ORDER BY u.id ASC`
    )
    .all(groupId);

  const paidRows = db
    .prepare(
      `SELECT paid_by AS userId, COALESCE(SUM(total_cents), 0) AS total
       FROM shared_expenses
       WHERE group_id = ? AND status = 'confirmed'
       GROUP BY paid_by`
    )
    .all(groupId);

  const owedRows = db
    .prepare(
      `SELECT ses.user_id AS userId, COALESCE(SUM(ses.share_cents), 0) AS total
       FROM shared_expense_splits ses
       JOIN shared_expenses se ON se.id = ses.expense_id
       WHERE se.group_id = ? AND se.status = 'confirmed'
       GROUP BY ses.user_id`
    )
    .all(groupId);

  const settlementsPaidRows = db
    .prepare(
      `SELECT payer_id AS userId, COALESCE(SUM(amount_cents), 0) AS total
       FROM settlements
       WHERE group_id = ?
       GROUP BY payer_id`
    )
    .all(groupId);

  const settlementsReceivedRows = db
    .prepare(
      `SELECT receiver_id AS userId, COALESCE(SUM(amount_cents), 0) AS total
       FROM settlements
       WHERE group_id = ?
       GROUP BY receiver_id`
    )
    .all(groupId);

  const toMap = (rows) => {
    const map = new Map();
    for (const row of rows) {
      map.set(Number(row.userId), Number(row.total));
    }
    return map;
  };

  const paidByUser = toMap(paidRows);
  const owedByUser = toMap(owedRows);
  const settledPaidByUser = toMap(settlementsPaidRows);
  const settledReceivedByUser = toMap(settlementsReceivedRows);

  const netMap = {};
  const balances = members.map((member) => {
    const userId = Number(member.userId);
    const paidCents = paidByUser.get(userId) || 0;
    const owedCents = owedByUser.get(userId) || 0;
    const settlementsPaidCents = settledPaidByUser.get(userId) || 0;
    const settlementsReceivedCents = settledReceivedByUser.get(userId) || 0;
    const netCents =
      paidCents - owedCents + settlementsPaidCents - settlementsReceivedCents;

    netMap[userId] = netCents;

    return {
      userId,
      name: member.name,
      email: member.email,
      paidCents,
      owedCents,
      settlementsPaidCents,
      settlementsReceivedCents,
      netCents,
    };
  });

  return { balances, netMap };
}

module.exports = { computeGroupBalances };
