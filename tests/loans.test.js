const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-loans-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');

const app = require('../server');
const { closeDb } = require('../db/database');

let server;
let baseUrl;

function formatUtcDateOffset(daysOffset) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

function extractSessionCookie(res) {
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected Set-Cookie header');
  return setCookie.split(';')[0];
}

async function registerUser(name, email, password = 'password123') {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  return { user: body.user, cookie: extractSessionCookie(res), csrfToken: body.csrfToken };
}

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

test('loans endpoints require authentication', async () => {
  const getRes = await fetch(`${baseUrl}/api/loans`);
  assert.equal(getRes.status, 401);

  const postRes = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: 500,
      due_date: formatUtcDateOffset(5),
    }),
  });
  assert.equal(postRes.status, 401);

  const repayRes = await fetch(`${baseUrl}/api/loans/1/repay`, { method: 'PATCH' });
  assert.equal(repayRes.status, 401);

  const delRes = await fetch(`${baseUrl}/api/loans/1`, { method: 'DELETE' });
  assert.equal(delRes.status, 401);
});

test('loans validation rejects invalid payloads', async () => {
  const { cookie, csrfToken } = await registerUser('Validator', 'validator@example.com');
  const futureDate = formatUtcDateOffset(7);

  const invalidCases = [
    {
      direction: 'owed',
      counterparty_name: 'Sam',
      amount_cents: 1000,
      due_date: futureDate,
    },
    {
      direction: 'lent',
      counterparty_name: '   ',
      amount_cents: 1000,
      due_date: futureDate,
    },
    {
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: 12.5,
      due_date: futureDate,
    },
    {
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: 0,
      due_date: futureDate,
    },
    {
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: -500,
      due_date: futureDate,
    },
    {
      direction: 'borrowed',
      counterparty_name: 'Sam',
      amount_cents: '500',
      due_date: futureDate,
    },
    {
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: 1000,
      due_date: '2026-02-30',
    },
    {
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: 1000,
      due_date: '12-01-2026',
    },
    {
      direction: 'lent',
      counterparty_name: 'Sam',
      amount_cents: 1000,
      due_date: futureDate,
      note: 123,
    },
  ];

  for (const payload of invalidCases) {
    const res = await fetch(`${baseUrl}/api/loans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 400, `Expected 400 for payload: ${JSON.stringify(payload)}`);
    const body = await res.json();
    assert.ok(typeof body.error === 'string' && body.error.length > 0);
  }
});

test('loans lifecycle: lent/borrowed, dynamic overdue status, ordering, repay, delete, and user isolation', async () => {
  const alice = await registerUser('Alice', 'alice@example.com');
  const bob = await registerUser('Bob', 'bob@example.com');

  const yesterday = formatUtcDateOffset(-1);
  const today = formatUtcDateOffset(0);
  const nextWeek = formatUtcDateOffset(7);
  const nextMonth = formatUtcDateOffset(30);

  // 1. Alice creates an overdue lent loan (due yesterday)
  const overdueLentRes = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      direction: 'lent',
      counterparty_name: 'Charlie',
      amount_cents: 2500,
      due_date: yesterday,
      note: 'Lunch split',
    }),
  });
  assert.equal(overdueLentRes.status, 201);
  const { loan: overdueLent } = await overdueLentRes.json();
  assert.equal(overdueLent.direction, 'lent');
  assert.equal(overdueLent.amount_cents, 2500);
  assert.equal(overdueLent.status, 'overdue');
  assert.equal(overdueLent.effective_status, 'overdue');
  assert.equal(overdueLent.db_status, 'pending');
  assert.equal(overdueLent.note, 'Lunch split');

  // 2. Alice creates a borrowed loan due today (not overdue yet)
  const todayBorrowedRes = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      direction: 'borrowed',
      counterparty_name: 'Dana',
      amount_cents: 1500,
      due_date: today,
    }),
  });
  assert.equal(todayBorrowedRes.status, 201);
  const { loan: todayBorrowed } = await todayBorrowedRes.json();
  assert.equal(todayBorrowed.status, 'pending');
  assert.equal(todayBorrowed.effective_status, 'pending');
  assert.equal(todayBorrowed.db_status, 'pending');
  assert.equal(todayBorrowed.note, '');

  // 3. Alice creates two more lent loans due later (same date to test id DESC tie-breaker)
  const futureLent1Res = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      direction: 'lent',
      counterparty_name: 'Eve',
      amount_cents: 1000,
      due_date: nextWeek,
    }),
  });
  assert.equal(futureLent1Res.status, 201);
  const { loan: futureLent1 } = await futureLent1Res.json();

  const futureLent2Res = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      direction: 'lent',
      counterparty_name: 'Frank',
      amount_cents: 4000,
      due_date: nextWeek,
    }),
  });
  assert.equal(futureLent2Res.status, 201);
  const { loan: futureLent2 } = await futureLent2Res.json();

  // 4. Alice creates a future borrowed loan that will be repaid
  const toRepayRes = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({
      direction: 'borrowed',
      counterparty_name: 'Grace',
      amount_cents: 3000,
      due_date: nextMonth,
    }),
  });
  assert.equal(toRepayRes.status, 201);
  const { loan: toRepay } = await toRepayRes.json();

  // 5. Bob sees zero loans and zero summary (user isolation)
  const bobListRes = await fetch(`${baseUrl}/api/loans`, {
    headers: { Cookie: bob.cookie },
  });
  assert.equal(bobListRes.status, 200);
  const bobList = await bobListRes.json();
  assert.deepEqual(bobList.loans, []);
  assert.deepEqual(bobList.summary, {
    activeCount: 0,
    overdueCount: 0,
    totalLentPendingCents: 0,
    totalBorrowedPendingCents: 0,
  });

  // 6. Bob cannot repay or delete Alice's loan (404)
  const bobRepayRes = await fetch(`${baseUrl}/api/loans/${overdueLent.id}/repay`, {
    method: 'PATCH',
    headers: { Cookie: bob.cookie, 'X-CSRF-Token': bob.csrfToken },
  });
  assert.equal(bobRepayRes.status, 404);

  const bobDeleteRes = await fetch(`${baseUrl}/api/loans/${overdueLent.id}`, {
    method: 'DELETE',
    headers: { Cookie: bob.cookie, 'X-CSRF-Token': bob.csrfToken },
  });
  assert.equal(bobDeleteRes.status, 404);

  // 7. Alice lists her loans: check summary and ordering
  const listBeforeRepayRes = await fetch(`${baseUrl}/api/loans`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(listBeforeRepayRes.status, 200);
  const listBeforeRepay = await listBeforeRepayRes.json();
  assert.deepEqual(
    listBeforeRepay.loans.map((l) => l.id),
    [overdueLent.id, todayBorrowed.id, futureLent2.id, futureLent1.id, toRepay.id]
  );
  assert.deepEqual(listBeforeRepay.summary, {
    activeCount: 5,
    overdueCount: 1,
    totalLentPendingCents: 7500,
    totalBorrowedPendingCents: 4500,
  });

  // 8. Alice repays the overdue loan -> status becomes 'repaid' (not 'overdue') and moves after pending loans
  const repayOverdueRes = await fetch(`${baseUrl}/api/loans/${overdueLent.id}/repay`, {
    method: 'PATCH',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(repayOverdueRes.status, 200);
  const { loan: repaidLoan } = await repayOverdueRes.json();
  assert.equal(repaidLoan.status, 'repaid');
  assert.equal(repaidLoan.effective_status, 'repaid');
  assert.equal(repaidLoan.db_status, 'repaid');
  assert.ok(repaidLoan.repaid_at);

  // 9. Re-repaying the already repaid loan returns 409
  const doubleRepayRes = await fetch(`${baseUrl}/api/loans/${overdueLent.id}/repay`, {
    method: 'PATCH',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(doubleRepayRes.status, 409);

  // 10. Invalid / non-existent IDs on repay & delete
  const badIdRepay = await fetch(`${baseUrl}/api/loans/not-a-number/repay`, {
    method: 'PATCH',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(badIdRepay.status, 400);

  const missingRepay = await fetch(`${baseUrl}/api/loans/999999/repay`, {
    method: 'PATCH',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(missingRepay.status, 404);

  const badIdDelete = await fetch(`${baseUrl}/api/loans/0`, {
    method: 'DELETE',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(badIdDelete.status, 400);

  // 11. Alice deletes one pending loan
  const deleteRes = await fetch(`${baseUrl}/api/loans/${futureLent1.id}`, {
    method: 'DELETE',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(deleteRes.status, 200);
  assert.deepEqual(await deleteRes.json(), { deleted: true });

  // Deleting again returns 404
  const deleteAgainRes = await fetch(`${baseUrl}/api/loans/${futureLent1.id}`, {
    method: 'DELETE',
    headers: { Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(deleteAgainRes.status, 404);

  // 12. Verify final list order and summary for Alice
  const finalListRes = await fetch(`${baseUrl}/api/loans`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(finalListRes.status, 200);
  const finalList = await finalListRes.json();
  assert.deepEqual(
    finalList.loans.map((l) => l.id),
    [todayBorrowed.id, futureLent2.id, toRepay.id, overdueLent.id]
  );
  assert.deepEqual(finalList.summary, {
    activeCount: 3,
    overdueCount: 0,
    totalLentPendingCents: 4000,
    totalBorrowedPendingCents: 4500,
  });
});
