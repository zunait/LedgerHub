const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-groups-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');

const app = require('../server');
const { closeDb } = require('../db/database');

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

const csrfByCookie = new Map();

async function registerUser(name, email) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'password123' }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie);
  const cookie = setCookie.split(';')[0];
  if (body.csrfToken) csrfByCookie.set(cookie, body.csrfToken);
  return {
    user: body.user,
    cookie,
  };
}

async function apiJson(pathname, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (cookie) {
    headers.Cookie = cookie;
    const csrf = csrfByCookie.get(cookie);
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('groups endpoints require authentication', async () => {
  const listRes = await apiJson('/api/groups');
  assert.equal(listRes.status, 401);

  const createRes = await apiJson('/api/groups', {
    method: 'POST',
    body: { name: 'Unauth Group' },
  });
  assert.equal(createRes.status, 401);
});

test('group creation, listing, joining, access control, shared expenses, and confirmation lifecycle', async () => {
  const alice = await registerUser('Alice', 'alice@example.com');
  const bob = await registerUser('Bob', 'bob@example.com');
  const carol = await registerUser('Carol', 'carol@example.com');
  const outsider = await registerUser('Outsider', 'outsider@example.com');

  // 1. Validation on create group
  const badCreate = await apiJson('/api/groups', {
    method: 'POST',
    cookie: alice.cookie,
    body: { name: '   ' },
  });
  assert.equal(badCreate.status, 400);

  // 2. Alice creates a group
  const createRes = await apiJson('/api/groups', {
    method: 'POST',
    cookie: alice.cookie,
    body: { name: 'Dorm Room 4B' },
  });
  assert.equal(createRes.status, 201);
  const group = createRes.data.group;
  assert.equal(group.name, 'Dorm Room 4B');
  assert.match(group.invite_code, /^[A-Z0-9]{8}$/);
  assert.equal(group.memberCount, 1);

  // 3. Bob and Carol join using lowercase/trimmed invite_code
  const badJoin = await apiJson('/api/groups/join', {
    method: 'POST',
    cookie: bob.cookie,
    body: { invite_code: 'NOPE1234' },
  });
  assert.equal(badJoin.status, 404);

  const bobJoin = await apiJson('/api/groups/join', {
    method: 'POST',
    cookie: bob.cookie,
    body: { invite_code: `  ${group.invite_code.toLowerCase()}  ` },
  });
  assert.equal(bobJoin.status, 200);
  assert.equal(bobJoin.data.group.id, group.id);
  assert.equal(bobJoin.data.group.memberCount, 2);

  // Duplicate join returns 409
  const dupJoin = await apiJson('/api/groups/join', {
    method: 'POST',
    cookie: bob.cookie,
    body: { invite_code: group.invite_code },
  });
  assert.equal(dupJoin.status, 409);

  const carolJoin = await apiJson('/api/groups/join', {
    method: 'POST',
    cookie: carol.cookie,
    body: { invite_code: group.invite_code },
  });
  assert.equal(carolJoin.status, 200);
  assert.equal(carolJoin.data.group.memberCount, 3);

  // 4. GET /api/groups lists only member groups
  const aliceGroups = await apiJson('/api/groups', { cookie: alice.cookie });
  assert.equal(aliceGroups.status, 200);
  assert.equal(aliceGroups.data.groups.length, 1);
  assert.equal(aliceGroups.data.groups[0].memberCount, 3);
  assert.equal(aliceGroups.data.groups[0].invite_code, group.invite_code);

  const outsiderGroups = await apiJson('/api/groups', { cookie: outsider.cookie });
  assert.equal(outsiderGroups.status, 200);
  assert.equal(outsiderGroups.data.groups.length, 0);

  // 5. GET /api/groups/:groupId enforces existence and membership
  const missingGroup = await apiJson('/api/groups/999999', { cookie: alice.cookie });
  assert.equal(missingGroup.status, 404);

  const outsiderDetail = await apiJson(`/api/groups/${group.id}`, { cookie: outsider.cookie });
  assert.equal(outsiderDetail.status, 403);

  // 6. Create equal split expense (1000 cents across 3 members -> 334, 333, 333)
  const equalExpenseRes = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Groceries',
      total_cents: 1000,
      split_type: 'equal',
      expense_date: '2026-12-01',
    },
  });
  assert.equal(equalExpenseRes.status, 201);
  const equalExpense = equalExpenseRes.data.expense;
  assert.equal(equalExpense.status, 'pending');
  assert.equal(equalExpense.paid_by, alice.user.id);
  assert.equal(equalExpense.splits.length, 3);
  assert.equal(
    equalExpense.splits.reduce((sum, s) => sum + s.share_cents, 0),
    1000
  );

  const aliceSplit = equalExpense.splits.find((s) => s.user_id === alice.user.id);
  const bobSplit = equalExpense.splits.find((s) => s.user_id === bob.user.id);
  const carolSplit = equalExpense.splits.find((s) => s.user_id === carol.user.id);
  assert.equal(aliceSplit.share_cents, 334);
  assert.equal(aliceSplit.confirm_status, 'confirmed');
  assert.ok(aliceSplit.confirmed_at);
  assert.equal(bobSplit.share_cents, 333);
  assert.equal(bobSplit.confirm_status, 'pending');
  assert.equal(carolSplit.share_cents, 333);
  assert.equal(carolSplit.confirm_status, 'pending');

  // 7. Confirmation transitions: Bob confirms -> still pending; Carol confirms -> confirmed
  const bobConfirm = await apiJson(
    `/api/groups/${group.id}/expenses/${equalExpense.id}/confirm`,
    {
      method: 'POST',
      cookie: bob.cookie,
      body: { status: 'confirmed' },
    }
  );
  assert.equal(bobConfirm.status, 200);
  assert.equal(bobConfirm.data.expense.status, 'pending');

  const carolConfirm = await apiJson(
    `/api/groups/${group.id}/expenses/${equalExpense.id}/confirm`,
    {
      method: 'POST',
      cookie: carol.cookie,
      body: { status: 'confirmed' },
    }
  );
  assert.equal(carolConfirm.status, 200);
  assert.equal(carolConfirm.data.expense.status, 'confirmed');

  // 8. 1-person equal split auto-confirms immediately
  const soloRes = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Solo coffee',
      total_cents: 450,
      split_type: 'equal',
      expense_date: '2026-12-02',
      participant_ids: [alice.user.id],
    },
  });
  assert.equal(soloRes.status, 201);
  assert.equal(soloRes.data.expense.status, 'confirmed');
  assert.equal(soloRes.data.expense.splits.length, 1);

  // Non-participant Carol cannot confirm Alice's solo expense
  const nonParticipantConfirm = await apiJson(
    `/api/groups/${group.id}/expenses/${soloRes.data.expense.id}/confirm`,
    {
      method: 'POST',
      cookie: carol.cookie,
      body: { status: 'confirmed' },
    }
  );
  assert.equal(nonParticipantConfirm.status, 403);

  // 9. Custom split validation rejections
  const outsiderPaidBy = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Invalid payer',
      total_cents: 500,
      split_type: 'equal',
      expense_date: '2026-12-02',
      paid_by: outsider.user.id,
    },
  });
  assert.equal(outsiderPaidBy.status, 400);

  const badSumCustom = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Bad custom sum',
      total_cents: 1000,
      split_type: 'custom',
      expense_date: '2026-12-02',
      splits: [
        { user_id: alice.user.id, share_cents: 400 },
        { user_id: bob.user.id, share_cents: 400 },
      ],
    },
  });
  assert.equal(badSumCustom.status, 400);

  const outsiderSplit = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Outsider in split',
      total_cents: 1000,
      split_type: 'custom',
      expense_date: '2026-12-02',
      splits: [
        { user_id: alice.user.id, share_cents: 500 },
        { user_id: outsider.user.id, share_cents: 500 },
      ],
    },
  });
  assert.equal(outsiderSplit.status, 400);

  const badDateRes = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Invalid calendar date',
      total_cents: 500,
      split_type: 'equal',
      expense_date: '2026-02-30',
    },
  });
  assert.equal(badDateRes.status, 400);

  // 10. Valid custom split + rejection flow
  const customRes = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: alice.cookie,
    body: {
      description: 'Utilities',
      total_cents: 1500,
      split_type: 'custom',
      expense_date: '2026-12-02',
      paid_by: bob.user.id,
      splits: [
        { user_id: alice.user.id, share_cents: 500 },
        { user_id: bob.user.id, share_cents: 1000 },
      ],
    },
  });
  assert.equal(customRes.status, 201);
  assert.equal(customRes.data.expense.paid_by, bob.user.id);
  assert.equal(customRes.data.expense.status, 'pending');

  const bobReject = await apiJson(
    `/api/groups/${group.id}/expenses/${customRes.data.expense.id}/confirm`,
    {
      method: 'POST',
      cookie: bob.cookie,
      body: { status: 'rejected' },
    }
  );
  assert.equal(bobReject.status, 200);
  assert.equal(bobReject.data.expense.status, 'rejected');

  // 11. GET /api/groups/:groupId returns members and expenses with enriched split user info
  const detailRes = await apiJson(`/api/groups/${group.id}`, { cookie: bob.cookie });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.data.group.name, 'Dorm Room 4B');
  assert.equal(detailRes.data.members.length, 3);
  assert.equal(detailRes.data.expenses.length, 3);
  for (const exp of detailRes.data.expenses) {
    assert.ok(Array.isArray(exp.splits));
    for (const split of exp.splits) {
      assert.ok(typeof split.name === 'string' && split.name.length > 0);
      assert.ok(typeof split.email === 'string' && split.email.includes('@'));
    }
  }
});

