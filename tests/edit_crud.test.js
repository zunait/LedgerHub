const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-edit-test-'));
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

async function registerUser(name, email) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'password123' }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const body = await res.json();
  return { user: body.user, cookie, csrfToken: body.csrfToken };
}

test('PATCH /api/expenses/:id and DELETE /api/expenses/budget work with ownership checks', async () => {
  const userA = await registerUser('UserA', 'edita@example.com');
  const userB = await registerUser('UserB', 'editb@example.com');

  const createRes = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
    body: JSON.stringify({ amount_cents: 15000, category: 'Food & Dining', expense_date: '2026-12-09', note: 'Lunch' }),
  });
  const { expense } = await createRes.json();

  const patchRes = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
    body: JSON.stringify({ amount_cents: 22000, note: 'Updated Lunch' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.expense.amount_cents, 22000);
  assert.equal(patched.expense.note, 'Updated Lunch');

  const otherPatch = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: userB.cookie, 'X-CSRF-Token': userB.csrfToken },
    body: JSON.stringify({ amount_cents: 100 }),
  });
  assert.equal(otherPatch.status, 404);

  await fetch(`${baseUrl}/api/expenses/budget`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
    body: JSON.stringify({ month: '2026-12', limit_cents: 500000 }),
  });
  const clearRes = await fetch(`${baseUrl}/api/expenses/budget?month=2026-12`, {
    method: 'DELETE',
    headers: { Cookie: userA.cookie, 'X-CSRF-Token': userA.csrfToken },
  });
  assert.equal(clearRes.status, 200);
  const clearBody = await clearRes.json();
  assert.equal(clearBody.limit_cents, null);
});

