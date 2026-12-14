const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateEqualSplits, validateCustomSplits } = require('../services/splits');

test('calculateEqualSplits divides evenly when totalCents is divisible by count', () => {
  const splits = calculateEqualSplits(1200, [10, 20, 30]);
  assert.deepEqual(splits, [
    { user_id: 10, share_cents: 400 },
    { user_id: 20, share_cents: 400 },
    { user_id: 30, share_cents: 400 },
  ]);
});

test('calculateEqualSplits distributes remainder cents +1 to first participants', () => {
  const splits1000 = calculateEqualSplits(1000, [1, 2, 3]);
  assert.deepEqual(splits1000, [
    { user_id: 1, share_cents: 334 },
    { user_id: 2, share_cents: 333 },
    { user_id: 3, share_cents: 333 },
  ]);
  assert.equal(splits1000.reduce((s, r) => s + r.share_cents, 0), 1000);

  const splits5 = calculateEqualSplits(5, [7, 8, 9]);
  assert.deepEqual(splits5, [
    { user_id: 7, share_cents: 2 },
    { user_id: 8, share_cents: 2 },
    { user_id: 9, share_cents: 1 },
  ]);
  assert.equal(splits5.reduce((s, r) => s + r.share_cents, 0), 5);

  const splits1 = calculateEqualSplits(1, [4, 5, 6]);
  assert.deepEqual(splits1, [
    { user_id: 4, share_cents: 1 },
    { user_id: 5, share_cents: 0 },
    { user_id: 6, share_cents: 0 },
  ]);
});

test('calculateEqualSplits supports single-participant split', () => {
  assert.deepEqual(calculateEqualSplits(755, [42]), [{ user_id: 42, share_cents: 755 }]);
});

test('calculateEqualSplits rejects invalid totals and participant lists', () => {
  assert.throws(() => calculateEqualSplits(0, [1, 2]), /positive integer/i);
  assert.throws(() => calculateEqualSplits(-100, [1, 2]), /positive integer/i);
  assert.throws(() => calculateEqualSplits(12.5, [1, 2]), /positive integer/i);
  assert.throws(() => calculateEqualSplits(100, []), /non-empty array/i);
  assert.throws(() => calculateEqualSplits(100, [1, 1]), /unique/i);
  assert.throws(() => calculateEqualSplits(100, [1, 0]), /positive integer/i);
});

test('validateCustomSplits accepts valid custom shares including zero share', () => {
  const result = validateCustomSplits(1500, [
    { user_id: 1, share_cents: 1000 },
    { user_id: 2, share_cents: 500 },
    { user_id: 3, share_cents: 0 },
  ]);

  assert.deepEqual(result, [
    { user_id: 1, share_cents: 1000 },
    { user_id: 2, share_cents: 500 },
    { user_id: 3, share_cents: 0 },
  ]);
});

test('validateCustomSplits rejects mismatched sums, negative or float cents, and duplicate users', () => {
  assert.throws(
    () =>
      validateCustomSplits(1000, [
        { user_id: 1, share_cents: 600 },
        { user_id: 2, share_cents: 399 },
      ]),
    /Sum of share_cents/i
  );

  assert.throws(
    () =>
      validateCustomSplits(1000, [
        { user_id: 1, share_cents: 600 },
        { user_id: 2, share_cents: 500 },
      ]),
    /Sum of share_cents/i
  );

  assert.throws(
    () =>
      validateCustomSplits(1000, [
        { user_id: 1, share_cents: 1100 },
        { user_id: 2, share_cents: -100 },
      ]),
    /integer >= 0/i
  );

  assert.throws(
    () =>
      validateCustomSplits(1000, [
        { user_id: 1, share_cents: 500.5 },
        { user_id: 2, share_cents: 499.5 },
      ]),
    /integer >= 0/i
  );

  assert.throws(
    () =>
      validateCustomSplits(1000, [
        { user_id: 1, share_cents: 500 },
        { user_id: 1, share_cents: 500 },
      ]),
    /unique/i
  );

  assert.throws(() => validateCustomSplits(1000, []), /non-empty array/i);
  assert.throws(
    () => validateCustomSplits(0, [{ user_id: 1, share_cents: 0 }]),
    /positive integer/i
  );
});
