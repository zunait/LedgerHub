const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'ledgerhub-settlements-test-')
);
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');

const app = require('../server');
const { closeDb, getDb } = require('../db/database');
const { computeGroupBalances } = require('../services/groupBalances');
const { simplifyDebts } = require('../services/simplifyDebts');

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function registerUser(name, email) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      email,
      password: 'password123',
    }),
  });
  assert.equal(res.status, 201);
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie);
  const cookie = setCookie.split(';')[0];
  const body = await res.json();
  return { user: body.user, cookie, csrfToken: body.csrfToken };
}

function createGroupWithMembers(db, name, inviteCode, createdBy, memberIds) {
  const res = db
    .prepare('INSERT INTO groups (name, invite_code, created_by) VALUES (?, ?, ?)')
    .run(name, inviteCode, createdBy);
  const groupId = Number(res.lastInsertRowid);
  const insertMember = db.prepare(
    'INSERT INTO group_members (group_id, user_id) VALUES (?, ?)'
  );
  for (const userId of memberIds) {
    insertMember.run(groupId, userId);
  }
  return groupId;
}

function seedSharedExpense(
  db,
  { groupId, paidBy, description, totalCents, splitType, status, splits }
) {
  const res = db
    .prepare(
      `INSERT INTO shared_expenses (group_id, paid_by, description, total_cents, split_type, status, expense_date)
       VALUES (?, ?, ?, ?, ?, ?, '2026-11-10')`
    )
    .run(groupId, paidBy, description, totalCents, splitType, status);
  const expenseId = Number(res.lastInsertRowid);

  const insertSplit = db.prepare(
    `INSERT INTO shared_expense_splits (expense_id, user_id, share_cents, confirm_status)
     VALUES (?, ?, ?, ?)`
  );
  for (const split of splits) {
    insertSplit.run(
      expenseId,
      split.userId,
      split.shareCents,
      split.confirmStatus || (status === 'confirmed' ? 'confirmed' : 'pending')
    );
  }
  return expenseId;
}

test('settlements API rejects unauthenticated requests with 401', async () => {
  const summaryRes = await fetch(`${baseUrl}/api/settlements/summary`);
  assert.equal(summaryRes.status, 401);

  const groupRes = await fetch(`${baseUrl}/api/settlements/group/1`);
  assert.equal(groupRes.status, 401);

  const postRes = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group_id: 1, receiver_id: 2, amount_cents: 500 }),
  });
  assert.equal(postRes.status, 401);
});

