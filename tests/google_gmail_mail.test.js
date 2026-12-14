const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-gmail-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');
process.env.GMAIL_TOKEN_SECRET = 'unit-test-oauth-secret-key-32chars!';
process.env.RATE_LIMIT_AUTH_MAX = '40';

const app = require('../server');
const { getDb, closeDb } = require('../db/database');
const { buildEmailContent, getTestOutbox, clearTestOutbox } = require('../services/mailer');
const {
  signState,
  verifyState,
  encryptToken,
  decryptToken,
} = require('../services/googleOAuth');
const {
  syncUserGmail,
  parseGmailMessage,
  analyzeEmailWithGemini,
  resetModelCooldowns,
} = require('../services/gmailSync');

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

test('email builder, OAuth HMAC state, and AES-GCM token encryption roundtrip safely', () => {
  const email = buildEmailContent({
    type: 'password-reset',
    token: 'tok-abc123',
    baseUrl: 'https://ledgerhub.example.com/',
  });
  assert.match(email.subject, /Reset your LedgerHub password/);
  assert.match(email.html, /https:\/\/ledgerhub\.example\.com\/\?reset_token=tok-abc123/);

  const state = signState({ purpose: 'gmail_connect', userId: 7 });
  const parsed = verifyState(state);
  assert.equal(parsed.purpose, 'gmail_connect');
  assert.equal(parsed.userId, 7);
  assert.equal(verifyState(`${state}tampered`), null);

  const cipher = encryptToken('1//refresh-token-xyz');
  assert.ok(cipher && !cipher.includes('refresh-token-xyz'));
  assert.equal(decryptToken(cipher), '1//refresh-token-xyz');
});