test('PATCH /api/goals/:id, DELETE contribution undo, PATCH /api/loans/:id, and DELETE shared bill guards', async () => {
  const payer = await registerUser('Payer', 'editpayer@example.com');
  const member = await registerUser('Member', 'editmember@example.com');

  // Goal edit + contribution undo
  const gRes = await fetch(`${baseUrl}/api/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ title: 'Laptop', target_cents: 4000000 }),
  });
  const { goal } = await gRes.json();
  const cRes = await fetch(`${baseUrl}/api/goals/${goal.id}/contribute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ amount_cents: 100000, contributed_date: '2026-12-09' }),
  });
  const { contribution } = await cRes.json();

  const patchGoal = await fetch(`${baseUrl}/api/goals/${goal.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ title: 'New Laptop', target_cents: 5000000 }),
  });
  assert.equal(patchGoal.status, 200);
  assert.equal((await patchGoal.json()).goal.title, 'New Laptop');

  const undoContrib = await fetch(`${baseUrl}/api/goals/contributions/${contribution.id}`, {
    method: 'DELETE',
    headers: { Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
  });
  assert.equal(undoContrib.status, 200);

  // Loan edit
  const lRes = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ direction: 'lent', counterparty_name: 'Tariq', amount_cents: 30000, due_date: '2026-12-15' }),
  });
  const { loan } = await lRes.json();
  const patchLoan = await fetch(`${baseUrl}/api/loans/${loan.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ amount_cents: 45000, note: 'Updated fare' }),
  });
  assert.equal(patchLoan.status, 200);
  assert.equal((await patchLoan.json()).loan.amount_cents, 45000);

  // Shared bill delete guard
  const grpRes = await fetch(`${baseUrl}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({ name: 'Room 101' }),
  });
  const { group } = await grpRes.json();
  await fetch(`${baseUrl}/api/groups/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
    body: JSON.stringify({ invite_code: group.invite_code }),
  });

  const billRes = await fetch(`${baseUrl}/api/groups/${group.id}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
    body: JSON.stringify({
      description: 'Water',
      total_cents: 20000,
      split_type: 'equal',
      expense_date: '2026-12-09',
      paid_by: payer.user.id,
      participant_ids: [payer.user.id, member.user.id],
    }),
  });
  const { expense: bill } = await billRes.json();

  // Member (not payer/creator) cannot delete pending bill
  const forbidDel = await fetch(`${baseUrl}/api/groups/${group.id}/expenses/${bill.id}`, {
    method: 'DELETE',
    headers: { Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
  });
  assert.equal(forbidDel.status, 403);

  // Payer can delete pending bill
  const delPending = await fetch(`${baseUrl}/api/groups/${group.id}/expenses/${bill.id}`, {
    method: 'DELETE',
    headers: { Cookie: payer.cookie, 'X-CSRF-Token': payer.csrfToken },
  });
  assert.equal(delPending.status, 200);
});

test('loans support partial repayments and accurately reduce pending summary totals', async () => {
  const user = await registerUser('PartialLoan', 'partialloan@example.com');

  const createRes = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({
      direction: 'lent',
      counterparty_name: 'Nabil',
      amount_cents: 50000,
      due_date: '2026-12-30',
      note: 'Books',
    }),
  });
  const { loan } = await createRes.json();

  const part1 = await fetch(`${baseUrl}/api/loans/${loan.id}/repay`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 20000, note: 'First installment' }),
  });
  assert.equal(part1.status, 200);
  const p1Body = await part1.json();
  assert.equal(p1Body.loan.repaid_cents, 20000);
  assert.equal(p1Body.loan.remaining_cents, 30000);
  assert.equal(p1Body.loan.status, 'pending');

  const overpay = await fetch(`${baseUrl}/api/loans/${loan.id}/repay`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 35000 }),
  });
  assert.equal(overpay.status, 400);

  const listRes = await fetch(`${baseUrl}/api/loans`, { headers: { Cookie: user.cookie } });
  const listBody = await listRes.json();
  assert.equal(listBody.summary.totalLentPendingCents, 30000);

  const part2 = await fetch(`${baseUrl}/api/loans/${loan.id}/repay`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 30000, note: 'Final' }),
  });
  assert.equal(part2.status, 200);
  assert.equal((await part2.json()).loan.status, 'repaid');

  const histRes = await fetch(`${baseUrl}/api/loans/${loan.id}/repayments`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(histRes.status, 200);
  assert.equal((await histRes.json()).repayments.length, 2);
});

test('groups support add-by-email, approve-all, pending settlements, and safe leave', async () => {
  const alice = await registerUser('AliceGrp', 'alicegrp@example.com');
  const bob = await registerUser('BobGrp', 'bobgrp@example.com');

  const gRes = await fetch(`${baseUrl}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({ name: 'Hostel 4C' }),
  });
  const { group } = await gRes.json();

  const addRes = await fetch(`${baseUrl}/api/groups/${group.id}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({ email: 'bobgrp@example.com' }),
  });
  assert.equal(addRes.status, 201);

  await fetch(`${baseUrl}/api/groups/${group.id}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      description: 'Internet',
      total_cents: 40000,
      split_type: 'equal',
      expense_date: '2026-12-09',
      paid_by: alice.user.id,
      participant_ids: [alice.user.id, bob.user.id],
    }),
  });

  const appAllRes = await fetch(`${baseUrl}/api/groups/${group.id}/approve-all`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'X-CSRF-Token': bob.csrfToken },
  });
  assert.equal(appAllRes.status, 200);
  assert.equal((await appAllRes.json()).approvedCount, 1);

  const pendingSettle = await fetch(`${baseUrl}/api/settlements/pending`, {
    headers: { Cookie: bob.cookie },
  });
  assert.equal(pendingSettle.status, 200);
  const { pendingTransfers } = await pendingSettle.json();
  assert.equal(pendingTransfers.length, 1);
  assert.equal(pendingTransfers[0].amountCents, 20000);
  assert.equal(pendingTransfers[0].iAmPayer, true);

  // Bob cannot leave while owing 20000
  const leaveBlocked = await fetch(`${baseUrl}/api/groups/${group.id}/leave`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'X-CSRF-Token': bob.csrfToken },
  });
  assert.equal(leaveBlocked.status, 409);

  // Receiver (Alice) confirms Bob paid 20000, then Bob leaves cleanly
  const settleOkRes = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      group_id: group.id,
      payer_id: bob.user.id,
      receiver_id: alice.user.id,
      amount_cents: 20000,
    }),
  });
  assert.equal(settleOkRes.status, 201);

  const leaveOk = await fetch(`${baseUrl}/api/groups/${group.id}/leave`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'X-CSRF-Token': bob.csrfToken },
  });
  assert.equal(leaveOk.status, 200);
});