test('group QR loan request requires approver confirmation and merges into A->B->C settlement simplification', async () => {
  const alice = await registerUser('Alice QR', 'alice.qr@example.com');
  const bob = await registerUser('Bob QR', 'bob.qr@example.com');
  const carol = await registerUser('Carol QR', 'carol.qr@example.com');

  const { data: created } = await apiJson('/api/groups', {
    method: 'POST',
    cookie: alice.cookie,
    body: { name: 'Chai Club', base_currency: 'BDT' },
  });
  const group = created.group;

  await apiJson('/api/groups/join', { method: 'POST', cookie: bob.cookie, body: { invite_code: group.invite_code } });
  await apiJson('/api/groups/join', { method: 'POST', cookie: carol.cookie, body: { invite_code: group.invite_code } });

  // Bob pays 1000 split with Carol (Carol owes Bob 500)
  const billRes = await apiJson(`/api/groups/${group.id}/expenses`, {
    method: 'POST',
    cookie: bob.cookie,
    body: {
      description: 'Chai & snacks',
      total_cents: 1000,
      split_type: 'equal',
      expense_date: '2026-12-13',
      paid_by: bob.user.id,
      participant_ids: [bob.user.id, carol.user.id],
    },
  });
  assert.equal(billRes.status, 201);
  const carolConfirm = await apiJson(`/api/groups/${group.id}/expenses/${billRes.data.expense.id}/confirm`, {
    method: 'POST',
    cookie: carol.cookie,
    body: { status: 'confirmed' },
  });
  assert.equal(carolConfirm.status, 200);

  // Bob borrows 500 from Alice via QR Loan Request -> approver must be Alice
  const qrRes = await apiJson(`/api/groups/${group.id}/loans`, {
    method: 'POST',
    cookie: bob.cookie,
    body: { friend_id: alice.user.id, mode: 'borrow', amount_cents: 500, note: 'Bus cash' },
  });
  assert.equal(qrRes.status, 201);
  assert.equal(qrRes.data.loanRequest.status, 'pending');
  assert.equal(qrRes.data.loanRequest.approver_id, alice.user.id);
  const token = qrRes.data.loanRequest.qr_token;
  assert.ok(token && token.length >= 16);

  // Carol cannot approve Alice's QR loan request
  const carolTry = await apiJson(`/api/groups/loan-requests/${token}/respond`, {
    method: 'POST',
    cookie: carol.cookie,
    body: { status: 'approved' },
  });
  assert.equal(carolTry.status, 403);

  // Alice views via QR token & approves
  const lookup = await apiJson(`/api/groups/loan-requests/${token}`, { cookie: alice.cookie });
  assert.equal(lookup.status, 200);
  assert.equal(lookup.data.loanRequest.group_name, 'Chai Club');

  const aliceApprove = await apiJson(`/api/groups/loan-requests/${token}/respond`, {
    method: 'POST',
    cookie: alice.cookie,
    body: { status: 'approved' },
  });
  assert.equal(aliceApprove.status, 200);
  assert.equal(aliceApprove.data.loanRequest.status, 'approved');
  assert.equal(aliceApprove.data.loanRequest.approved_by, alice.user.id);

  // Settlements simplify Carol->Bob(500) + Bob->Alice(500) into ONE direct transfer Carol->Alice(500)
  const settleRes = await apiJson(`/api/settlements/group/${group.id}`, { cookie: alice.cookie });
  assert.equal(settleRes.status, 200);
  assert.equal(settleRes.data.simplifiedTransfers.length, 1);
  assert.equal(settleRes.data.simplifiedTransfers[0].fromUserId, carol.user.id);
  assert.equal(settleRes.data.simplifiedTransfers[0].toUserId, alice.user.id);
  assert.equal(settleRes.data.simplifiedTransfers[0].amountCents, 500);
});
