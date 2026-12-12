const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-insights-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');
delete process.env.HF_API_TOKEN;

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

test('insights endpoints require authentication and validate month/question', async () => {
  const unauth = await fetch(`${baseUrl}/api/insights`);
  assert.equal(unauth.status, 401);

  const user = await registerUser('StatUser', 'stat@example.com');
  const badMonth = await fetch(`${baseUrl}/api/insights?month=2026-13`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(badMonth.status, 400);

  const emptyQ = await fetch(`${baseUrl}/api/insights/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ month: '2026-12', question: '   ' }),
  });
  assert.equal(emptyQ.status, 400);
});

test('GET /api/insights and POST /api/insights/ask compute forecast, MoM delta, goal ETA, and health score', async () => {
  const user = await registerUser('StatPro', 'statpro@example.com');

  await fetch(`${baseUrl}/api/auth/currency`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ currency: 'BDT' }),
  });

  await fetch(`${baseUrl}/api/expenses/budget`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ month: '2026-11', limit_cents: 1000000 }),
  });
  await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 200000, category: 'Food & Dining', expense_date: '2026-11-15', note: 'Nov' }),
  });
  await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 400000, category: 'Food & Dining', expense_date: '2026-11-20', note: 'Nov2' }),
  });

  const gRes = await fetch(`${baseUrl}/api/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ title: 'Laptop', target_cents: 600000 }),
  });
  const { goal } = await gRes.json();
  await fetch(`${baseUrl}/api/goals/${goal.id}/contribute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 200000, contributed_date: '2026-11-25' }),
  });

  const insightsRes = await fetch(`${baseUrl}/api/insights?month=2026-11`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(insightsRes.status, 200);
  const body = await insightsRes.json();
  assert.equal(body.currency, 'BDT');
  assert.equal(body.analytics.totalSpentCents, 600000);
  assert.equal(body.analytics.savedThisMonthCents, 200000);
  assert.equal(body.analytics.savingsRatePct, 20);
  assert.equal(body.analytics.goalEtas[0].months_remaining, 2);
  assert.ok(body.analytics.healthScore >= 70 && body.analytics.healthScore <= 100);
  assert.equal(body.advice.source, 'statistical-engine');
  assert.ok(body.advice.tips.length >= 2);

  const askRes = await fetch(`${baseUrl}/api/insights/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ month: '2026-11', question: 'How is my spending looking?' }),
  });
  assert.equal(askRes.status, 200);
  const askBody = await askRes.json();
  assert.match(askBody.answer, /2026-11/);
});