test('Gmail sync imports receipts + subscriptions via Gemini without duplicates and supports Undo', async () => {
  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Gmail Tester',
      email: 'gmailtester@example.com',
      password: 'password123',
      currency: 'BDT',
      timezone: 'Asia/Dhaka',
    }),
  });
  assert.equal(reg.status, 201);
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const { user, csrfToken } = await reg.json();

  const providersRes = await fetch(`${baseUrl}/api/auth/providers`);
  assert.equal(providersRes.status, 200);
  const providers = await providersRes.json();
  assert.equal(typeof providers.google, 'boolean');
  assert.equal(typeof providers.emailDelivery, 'boolean');

  const db = getDb();
  db.prepare(
    `INSERT INTO gmail_connections
       (user_id, gmail_email, encrypted_refresh_token, scope)
     VALUES (?, ?, ?, ?)`
  ).run(user.id, 'gmailtester@gmail.com', encryptToken('fake-refresh'), 'gmail.readonly');

  const sampleEmails = [
    parseGmailMessage({
      id: 'msg-1',
      internalDate: String(Date.parse('2026-12-10T10:00:00Z')),
      payload: {
        headers: [
          { name: 'Subject', value: 'Your OpenAI ChatGPT Plus receipt' },
          { name: 'From', value: 'billing@openai.com' },
        ],
        body: { data: Buffer.from('Paid $20.00 monthly subscription for ChatGPT Plus').toString('base64url') },
      },
    }),
    parseGmailMessage({
      id: 'msg-2',
      internalDate: String(Date.parse('2026-12-11T12:00:00Z')),
      payload: {
        headers: [
          { name: 'Subject', value: 'Your OTP code is 492811' },
          { name: 'From', value: 'no-reply@bank.example.com' },
        ],
        body: { data: Buffer.from('Use OTP 492811 to log in. Do not share.').toString('base64url') },
      },
    }),
    parseGmailMessage({
      id: 'msg-old-month',
      internalDate: String(Date.parse('2026-11-28T10:00:00Z')),
      payload: {
        headers: [
          { name: 'Subject', value: 'Old November receipt' },
          { name: 'From', value: 'billing@old.com' },
        ],
        body: { data: Buffer.from('Paid $10 in November').toString('base64url') },
      },
    }),
  ];

  const mockClassifier = async (email) => {
    if (email.id === 'msg-1') {
      return {
        isExpense: true,
        isSubscription: true,
        amountCents: 2000,
        currency: 'USD',
        merchant: 'OpenAI ChatGPT Plus',
        category: 'Entertainment',
        expenseDate: '2026-12-10',
        summary: 'Monthly AI subscription',
      };
    }
    return {
      isExpense: false,
      isSubscription: false,
      amountCents: null,
      currency: 'BDT',
      merchant: '',
      category: 'Other',
      expenseDate: '2026-12-11',
      summary: 'OTP verification message',
    };
  };

  const firstRun = await syncUserGmail(db, user, {
    emails: sampleEmails,
    targetMonth: '2026-12',
    classifyEmail: mockClassifier,
  });
  assert.equal(firstRun.month, '2026-12');
  assert.equal(firstRun.scannedCount, 2);
  assert.equal(firstRun.skippedOutOfMonth, 1);
  assert.equal(firstRun.importedCount, 1);
  assert.equal(firstRun.subscriptionCount, 1);
  assert.equal(firstRun.ignoredCount, 1);

  // Second run skips both existing message IDs (idempotent) + ignores old month
  const secondRun = await syncUserGmail(db, user, {
    emails: sampleEmails,
    targetMonth: '2026-12',
    classifyEmail: mockClassifier,
  });
  assert.equal(secondRun.scannedCount, 0);
  assert.equal(secondRun.skippedExisting, 2);
  assert.equal(secondRun.skippedOutOfMonth, 1);

  // Status API returns recent synced entries & undo voids expense
  const statusRes = await fetch(`${baseUrl}/api/gmail/status`, {
    headers: { Cookie: cookie },
  });
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  assert.equal(status.connected, true);
  assert.equal(status.geminiModel, 'gemini-3.5-flash-lite');
  const importedEntry = status.recentEmails.find((e) => e.gmail_message_id === 'msg-1');
  assert.ok(importedEntry?.expense_id);

  const undoRes = await fetch(`${baseUrl}/api/gmail/synced/${importedEntry.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken },
  });
  assert.equal(undoRes.status, 200);

  const expAfterUndo = db
    .prepare('SELECT voided_at FROM personal_expenses WHERE id = ?')
    .get(importedEntry.expense_id);
  assert.ok(expAfterUndo.voided_at);
});

test('Gemini Decision 1 prefilter + 3.5 Flash-Lite -> 3.1 Flash-Lite automatic quota fallback', async () => {
  resetModelCooldowns();
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  const calls = [];

  const mockFetch = async (url) => {
    calls.push(url);
    if (url.endsWith('/decisions')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          answers: {
            is_expense_or_subscription: { noul: 0.92, confidence: 0.92, type: 'noul' },
          },
        }),
      };
    }
    if (url.includes('gemini-3.5-flash-lite')) {
      return {
        ok: false,
        status: 429,
        headers: new Headers(),
        json: async () => ({ error: { message: 'Quota exceeded (RESOURCE_EXHAUSTED)' } }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    is_transaction: true,
                    transaction_type: 'expense',
                    is_subscription: false,
                    amount: 450,
                    currency: 'BDT',
                    merchant: 'Pathao Food',
                    category: 'Food & Dining',
                    expense_date: '2026-12-13',
                    summary: 'Dinner order via Pathao',
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const receipt = {
    id: 'm1',
    sender: 'receipts@pathao.com',
    subject: 'Pathao Food Receipt',
    receivedAt: '2026-12-13T10:00:00Z',
    body: 'Paid Tk 450 for dinner',
  };

  const result = await analyzeEmailWithGemini(receipt, { currency: 'BDT', timezone: 'Asia/Dhaka' }, { fetchFn: mockFetch });
  assert.equal(result.isExpense, true);
  assert.equal(result.amountCents, 45000);
  assert.equal(result.modelUsed, 'gemini-3.1-flash-lite');
  assert.ok(calls.some((u) => u.endsWith('/decisions')), 'Decision 1 prefilter called first');
  assert.ok(calls.some((u) => u.includes('gemini-3.5-flash-lite')), '3.5 Flash-Lite tried before fallback');
  assert.ok(calls.some((u) => u.includes('gemini-3.1-flash-lite')), 'Switched cleanly to 3.1 on 429');

  // Non-expense filtered out cleanly by Decision 1 without calling generateContent
  const beforePromoCalls = calls.length;
  const promoFetch = async (url) => {
    calls.push(url);
    if (url.endsWith('/decisions')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          answers: {
            is_expense_or_subscription: { noul: 0.08, confidence: 0.92, type: 'noul' },
          },
        }),
      };
    }
    throw new Error('Should not call generateContent when Decision 1 filters out promo');
  };
  const promoRes = await analyzeEmailWithGemini(
    { id: 'm2', sender: 'promo@shop.com', subject: '50% Off Flash Sale', receivedAt: '2026-12-13T11:00:00Z', body: 'Save today!' },
    { currency: 'BDT', timezone: 'Asia/Dhaka' },
    { fetchFn: promoFetch }
  );
  assert.equal(promoRes.isExpense, false);
  assert.equal(promoRes.modelUsed, 'gemini-decision-1');
  assert.equal(calls.length, beforePromoCalls + 1);
  delete process.env.GEMINI_API_KEY;
  resetModelCooldowns();
});

test('Signup requires valid 6-digit email OTP and creates pre-verified user', async () => {
  clearTestOutbox();
  const email = 'otpuser@example.com';

  // Invalid format code rejected
  const badCodeRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'OTP User',
      email,
      password: 'password123',
      verification_code: '000000',
    }),
  });
  assert.equal(badCodeRes.status, 400);

  // Send 6-digit verification code
  const sendRes = await fetch(`${baseUrl}/api/auth/register/send-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'OTP User', email, password: 'password123' }),
  });
  assert.equal(sendRes.status, 200);

  const otpMsg = getTestOutbox().find((m) => m.type === 'signup-otp' && m.toEmail === email);
  assert.ok(otpMsg && /^\d{6}$/.test(otpMsg.token), '6-digit signup OTP should be sent');

  // Wrong code rejected
  const wrongOtpRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'OTP User',
      email,
      password: 'password123',
      verification_code: otpMsg.token === '123456' ? '654321' : '123456',
    }),
  });
  assert.equal(wrongOtpRes.status, 400);

  // Valid code creates verified user immediately
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'OTP User',
      email,
      password: 'password123',
      verification_code: otpMsg.token,
      currency: 'BDT',
      timezone: 'Asia/Dhaka',
    }),
  });
  assert.equal(regRes.status, 201);
  const regBody = await regRes.json();
  assert.equal(regBody.user.email_verified, true);
  assert.ok(regBody.user.email_verified_at);
});
