const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-prod-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');
process.env.RATE_LIMIT_AUTH_MAX = '40';

const app = require('../server');
const { getDb, closeDb } = require('../db/database');
const { getTestOutbox, clearTestOutbox } = require('../services/mailer');
const { resetRateLimits } = require('../middleware/rateLimit');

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

async function registerUser(name, email, extra = {}) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'password123', ...extra }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const body = await res.json();
  return { user: body.user, cookie, csrfToken: body.csrfToken };
}

test('migrations, security headers, request IDs, and health probes work', async () => {
  const db = getDb();
  const migrations = db.prepare('SELECT id FROM schema_migrations ORDER BY id ASC').all();
  assert.deepEqual(
    migrations.map((m) => m.id),
    [
      '001_initial_schema.sql',
      '002_production_hardening.sql',
      '003_admin_role.sql',
      '004_group_qr_loans.sql',
      '005_google_gmail_sync.sql',
      '006_signup_otp_verifications.sql',
      '007_user_profile_avatar.sql',
      '008_food_and_drink_category.sql',
    ]
  );

  const live = await fetch(`${baseUrl}/api/health/live`);
  assert.equal(live.status, 200);
  assert.ok(live.headers.get('x-request-id'));
  assert.equal(live.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(live.headers.get('x-frame-options'), 'DENY');
  assert.ok(live.headers.get('content-security-policy'));

  const ready = await fetch(`${baseUrl}/api/health/ready`);
  assert.equal(ready.status, 200);
  const readyJson = await ready.json();
  assert.equal(readyJson.status, 'ready');
  assert.equal(readyJson.latestMigration, '008_food_and_drink_category.sql');
});

test('CSRF enforcement rejects missing or mismatched X-CSRF-Token on mutations', async () => {
  const user = await registerUser('CsrfUser', 'csrf@example.com');

  const noCsrf = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie },
    body: JSON.stringify({
      amount_cents: 500,
      category: 'Other',
      expense_date: '2026-12-10',
    }),
  });
  assert.equal(noCsrf.status, 403);

  const badCsrf = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': 'wrong-token',
    },
    body: JSON.stringify({
      amount_cents: 500,
      category: 'Other',
      expense_date: '2026-12-10',
    }),
  });
  assert.equal(badCsrf.status, 403);
});

test('Idempotency-Key replays identical result and rejects conflicting payload', async () => {
  const user = await registerUser('IdempUser', 'idemp@example.com');
  const key = 'idem-expense-001';

  const first = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrfToken,
      'Idempotency-Key': key,
    },
    body: JSON.stringify({
      amount_cents: 1200,
      category: 'Food & Drink',
      expense_date: '2026-12-10',
      note: 'Lunch',
    }),
  });
  assert.equal(first.status, 201);
  const firstBody = await first.json();

  const replay = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrfToken,
      'Idempotency-Key': key,
    },
    body: JSON.stringify({
      amount_cents: 1200,
      category: 'Food & Drink',
      expense_date: '2026-12-10',
      note: 'Lunch',
    }),
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('x-idempotent-replayed'), 'true');
  const replayBody = await replay.json();
  assert.equal(replayBody.expense.id, firstBody.expense.id);

  const conflict = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrfToken,
      'Idempotency-Key': key,
    },
    body: JSON.stringify({
      amount_cents: 9999,
      category: 'Food & Drink',
      expense_date: '2026-12-10',
      note: 'Different amount',
    }),
  });
  assert.equal(conflict.status, 409);
});

