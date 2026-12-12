const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-auth-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');

const app = require('../server');
const { closeDb, getDb } = require('../db/database');
const { hashPassword, verifyPassword } = require('../services/password');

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

function extractSessionCookie(res) {
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected Set-Cookie header');
  return setCookie.split(';')[0];
}

test('password hashing verifies valid password and rejects wrong one', () => {
  const hash = hashPassword('secret123');
  assert.equal(verifyPassword('secret123', hash), true);
  assert.equal(verifyPassword('wrongpass', hash), false);
});

test('auth register, me, login, logout, and expired session lifecycle', async () => {
  // 1. Unauthenticated /me returns 401
  const unauthRes = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(unauthRes.status, 401);

  // 2. Short password rejected with 400
  const shortPwRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Zunait',
      email: 'zunait@example.com',
      password: '123',
    }),
  });
  assert.equal(shortPwRes.status, 400);

  // 3. Valid registration returns 201 and sets HttpOnly cookie
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Zunait Ratul',
      email: 'Zunait@Example.com',
      password: 'password123',
    }),
  });
  assert.equal(regRes.status, 201);
  const regBody = await regRes.json();
  assert.equal(regBody.user.email, 'zunait@example.com');
  assert.equal(regBody.user.name, 'Zunait Ratul');
  const setCookieHeader = regRes.headers.get('set-cookie');
  assert.match(setCookieHeader, /HttpOnly/i);
  const regCookie = extractSessionCookie(regRes);

  // 4. Duplicate registration returns 409
  const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Zunait Ratul',
      email: 'zunait@example.com',
      password: 'password123',
    }),
  });
  assert.equal(dupRes.status, 409);

  // 5. /me with cookie returns authenticated user
  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: regCookie },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.user.email, 'zunait@example.com');
  assert.equal(meBody.user.currency, 'USD');

  // 5b. Currency preference update persists and rejects invalid codes
  const badCurRes = await fetch(`${baseUrl}/api/auth/currency`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: regCookie, 'X-CSRF-Token': regBody.csrfToken },
    body: JSON.stringify({ currency: 'INVALID' }),
  });
  assert.equal(badCurRes.status, 400);

  const bdtRes = await fetch(`${baseUrl}/api/auth/currency`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: regCookie, 'X-CSRF-Token': regBody.csrfToken },
    body: JSON.stringify({ currency: 'bdt' }),
  });
  assert.equal(bdtRes.status, 200);
  const bdtBody = await bdtRes.json();
  assert.equal(bdtBody.user.currency, 'BDT');

  const meAfterCur = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: regCookie },
  });
  assert.equal((await meAfterCur.json()).user.currency, 'BDT');

  // 6. Logout invalidates the session
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: regCookie, 'X-CSRF-Token': regBody.csrfToken },
  });
  assert.equal(logoutRes.status, 200);

  const afterLogoutMe = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: regCookie },
  });
  assert.equal(afterLogoutMe.status, 401);

  // 7. Wrong password login returns 401
  const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'zunait@example.com',
      password: 'wrongpassword',
    }),
  });
  assert.equal(badLogin.status, 401);

  // 8. Valid login returns 200 and fresh session cookie
  const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'zunait@example.com',
      password: 'password123',
    }),
  });
  assert.equal(goodLogin.status, 200);
  const loginCookie = extractSessionCookie(goodLogin);

  // 9. Expired session is rejected and purged
  const sid = loginCookie.split('=')[1];
  getDb()
    .prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', sid);

  const expiredMe = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: loginCookie },
  });
  assert.equal(expiredMe.status, 401);
});
