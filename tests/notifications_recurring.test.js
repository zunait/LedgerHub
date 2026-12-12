const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-notif-test-'));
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

test('recurring bills CRUD and one-click logging interact cleanly with notifications center', async () => {
  const user = await registerUser('RecUser', 'recuser@example.com');

  const createRec = await fetch(`${baseUrl}/api/recurring`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({
      title: 'Hostel Wi-Fi',
      amount_cents: 50000,
      category: 'Rent & Utilities',
      day_of_month: 5,
    }),
  });
  assert.equal(createRec.status, 201);
  const { item } = await createRec.json();

  // Overdue loan + unlogged recurring appear in notifications
  await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({
      direction: 'borrowed',
      counterparty_name: 'Tariq',
      amount_cents: 25000,
      due_date: '2020-01-01',
    }),
  });

  const n1Res = await fetch(`${baseUrl}/api/notifications?month=2026-12`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(n1Res.status, 200);
  const n1 = await n1Res.json();
  assert.equal(n1.count, 2);
  assert.ok(n1.notifications.some((x) => x.type === 'recurring'));
  assert.ok(n1.notifications.some((x) => x.type === 'loan'));

  // Log recurring bill -> recurring alert disappears, expense created
  const logRes = await fetch(`${baseUrl}/api/recurring/${item.id}/log`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ month: '2026-12' }),
  });
  assert.equal(logRes.status, 201);

  const n2Res = await fetch(`${baseUrl}/api/notifications?month=2026-12`, {
    headers: { Cookie: user.cookie },
  });
  const n2 = await n2Res.json();
  assert.equal(n2.count, 1);
  assert.equal(n2.notifications[0].type, 'loan');

  // Dismiss remaining alert -> count becomes 0
  await fetch(`${baseUrl}/api/notifications/dismiss`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ alert_key: n2.notifications[0].key }),
  });

  const n3 = await (await fetch(`${baseUrl}/api/notifications?month=2026-12`, {
    headers: { Cookie: user.cookie },
  })).json();
  assert.equal(n3.count, 0);
});