test('computeGroupBalances ignores pending/rejected expenses and applies formula accurately', async () => {
  const db = getDb();
  const alice = await registerUser('Alice Balance', 'alice.bal@example.com');
  const bob = await registerUser('Bob Balance', 'bob.bal@example.com');
  const charlie = await registerUser('Charlie Balance', 'charlie.bal@example.com');

  const groupId = createGroupWithMembers(
    db,
    'Unit Balance Group',
    'BALUNIT1',
    alice.user.id,
    [alice.user.id, bob.user.id, charlie.user.id]
  );

  // Confirmed expense: Alice pays 3000 split 1000 each
  // Alice: +3000 - 1000 = +2000; Bob: -1000; Charlie: -1000
  seedSharedExpense(db, {
    groupId,
    paidBy: alice.user.id,
    description: 'Confirmed Groceries',
    totalCents: 3000,
    splitType: 'equal',
    status: 'confirmed',
    splits: [
      { userId: alice.user.id, shareCents: 1000, confirmStatus: 'confirmed' },
      { userId: bob.user.id, shareCents: 1000, confirmStatus: 'confirmed' },
      { userId: charlie.user.id, shareCents: 1000, confirmStatus: 'confirmed' },
    ],
  });

  // Pending expense (even with one split confirmed): MUST be ignored
  seedSharedExpense(db, {
    groupId,
    paidBy: bob.user.id,
    description: 'Pending Pizza',
    totalCents: 9000,
    splitType: 'equal',
    status: 'pending',
    splits: [
      { userId: alice.user.id, shareCents: 3000, confirmStatus: 'confirmed' },
      { userId: bob.user.id, shareCents: 3000, confirmStatus: 'confirmed' },
      { userId: charlie.user.id, shareCents: 3000, confirmStatus: 'pending' },
    ],
  });

  // Rejected expense: MUST be ignored
  seedSharedExpense(db, {
    groupId,
    paidBy: charlie.user.id,
    description: 'Rejected Concert Tickets',
    totalCents: 6000,
    splitType: 'equal',
    status: 'rejected',
    splits: [
      { userId: alice.user.id, shareCents: 2000, confirmStatus: 'rejected' },
      { userId: bob.user.id, shareCents: 2000, confirmStatus: 'confirmed' },
      { userId: charlie.user.id, shareCents: 2000, confirmStatus: 'confirmed' },
    ],
  });

  const { balances, netMap } = computeGroupBalances(db, groupId);
  assert.equal(balances.length, 3);

  const aliceBal = balances.find((b) => b.userId === alice.user.id);
  const bobBal = balances.find((b) => b.userId === bob.user.id);
  const charlieBal = balances.find((b) => b.userId === charlie.user.id);

  assert.deepEqual(aliceBal, {
    userId: alice.user.id,
    name: 'Alice Balance',
    email: 'alice.bal@example.com',
    paidCents: 3000,
    owedCents: 1000,
    settlementsPaidCents: 0,
    settlementsReceivedCents: 0,
    netCents: 2000,
  });
  assert.equal(bobBal.paidCents, 0);
  assert.equal(bobBal.owedCents, 1000);
  assert.equal(bobBal.netCents, -1000);
  assert.equal(charlieBal.netCents, -1000);

  assert.deepEqual(netMap, {
    [alice.user.id]: 2000,
    [bob.user.id]: -1000,
    [charlie.user.id]: -1000,
  });

  const transfers = simplifyDebts(netMap);
  assert.equal(transfers.length, 2);
  assert.deepEqual(transfers, [
    { fromUserId: bob.user.id, toUserId: alice.user.id, amountCents: 1000 },
    { fromUserId: charlie.user.id, toUserId: alice.user.id, amountCents: 1000 },
  ]);
});

