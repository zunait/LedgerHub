const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-demo-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');

const app = require('../server');
const { getDb, closeDb } = require('../db/database');
const { DEMO_EMAIL, DEMO_PASSWORD, ensureDemoAccount } = require('../services/demoAccount');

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

test('CSV export neutralizes formula cells, password change updates credentials, and demo seed/reset scopes to user', async () => {
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'DemoUser', email: 'demouser@example.com', password: 'password123' }),
  });
  assert.equal(regRes.status, 201);
  const cookie = regRes.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await regRes.json();

  // Formula-injection note test
  await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ amount_cents: 1234, category: 'Other', expense_date: '2026-12-09', note: '=SUM(A1:A2)' }),
  });

  const csvRes = await fetch(`${baseUrl}/api/expenses/export?month=2026-12`, {
    headers: { Cookie: cookie },
  });
  assert.equal(csvRes.status, 200);
  const csv = await csvRes.text();
  assert.match(csv, /^Date,Category,Note,Amount/);
  assert.match(csv, /"'=SUM\(A1:A2\)"/);
  assert.match(csv, /"12\.34"/);

  // Password change
  const badPw = await fetch(`${baseUrl}/api/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ current_password: 'wrong', new_password: 'newpassword99' }),
  });
  assert.equal(badPw.status, 401);

  const okPw = await fetch(`${baseUrl}/api/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ current_password: 'password123', new_password: 'newpassword99' }),
  });
  assert.equal(okPw.status, 200);

  const loginNew = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demouser@example.com', password: 'newpassword99' }),
  });
  assert.equal(loginNew.status, 200);

  // Demo seed & reset: blocked for standard users, allowed for admins
  const blockedRes = await fetch(`${baseUrl}/api/demo/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ month: '2026-12' }),
  });
  assert.equal(blockedRes.status, 403);

  getDb().prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run('demouser@example.com');

  const seedRes = await fetch(`${baseUrl}/api/demo/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ month: '2026-12' }),
  });
  assert.equal(seedRes.status, 201);

  const expList = await (await fetch(`${baseUrl}/api/expenses?month=2026-12`, { headers: { Cookie: cookie } })).json();
  assert.ok(expList.expenses.length >= 5);

  const resetRes = await fetch(`${baseUrl}/api/demo/reset`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken },
  });
  assert.equal(resetRes.status, 200);

  const expAfter = await (await fetch(`${baseUrl}/api/expenses?month=2026-12`, { headers: { Cookie: cookie } })).json();
  assert.equal(expAfter.expenses.length, 0);
});

test('ensureDemoAccount creates pre-verified presentation demo account idempotently and supports login', async () => {
  const db = getDb();
  const first = ensureDemoAccount(db, '2026-12');
  assert.equal(first.created, true);

  const second = ensureDemoAccount(db, '2026-12');
  assert.equal(second.created, false);
  assert.equal(second.userId, first.userId);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.user.email, DEMO_EMAIL);
  assert.equal(loginBody.user.email_verified, true);
});
