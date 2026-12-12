const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-expenses-test-'));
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

async function registerUser(name, email, password = 'password123') {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected Set-Cookie header');
  const cookie = setCookie.split(';')[0];
  if (body.csrfToken) csrfByCookie.set(cookie, body.csrfToken);
  return { user: body.user, cookie };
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

test('all /api/expenses endpoints require authentication', async () => {
  const checks = [
    apiJson('/api/expenses'),
    apiJson('/api/expenses', {
      method: 'POST',
      body: { amount_cents: 500, category: 'Food', expense_date: '2026-04-01' },
    }),
    apiJson('/api/expenses/1', { method: 'DELETE' }),
    apiJson('/api/expenses/budget'),
    apiJson('/api/expenses/budget', {
      method: 'PUT',
      body: { month: '2026-04', limit_cents: 10000 },
    }),
    apiJson('/api/expenses/summary'),
  ];

  const results = await Promise.all(checks);
  for (const res of results) {
    assert.equal(res.status, 401);
    assert.ok(res.data.error);
  }
});

test('POST /api/expenses validates integer cents, category, date, and note', async () => {
  const { cookie } = await registerUser('Alice', 'alice-exp@example.com');

  const invalidPayloads = [
    { amount_cents: 12.5, category: 'Food', expense_date: '2026-04-01' },
    { amount_cents: 0, category: 'Food', expense_date: '2026-04-01' },
    { amount_cents: -200, category: 'Food', expense_date: '2026-04-01' },
    { amount_cents: '500', category: 'Food', expense_date: '2026-04-01' },
    { amount_cents: 500, category: '   ', expense_date: '2026-04-01' },
    { amount_cents: 500, category: 'Food', expense_date: '2026-4-1' },
    { amount_cents: 500, category: 'Food', expense_date: '2026-02-30' },
    { amount_cents: 500, category: 'Food', expense_date: '2026-13-01' },
    { amount_cents: 500, category: 'Food', expense_date: '2026-04-01', note: 123 },
  ];

  for (const payload of invalidPayloads) {
    const res = await apiJson('/api/expenses', { method: 'POST', cookie, body: payload });
    assert.equal(res.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}`);
    assert.equal(typeof res.data.error, 'string');
  }

  // Valid without note -> defaults to ''
  const created1 = await apiJson('/api/expenses', {
    method: 'POST',
    cookie,
    body: { amount_cents: 1250, category: '  Food  ', expense_date: '2026-04-05' },
  });
  assert.equal(created1.status, 201);
  assert.equal(created1.data.expense.amount_cents, 1250);
  assert.equal(created1.data.expense.category, 'Food');
  assert.equal(created1.data.expense.note, '');
  assert.equal(created1.data.expense.expense_date, '2026-04-05');

  // Valid with note
  const created2 = await apiJson('/api/expenses', {
    method: 'POST',
    cookie,
    body: {
      amount_cents: 450,
      category: 'Coffee',
      expense_date: '2026-04-05',
      note: 'Latte between classes',
    },
  });
  assert.equal(created2.status, 201);
  assert.equal(created2.data.expense.note, 'Latte between classes');
});

test('GET /api/expenses filters by month, orders DESC, and enforces user ownership on GET and DELETE', async () => {
  const userA = await registerUser('UserA', 'usera-exp@example.com');
  const userB = await registerUser('UserB', 'userb-exp@example.com');

  const e1 = await apiJson('/api/expenses', {
    method: 'POST',
    cookie: userA.cookie,
    body: { amount_cents: 1000, category: 'Books', expense_date: '2026-03-15', note: 'March' },
  });
  const e2 = await apiJson('/api/expenses', {
    method: 'POST',
    cookie: userA.cookie,
    body: { amount_cents: 2000, category: 'Food', expense_date: '2026-04-10', note: 'First Apr 10' },
  });
  const e3 = await apiJson('/api/expenses', {
    method: 'POST',
    cookie: userA.cookie,
    body: { amount_cents: 3000, category: 'Transit', expense_date: '2026-04-10', note: 'Second Apr 10' },
  });
  await apiJson('/api/expenses', {
    method: 'POST',
    cookie: userB.cookie,
    body: { amount_cents: 9999, category: 'Rent', expense_date: '2026-04-12', note: 'User B' },
  });

  // Invalid month query returns 400
  const badMonth = await apiJson('/api/expenses?month=2026-13', { cookie: userA.cookie });
  assert.equal(badMonth.status, 400);

  // Unfiltered returns all User A expenses ordered by expense_date DESC, id DESC
  const allA = await apiJson('/api/expenses', { cookie: userA.cookie });
  assert.equal(allA.status, 200);
  assert.deepEqual(
    allA.data.expenses.map((x) => x.id),
    [e3.data.expense.id, e2.data.expense.id, e1.data.expense.id]
  );

  // Filtered by month=2026-04
  const aprA = await apiJson('/api/expenses?month=2026-04', { cookie: userA.cookie });
  assert.equal(aprA.status, 200);
  assert.deepEqual(
    aprA.data.expenses.map((x) => x.id),
    [e3.data.expense.id, e2.data.expense.id]
  );

  // Invalid delete id returns 400
  const badDel = await apiJson('/api/expenses/not-a-number', {
    method: 'DELETE',
    cookie: userA.cookie,
  });
  assert.equal(badDel.status, 400);

  // User B cannot delete User A's expense -> 404
  const crossDel = await apiJson(`/api/expenses/${e2.data.expense.id}`, {
    method: 'DELETE',
    cookie: userB.cookie,
  });
  assert.equal(crossDel.status, 404);

  // User A can delete own expense -> 200 { deleted: true }
  const ownDel = await apiJson(`/api/expenses/${e2.data.expense.id}`, {
    method: 'DELETE',
    cookie: userA.cookie,
  });
  assert.equal(ownDel.status, 200);
  assert.deepEqual(ownDel.data, { deleted: true });

  // Deleting again returns 404
  const dupDel = await apiJson(`/api/expenses/${e2.data.expense.id}`, {
    method: 'DELETE',
    cookie: userA.cookie,
  });
  assert.equal(dupDel.status, 404);
});

test('GET and PUT /api/expenses/budget handle unset, upsert, zero limit, and warning thresholds', async () => {
  const { cookie } = await registerUser('BudgetUser', 'budget@example.com');
  const currentUtcMonth = new Date().toISOString().slice(0, 7);

  // Default month & unset budget
  const unsetDefault = await apiJson('/api/expenses/budget', { cookie });
  assert.equal(unsetDefault.status, 200);
  assert.deepEqual(unsetDefault.data, {
    month: currentUtcMonth,
    limit_cents: null,
    spent_cents: 0,
    percentUsed: 0,
    warningState: 'none',
  });

  // Invalid GET month -> 400
  const badGet = await apiJson('/api/expenses/budget?month=2026-00', { cookie });
  assert.equal(badGet.status, 400);

  // Invalid PUT payloads -> 400
  const badPuts = [
    { month: '2026-99', limit_cents: 10000 },
    { month: '2026-05', limit_cents: -1 },
    { month: '2026-05', limit_cents: 100.5 },
    { limit_cents: 10000 },
  ];
  for (const payload of badPuts) {
    const res = await apiJson('/api/expenses/budget', { method: 'PUT', cookie, body: payload });
    assert.equal(res.status, 400);
  }

  // Add 7900 cents in 2026-05
  await apiJson('/api/expenses', {
    method: 'POST',
    cookie,
    body: { amount_cents: 7900, category: 'Food', expense_date: '2026-05-02' },
  });

  // Set limit to 10000 -> 79% -> 'none'
  const put79 = await apiJson('/api/expenses/budget', {
    method: 'PUT',
    cookie,
    body: { month: '2026-05', limit_cents: 10000 },
  });
  assert.equal(put79.status, 200);
  assert.deepEqual(put79.data, {
    month: '2026-05',
    limit_cents: 10000,
    spent_cents: 7900,
    percentUsed: 79,
    warningState: 'none',
  });

  // Add 100 cents -> 8000 / 10000 = 80% -> 'near_limit'
  await apiJson('/api/expenses', {
    method: 'POST',
    cookie,
    body: { amount_cents: 100, category: 'Food', expense_date: '2026-05-03' },
  });
  const get80 = await apiJson('/api/expenses/budget?month=2026-05', { cookie });
  assert.equal(get80.status, 200);
  assert.equal(get80.data.percentUsed, 80);
  assert.equal(get80.data.warningState, 'near_limit');

  // Add 2500 cents -> 10500 / 10000 = 105% -> 'over_limit'
  await apiJson('/api/expenses', {
    method: 'POST',
    cookie,
    body: { amount_cents: 2500, category: 'Transit', expense_date: '2026-05-04' },
  });
  const get105 = await apiJson('/api/expenses/budget?month=2026-05', { cookie });
  assert.equal(get105.status, 200);
  assert.equal(get105.data.percentUsed, 105);
  assert.equal(get105.data.warningState, 'over_limit');

  // Upsert budget to 20000 -> 10500 / 20000 = 53% -> 'none'
  const upsertRes = await apiJson('/api/expenses/budget', {
    method: 'PUT',
    cookie,
    body: { month: '2026-05', limit_cents: 20000 },
  });
  assert.equal(upsertRes.status, 200);
  assert.equal(upsertRes.data.limit_cents, 20000);
  assert.equal(upsertRes.data.percentUsed, 53);
  assert.equal(upsertRes.data.warningState, 'none');

  // Zero limit with 0 spent -> percentUsed 0, warningState 'none'
  const zeroEmpty = await apiJson('/api/expenses/budget', {
    method: 'PUT',
    cookie,
    body: { month: '2026-06', limit_cents: 0 },
  });
  assert.equal(zeroEmpty.status, 200);
  assert.deepEqual(zeroEmpty.data, {
    month: '2026-06',
    limit_cents: 0,
    spent_cents: 0,
    percentUsed: 0,
    warningState: 'none',
  });

  // Zero limit with >0 spent -> percentUsed 100, warningState 'over_limit'
  const zeroOver = await apiJson('/api/expenses/budget', {
    method: 'PUT',
    cookie,
    body: { month: '2026-05', limit_cents: 0 },
  });
  assert.equal(zeroOver.status, 200);
  assert.deepEqual(zeroOver.data, {
    month: '2026-05',
    limit_cents: 0,
    spent_cents: 10500,
    percentUsed: 100,
    warningState: 'over_limit',
  });
});

test('GET /api/expenses/summary returns Chart.js aggregations for category and daily series', async () => {
  const user1 = await registerUser('Sum1', 'sum1@example.com');
  const user2 = await registerUser('Sum2', 'sum2@example.com');
  const currentUtcMonth = new Date().toISOString().slice(0, 7);

  // Default month empty summary
  const emptySummary = await apiJson('/api/expenses/summary', { cookie: user1.cookie });
  assert.equal(emptySummary.status, 200);
  assert.deepEqual(emptySummary.data, {
    month: currentUtcMonth,
    total_cents: 0,
    byCategory: [],
    dailySeries: [],
  });

  // Invalid month -> 400
  const badSummary = await apiJson('/api/expenses/summary?month=bad', { cookie: user1.cookie });
  assert.equal(badSummary.status, 400);

  // Seed expenses for user1 in 2026-07 (plus one in 2026-08 and one for user2)
  const seeds = [
    { amount_cents: 1500, category: 'Food', expense_date: '2026-07-10' },
    { amount_cents: 500, category: 'Coffee', expense_date: '2026-07-10' },
    { amount_cents: 2500, category: 'Food', expense_date: '2026-07-02' },
    { amount_cents: 1200, category: 'Books', expense_date: '2026-07-20' },
    { amount_cents: 9000, category: 'Rent', expense_date: '2026-08-01' },
  ];
  for (const body of seeds) {
    await apiJson('/api/expenses', { method: 'POST', cookie: user1.cookie, body });
  }
  await apiJson('/api/expenses', {
    method: 'POST',
    cookie: user2.cookie,
    body: { amount_cents: 7777, category: 'Food', expense_date: '2026-07-10' },
  });

  const summary = await apiJson('/api/expenses/summary?month=2026-07', { cookie: user1.cookie });
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.data, {
    month: '2026-07',
    total_cents: 5700,
    byCategory: [
      { category: 'Food', total_cents: 4000 },
      { category: 'Books', total_cents: 1200 },
      { category: 'Coffee', total_cents: 500 },
    ],
    dailySeries: [
      { date: '2026-07-02', total_cents: 2500 },
      { date: '2026-07-10', total_cents: 2000 },
      { date: '2026-07-20', total_cents: 1200 },
    ],
  });
});
