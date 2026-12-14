const test = require('node:test');
const assert = require('node:assert/strict');
const { simplifyDebts } = require('../services/simplifyDebts');

test('simplifyDebts settles a 3-person cycle into minimal transfers', () => {
  // A owes B 1000, B owes C 1000, C owes A 500 -> net: A=-500, B=0, C=+500
  const transfers = simplifyDebts({ 1: -500, 2: 0, 3: 500 });
  assert.deepEqual(transfers, [
    { fromUserId: 1, toUserId: 3, amountCents: 500 },
  ]);
});

test('simplifyDebts returns empty array when all balances are zero', () => {
  const transfers = simplifyDebts({ 1: 0, 2: 0 });
  assert.deepEqual(transfers, []);
});
