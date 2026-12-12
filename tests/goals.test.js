const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-goals-test-'));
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

async function registerUser(name, email, password = 'password123') {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const body = await res.json();
  return { user: body.user, cookie, csrfToken: body.csrfToken };
}

test('goals endpoints require authentication', async () => {
  const res = await fetch(`${baseUrl}/api/goals`);
  assert.equal(res.status, 401);

  const pendingRes = await fetch(`${baseUrl}/api/groups/pending`);
  assert.equal(pendingRes.status, 401);
});

test('goals CRUD, monthly savings contribution tracking, and user isolation', async () => {
  const userA = await registerUser('Alice', 'alice-goals@example.com');
  const userB = await registerUser('Bob', 'bob-goals@example.com');

  const createRes = await fetch(`${baseUrl}/api/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
    body: JSON.stringify({ title: 'Laptop Goal', target_cents: 5000000 }),
  });
  assert.equal(createRes.status, 201);
  const { goal } = await createRes.json();
  assert.equal(goal.title, 'Laptop Goal');
  assert.equal(goal.saved_cents, 0);
  assert.equal(goal.achieved, false);

  const contrib1 = await fetch(`${baseUrl}/api/goals/${goal.id}/contribute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
    body: JSON.stringify({
      amount_cents: 150000,
      contributed_date: '2026-12-09',
      note: 'December savings',
    }),
  });
  assert.equal(contrib1.status, 201);

  // User B cannot contribute to or delete User A's goal
  const forbidContrib = await fetch(`${baseUrl}/api/goals/${goal.id}/contribute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userB.cookie, 'X-CSRF-Token': userB.csrfToken },
    body: JSON.stringify({ amount_cents: 1000 }),
  });
  assert.equal(forbidContrib.status, 404);

  const contrib2 = await fetch(`${baseUrl}/api/goals/${goal.id}/contribute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
    body: JSON.stringify({
      amount_cents: 4850000,
      contributed_date: '2026-12-10',
      note: 'Final deposit',
    }),
  });
  assert.equal(contrib2.status, 201);
  const c2Body = await contrib2.json();
  assert.equal(c2Body.goal.saved_cents, 5000000);
  assert.equal(c2Body.goal.achieved, true);
  assert.equal(c2Body.goal.percent, 100);

  const listRes = await fetch(`${baseUrl}/api/goals?month=2026-12`, {
    headers: { Cookie: userA.cookie },
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.savedThisMonthCents, 5000000);
  assert.equal(listBody.recentContributions.length, 2);

  const delRes = await fetch(`${baseUrl}/api/goals/${goal.id}`, {
    method: 'DELETE',
    headers: { Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
  });
  assert.equal(delRes.status, 200);
});

test('GET /api/groups/pending lists pending member bill approvals', async () => {
  const payer = await registerUser('Nabil', 'nabil-pending@example.com');
  const member = await registerUser('Ami', 'ami-pending@example.com');

  const gRes = await fetch(`${baseUrl}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ name: 'Hostel 4B' }),
  });
  const { group } = await gRes.json();

  await fetch(`${baseUrl}/api/groups/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
    body: JSON.stringify({ invite_code: group.invite_code }),
  });

  await fetch(`${baseUrl}/api/groups/${group.id}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({
      description: 'Water Filter Refill',
      total_cents: 36000,
      split_type: 'equal',
      expense_date: '2026-12-09',
      paid_by: payer.user.id,
      participant_ids: [payer.user.id, member.user.id],
    }),
  });

  const pendingRes = await fetch(`${baseUrl}/api/groups/pending`, {
    headers: { Cookie: member.cookie },
  });
  assert.equal(pendingRes.status, 200);
  const { pendingApprovals } = await pendingRes.json();
  assert.equal(pendingApprovals.length, 1);
  assert.equal(pendingApprovals[0].description, 'Water Filter Refill');
  assert.equal(pendingApprovals[0].share_cents, 18000);
});
