/**
 * Simplifies group net balances (in integer cents) into the minimum set of
 * direct settlements: [{ fromUserId, toUserId, amountCents }].
 *
 * Positive net balance = user is owed money.
 * Negative net balance = user owes money.
 */
function simplifyDebts(netBalances) {
  const creditors = [];
  const debtors = [];

  for (const [userId, balanceCents] of Object.entries(netBalances)) {
    if (balanceCents > 0) {
      creditors.push({ userId: Number(userId), amount: balanceCents });
    } else if (balanceCents < 0) {
      debtors.push({ userId: Number(userId), amount: -balanceCents });
    }
  }

  creditors.sort((a, b) => b.amount - a.amount || a.userId - b.userId);
  debtors.sort((a, b) => b.amount - a.amount || a.userId - b.userId);

  const transfers = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const amount = Math.min(debtor.amount, creditor.amount);

    if (amount > 0) {
      transfers.push({
        fromUserId: debtor.userId,
        toUserId: creditor.userId,
        amountCents: amount,
      });
    }

    debtor.amount -= amount;
    creditor.amount -= amount;
    if (debtor.amount === 0) i += 1;
    if (creditor.amount === 0) j += 1;
  }

  return transfers;
}

module.exports = { simplifyDebts };