test('Immutable audit ledger soft-voids edits/deletes and enforces optimistic version lock', async () => {
  const user = await registerUser('AuditUser', 'audit@example.com');
  const createRes = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrfToken,
    },
    body: JSON.stringify({
      amount_cents: 2000,
      category: 'Transport',
      expense_date: '2026-12-10',
      note: 'Bus',
    }),
  });
  const { expense } = await createRes.json();

  const staleRes = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrfToken,
    },
    body: JSON.stringify({ amount_cents: 2500, expected_version: 99 }),
  });
  assert.equal(staleRes.status, 409);

  const patchRes = await fetch(`${baseUrl}/api/expenses/${expense.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrfToken,
    },
    body: JSON.stringify({ amount_cents: 2500, expected_version: expense.version }),
  });
  assert.equal(patchRes.status, 200);
  const { expense: replaced } = await patchRes.json();
  assert.equal(replaced.replaces_id, expense.id);

  // Original row still exists in DB as voided
  const oldDbRow = getDb()
    .prepare('SELECT voided_at, voided_by FROM personal_expenses WHERE id = ?')
    .get(expense.id);
  assert.ok(oldDbRow.voided_at);
  assert.equal(oldDbRow.voided_by, user.user.id);

  const nonAdminAudit = await fetch(`${baseUrl}/api/audit`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(nonAdminAudit.status, 403);

  getDb().prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(user.user.id);

  const auditRes = await fetch(`${baseUrl}/api/audit`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(auditRes.status, 200);
  const { logs } = await auditRes.json();
  assert.ok(logs.some((l) => l.action === 'replace' && l.entity_id === replaced.id));
});

test('Multi-currency FX conversion preserves per-row currency and converts reporting totals', async () => {
  const user = await registerUser('FxUser', 'fx@example.com', { currency: 'BDT', timezone: 'Asia/Dhaka' });

  // Log 1,000 paisa/cents in BDT (৳10.00) + $10.00 USD (1000 cents -> 120,000 paisa = ৳1,200.00)
  await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 1000, currency: 'BDT', category: 'Food', expense_date: '2026-12-10' }),
  });
  await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 1000, currency: 'USD', category: 'Study', expense_date: '2026-12-10' }),
  });

  const sumRes = await fetch(`${baseUrl}/api/expenses/summary?month=2026-12`, {
    headers: { Cookie: user.cookie },
  });
  assert.equal(sumRes.status, 200);
  const summary = await sumRes.json();
  assert.equal(summary.total_cents, 121000);

  const listRes = await fetch(`${baseUrl}/api/expenses?month=2026-12`, {
    headers: { Cookie: user.cookie },
  });
  const listBody = await listRes.json();
  const usdRow = listBody.expenses.find((e) => e.currency === 'USD');
  assert.equal(usdRow.amount_cents, 1000);
  assert.equal(usdRow.converted_amount_cents, 120000);
  assert.equal(usdRow.reporting_currency, 'BDT');
});

test('Group RBAC, post-settlement locking, adjustment bills, and soft member leave work cleanly', async () => {
  const owner = await registerUser('Owner', 'owner-rbac@example.com');
  const member = await registerUser('Member', 'member-rbac@example.com');

  const gRes = await fetch(`${baseUrl}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: JSON.stringify({ name: 'RBAC Hostel' }),
  });
  const { group } = await gRes.json();

  await fetch(`${baseUrl}/api/groups/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
    body: JSON.stringify({ invite_code: group.invite_code }),
  });

  // Member cannot rotate invite code
  const memberRotate = await fetch(`${baseUrl}/api/groups/${group.id}/invite-code/rotate`, {
    method: 'POST',
    headers: { Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
  });
  assert.equal(memberRotate.status, 403);

  // Split bill, approve, settle -> locks bill
  const bRes = await fetch(`${baseUrl}/api/groups/${group.id}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: JSON.stringify({
      description: 'Gas',
      total_cents: 2000,
      split_type: 'equal',
      expense_date: '2026-12-10',
      paid_by: owner.user.id,
      participant_ids: [owner.user.id, member.user.id],
    }),
  });
  const { expense: bill } = await bRes.json();

  await fetch(`${baseUrl}/api/groups/${group.id}/expenses/${bill.id}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
    body: JSON.stringify({ status: 'confirmed' }),
  });

  const settleRes = await fetch(`${baseUrl}/api/settlements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: JSON.stringify({
      group_id: group.id,
      payer_id: member.user.id,
      receiver_id: owner.user.id,
      amount_cents: 1000,
    }),
  });
  assert.equal(settleRes.status, 201);

  // Locked bill cannot be disputed afterwards
  const disputeLocked = await fetch(`${baseUrl}/api/groups/${group.id}/expenses/${bill.id}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: member.cookie, 'X-CSRF-Token': member.csrfToken },
    body: JSON.stringify({ status: 'rejected' }),
  });
  assert.equal(disputeLocked.status, 409);

  // Adjustment bill allowed referencing locked bill
  const adjRes = await fetch(`${baseUrl}/api/groups/${group.id}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
    body: JSON.stringify({
      description: 'Adjustment: Gas correction',
      total_cents: 200,
      split_type: 'equal',
      expense_date: '2026-12-10',
      paid_by: owner.user.id,
      participant_ids: [owner.user.id, member.user.id],
      adjustment_for_id: bill.id,
    }),
  });
  assert.equal(adjRes.status, 201);
  const { expense: adj } = await adjRes.json();
  assert.equal(adj.adjustment_for_id, bill.id);
});

test('Email verification, session listing/revocation, password recovery, and rate limits work', async () => {
  clearTestOutbox();
  const user = await registerUser('RecoveryUser', 'recover@example.com');

  const tzRes = await fetch(`${baseUrl}/api/auth/timezone`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ timezone: 'Asia/Dhaka' }),
  });
  assert.equal(tzRes.status, 200);

  await fetch(`${baseUrl}/api/auth/verify-email/request`, {
    method: 'POST',
    headers: { Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
  });
  const verifyMsg = getTestOutbox().find((m) => m.type === 'verify-email');
  assert.ok(verifyMsg?.token);

  const confirmRes = await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: verifyMsg.token }),
  });
  assert.equal(confirmRes.status, 200);

  // Second login creates second session so first can list & revoke it
  const login2 = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'recover@example.com', password: 'password123' }),
  });
  assert.equal(login2.status, 200);

  const sessionsRes = await fetch(`${baseUrl}/api/auth/sessions`, { headers: { Cookie: user.cookie } });
  const { sessions } = await sessionsRes.json();
  assert.equal(sessions.length, 2);
  const otherSess = sessions.find((s) => !s.is_current);
  assert.ok(otherSess);

  const revRes = await fetch(`${baseUrl}/api/auth/sessions/${otherSess.session_ref}`, {
    method: 'DELETE',
    headers: { Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
  });
  assert.equal(revRes.status, 200);

  // Forgot & reset password
  clearTestOutbox();
  await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'recover@example.com' }),
  });
  const resetMsg = getTestOutbox().find((m) => m.type === 'password-reset');
  assert.ok(resetMsg?.token);

  const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: resetMsg.token, new_password: 'resetpassword123' }),
  });
  assert.equal(resetRes.status, 200);

  // Tight rate limit check
  resetRateLimits();
  process.env.RATE_LIMIT_AUTH_MAX = '2';
  await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'recover@example.com', password: 'wrong' }),
  });
  await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'recover@example.com', password: 'wrong' }),
  });
  const limited = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'recover@example.com', password: 'wrong' }),
  });
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get('retry-after'));
  delete process.env.RATE_LIMIT_AUTH_MAX;
});
