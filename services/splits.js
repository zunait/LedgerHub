/**
 * Validates that a value is a positive integer (e.g., user ID or positive cents).
 */
function assertPositiveInt(value, label) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
}

/**
 * Splits totalCents equally across unique participantIds.
 * Remainder cents are distributed +1 to the first (totalCents % n) participants
 * so that the sum of shares always equals totalCents.
 *
 * @param {number} totalCents
 * @param {number[]} participantIds
 * @returns {Array<{ user_id: number, share_cents: number }>}
 */
function calculateEqualSplits(totalCents, participantIds) {
  assertPositiveInt(totalCents, 'totalCents');

  if (!Array.isArray(participantIds) || participantIds.length === 0) {
    throw new Error('participantIds must be a non-empty array');
  }

  const seen = new Set();
  for (const userId of participantIds) {
    assertPositiveInt(userId, 'Each participantId');
    if (seen.has(userId)) {
      throw new Error('participantIds must be unique');
    }
    seen.add(userId);
  }

  const count = participantIds.length;
  const floor = Math.floor(totalCents / count);
  const remainder = totalCents % count;

  return participantIds.map((userId, index) => ({
    user_id: userId,
    share_cents: floor + (index < remainder ? 1 : 0),
  }));
}

/**
 * Validates custom split rows against totalCents.
 * Each row must have a unique positive integer user_id and integer share_cents >= 0,
 * and the sum of share_cents must equal totalCents.
 *
 * @param {number} totalCents
 * @param {Array<{ user_id: number, share_cents: number }>} splits
 * @returns {Array<{ user_id: number, share_cents: number }>}
 */
function validateCustomSplits(totalCents, splits) {
  assertPositiveInt(totalCents, 'totalCents');

  if (!Array.isArray(splits) || splits.length === 0) {
    throw new Error('splits must be a non-empty array');
  }

  const seen = new Set();
  const normalized = [];
  let sum = 0;

  for (const row of splits) {
    if (!row || typeof row !== 'object') {
      throw new Error('Each split entry must be an object');
    }

    assertPositiveInt(row.user_id, 'Each split user_id');
    if (seen.has(row.user_id)) {
      throw new Error('Split user_ids must be unique');
    }
    seen.add(row.user_id);

    if (!Number.isInteger(row.share_cents) || row.share_cents < 0) {
      throw new Error('Each share_cents must be an integer >= 0');
    }

    sum += row.share_cents;
    normalized.push({
      user_id: row.user_id,
      share_cents: row.share_cents,
    });
  }

  if (sum !== totalCents) {
    throw new Error(`Sum of share_cents (${sum}) must equal totalCents (${totalCents})`);
  }

  return normalized;
}

module.exports = {
  calculateEqualSplits,
  validateCustomSplits,
};