test('end-to-end settlements endpoints: summary, group detail, validation, and immutable settlement recording', async () => {
  const db = getDb();
  const alice = await registerUser('Alice', 'alice@example.com');
  const bob = await registerUser('Bob', 'bob@example.com');
  const charlie = await registerUser('Charlie', 'charlie@example.com');
  const outsider = await registerUser('Outsider', 'outsider@example.com');

  const group1Id = createGroupWithMembers(
    db,
    'Dorm Roomies',
    'DORM1234',
    alice.user.id,
    [alice.user.id, bob.user.id, charlie.user.id]
  );

  const group2Id = createGroupWithMembers(
    db,
    'Study Snacks',
    'SNACK567',
    bob.user.id,
    [alice.user.id, bob.user.id]
  );

  // Group 1 confirmed expenses:
  // 1) Alice pays 3000 split 1000 each -> Alice +2000, Bob -1000, Charlie -1000
  seedSharedExpense(db, {
    groupId: group1Id,
    paidBy: alice.user.id,
    description: 'Utilities',
    totalCents: 3000,
    splitType: 'equal',
    status: 'confirmed',
    splits: [
      { userId: alice.user.id, shareCents: 1000 },
      { userId: bob.user.id, shareCents: 1000 },
      { userId: charlie.user.id, shareCents: 1000 },
    ],
  });

  // 2) Bob pays 1500 split custom: Alice 500, Bob 0, Charlie 1000
  // Combined net in Group 1:
  // Alice: paid 3000, owed 1500 -> +1500
  // Bob: paid 1500, owed 1000 -> +500
  // Charlie: paid 0, owed 2000 -> -2000
  // Simplified transfers: Charlie -> Alice (1500), Charlie -> Bob (500)
  seedSharedExpense(db, {
    groupId: group1Id,
    paidBy: bob.user.id,
    description: 'Laundry Detergent',
    totalCents: 1500,
    splitType: 'custom',
    status: 'confirmed',
    splits: [
      { userId: alice.user.id, shareCents: 500 },
      { userId: bob.user.id, shareCents: 0 },
      { userId: charlie.user.id, shareCents: 1000 },
    ],
  });

  // Pending & rejected expenses in Group 1 that must NOT affect balances
  seedSharedExpense(db, {
    groupId: group1Id,
    paidBy: charlie.user.id,
    description: 'Pending Dinner',
    totalCents: 4500,
    splitType: 'equal',
    status: 'pending',
    splits: [
      { userId: alice.user.id, shareCents: 1500, confirmStatus: 'confirmed' },
      { userId: bob.user.id, shareCents: 1500, confirmStatus: 'pending' },
      { userId: charlie.user.id, shareCents: 1500, confirmStatus: 'confirmed' },
    ],
  });

  seedSharedExpense(db, {
    groupId: group1Id,
    paidBy: charlie.user.id,
    description: 'Rejected Decor',
    totalCents: 2400,
    splitType: 'equal',
    status: 'rejected',
    splits: [
      { userId: alice.user.id, shareCents: 800, confirmStatus: 'rejected' },
      { userId: bob.user.id, shareCents: 800, confirmStatus: 'confirmed' },
      { userId: charlie.user.id, shareCents: 800, confirmStatus: 'confirmed' },
    ],
  });

  // Group 2 confirmed expense: Bob pays 800 split 400 each -> Alice -400, Bob +400
  seedSharedExpense(db, {
    groupId: group2Id,
    paidBy: bob.user.id,
    description: 'Coffee',
    totalCents: 800,
    splitType: 'equal',
    status: 'confirmed',
    splits: [
      { userId: alice.user.id, shareCents: 400 },
      { userId: bob.user.id, shareCents: 400 },
    ],
  });

  // Authorization & existence checks
  const notFoundRes = await fetch(`${baseUrl}/api/settlements/group/99999`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(notFoundRes.status, 404);

  const badIdRes = await fetch(`${baseUrl}/api/settlements/group/notanid`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(badIdRes.status, 400);

  const forbiddenGroupRes = await fetch(
    `${baseUrl}/api/settlements/group/${group1Id}`,
    {
      headers: { Cookie: outsider.cookie },
    }
  );
  assert.equal(forbiddenGroupRes.status, 403);

  // GET /api/settlements/group/:groupId
  const group1Res = await fetch(`${baseUrl}/api/settlements/group/${group1Id}`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(group1Res.status, 200);
  const group1Body = await group1Res.json();
  assert.equal(group1Body.groupId, group1Id);
  assert.equal(group1Body.balances.length, 3);
  assert.deepEqual(group1Body.simplifiedTransfers, [
    {
      fromUserId: charlie.user.id,
      fromName: 'Charlie',
      toUserId: alice.user.id,
      toName: 'Alice',
      amountCents: 1500,
    },
    {
      fromUserId: charlie.user.id,
      fromName: 'Charlie',
      toUserId: bob.user.id,
      toName: 'Bob',
      amountCents: 500,
    },
  ]);
  assert.deepEqual(group1Body.history, []);

  // GET /api/settlements/summary for Alice: +1500 (Group 1) + (-400) (Group 2) = +1100
  const aliceSummaryRes = await fetch(`${baseUrl}/api/settlements/summary`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(aliceSummaryRes.status, 200);
  const aliceSummary = await aliceSummaryRes.json();
  assert.equal(aliceSummary.totalNetCents, 1100);
  assert.deepEqual(aliceSummary.groups, [
    { groupId: group1Id, groupName: 'Dorm Roomies', netCents: 1500 },
    { groupId: group2Id, groupName: 'Study Snacks', netCents: -400 },
  ]);

  // POST /api/settlements validation checks
  const forbiddenPost = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: outsider.cookie,
      'X-CSRF-Token': outsider.csrfToken,
    },
    body: JSON.stringify({
      group_id: group1Id,
      receiver_id: alice.user.id,
      amount_cents: 500,
    }),
  });
  assert.equal(forbiddenPost.status, 403);

  const nonMemberReceiverPost = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: charlie.cookie,
      'X-CSRF-Token': charlie.csrfToken,
    },
    body: JSON.stringify({
      group_id: group1Id,
      receiver_id: outsider.user.id,
      amount_cents: 500,
    }),
  });
  assert.equal(nonMemberReceiverPost.status, 400);

  const sameUserPost = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: charlie.cookie,
      'X-CSRF-Token': charlie.csrfToken,
    },
    body: JSON.stringify({
      group_id: group1Id,
      receiver_id: charlie.user.id,
      amount_cents: 500,
    }),
  });
  assert.equal(sameUserPost.status, 400);

  for (const invalidAmount of [0, -100, 12.5, '500', null]) {
    const badAmountRes = await fetch(`${baseUrl}/api/settlements`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: charlie.cookie,
        'X-CSRF-Token': charlie.csrfToken,
      },
      body: JSON.stringify({
        group_id: group1Id,
        receiver_id: alice.user.id,
        amount_cents: invalidAmount,
      }),
    });
    assert.equal(badAmountRes.status, 400);
  }

  const expensesCountBefore = db
    .prepare('SELECT COUNT(*) AS cnt FROM shared_expenses WHERE group_id = ?')
    .get(group1Id).cnt;

  // Neither payer (Charlie) nor uninvolved member (Bob) may unilaterally mark Alice as paid
  for (const actor of [charlie, bob]) {
    const blockedSettle = await fetch(`${baseUrl}/api/settlements`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: actor.cookie,
        'X-CSRF-Token': actor.csrfToken,
      },
      body: JSON.stringify({
        group_id: group1Id,
        payer_id: charlie.user.id,
        receiver_id: alice.user.id,
        amount_cents: 1500,
      }),
    });
    assert.equal(blockedSettle.status, 403);
  }

  // Record first settlement: receiver (Alice) confirms Charlie paid Alice 1500
  const settle1Res = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: alice.cookie,
      'X-CSRF-Token': alice.csrfToken,
    },
    body: JSON.stringify({
      group_id: group1Id,
      payer_id: charlie.user.id,
      receiver_id: alice.user.id,
      amount_cents: 1500,
      note: 'Venmo utilities share',
    }),
  });
  assert.equal(settle1Res.status, 201);
  const settle1Body = await settle1Res.json();
  assert.equal(settle1Body.settlement.payer_id, charlie.user.id);
  assert.equal(settle1Body.settlement.payer_name, 'Charlie');
  assert.equal(settle1Body.settlement.receiver_id, alice.user.id);
  assert.equal(settle1Body.settlement.receiver_name, 'Alice');
  assert.equal(settle1Body.settlement.amount_cents, 1500);
  assert.equal(settle1Body.settlement.note, 'Venmo utilities share');
  assert.deepEqual(settle1Body.simplifiedTransfers, [
    {
      fromUserId: charlie.user.id,
      fromName: 'Charlie',
      toUserId: bob.user.id,
      toName: 'Bob',
      amountCents: 500,
    },
  ]);

  // Record second settlement: Bob records that Charlie paid Bob 500 (explicit payer_id)
  const settle2Res = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: bob.cookie,
      'X-CSRF-Token': bob.csrfToken,
    },
    body: JSON.stringify({
      group_id: group1Id,
      payer_id: charlie.user.id,
      receiver_id: bob.user.id,
      amount_cents: 500,
      note: 'Cash for detergent',
    }),
  });
  assert.equal(settle2Res.status, 201);
  const settle2Body = await settle2Res.json();
  assert.deepEqual(settle2Body.simplifiedTransfers, []);

  // Verify shared_expenses rows were never mutated or deleted
  const expensesCountAfter = db
    .prepare('SELECT COUNT(*) AS cnt FROM shared_expenses WHERE group_id = ?')
    .get(group1Id).cnt;
  assert.equal(expensesCountAfter, expensesCountBefore);

  // Verify group detail now has 0 simplified transfers and 2 immutable history rows (newest first)
  const afterGroup1Res = await fetch(
    `${baseUrl}/api/settlements/group/${group1Id}`,
    {
      headers: { Cookie: alice.cookie },
    }
  );
  assert.equal(afterGroup1Res.status, 200);
  const afterGroup1 = await afterGroup1Res.json();
  assert.deepEqual(afterGroup1.simplifiedTransfers, []);
  for (const bal of afterGroup1.balances) {
    assert.equal(bal.netCents, 0);
  }
  assert.equal(afterGroup1.history.length, 2);
  assert.equal(afterGroup1.history[0].id, settle2Body.settlement.id);
  assert.equal(afterGroup1.history[1].id, settle1Body.settlement.id);

  // Alice's summary now reflects 0 from Group 1 and -400 from Group 2
  const afterSummaryRes = await fetch(`${baseUrl}/api/settlements/summary`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(afterSummaryRes.status, 200);
  const afterSummary = await afterSummaryRes.json();
  assert.equal(afterSummary.totalNetCents, -400);
});
