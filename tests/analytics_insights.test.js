const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-insights-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');
delete process.env.HF_API_TOKEN;
delete process.env.GEMINI_API_KEY;

const app = require('../server');
const { closeDb } = require('../db/database');
const { computeLinearRegressionForecast } = require('../services/analytics');
const { generateFinancialAdvice, answerFinancialQuestion } = require('../services/aiInsights');

let server;
let baseUrl;

test.before(async () => {
  delete process.env.HF_API_TOKEN;
  delete process.env.GEMINI_API_KEY;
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
    body: JSON.stringify({ amount_cents: 200000, category: 'Food & Drink', expense_date: '2026-11-15', note: 'Nov' }),
  });
  await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 400000, category: 'Food & Drink', expense_date: '2026-11-20', note: 'Nov2' }),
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
  assert.equal(body.analytics.expenseScore, body.analytics.healthScore);
  assert.ok(body.analytics.regression && body.analytics.regression.predictedEndCents >= 600000);
  assert.equal(typeof body.analytics.regression.r2, 'number');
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

test('OLS linear regression and Gemini 3.5 -> 3.1 Flash-Lite insights fallback work cleanly', async () => {
  const series = [
    { day: 1, cumulative_cents: 10000 },
    { day: 2, cumulative_cents: 25000 },
    { day: 3, cumulative_cents: 40000 },
    { day: 4, cumulative_cents: 60000 },
  ];
  const reg = computeLinearRegressionForecast(series, 30, 60000, 15000);
  assert.ok(reg.slopeCentsPerDay >= 15000);
  assert.ok(reg.predictedEndCents > 60000);
  assert.ok(reg.r2 >= 0.9 && reg.r2 <= 1);
  assert.equal(typeof series[0].regression_cents, 'number');

  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'fake-test-gemini-key';
  try {
    const calledModels = [];
    const mockFetch = async (url) => {
      calledModels.push(url);
      if (url.includes('gemini-3.5-flash-lite')) {
        return {
          ok: false,
          status: 429,
          headers: new Map(),
          json: async () => ({ error: { message: 'Quota exceeded' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      summary: 'Expense Score 82/100 with steady regression pace.',
                      tips: ['Keep daily food spend below ৳450.', 'Stay on target for your goal.'],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const sampleAnalytics = {
      month: '2026-12',
      prevMonth: '2026-11',
      limitCents: 1000000,
      totalSpentCents: 60000,
      prevSpentCents: 50000,
      momChangePct: 20,
      avgDailyCents: 15000,
      projectedSpendCents: reg.predictedEndCents,
      projectedDeltaCents: reg.predictedEndCents - 1000000,
      savedThisMonthCents: 10000,
      savingsRatePct: 1,
      remainingDays: 26,
      expenseScore: 82,
      expenseGrade: 'Good',
      healthScore: 82,
      healthGrade: 'Good',
      overdueLoans: 0,
      regression: reg,
      categoryInsights: [{ category: 'Food & Drink', total_cents: 40000, sharePct: 67 }],
      goalEtas: [],
    };

    const advice = await generateFinancialAdvice(sampleAnalytics, 'BDT', '৳', { fetchFn: mockFetch });
    assert.equal(advice.source, 'gemini');
    assert.equal(advice.model, 'gemini-3.1-flash-lite');
    assert.equal(advice.tips.length, 2);
    assert.ok(calledModels.some((u) => u.includes('gemini-3.5-flash-lite')));
    assert.ok(calledModels.some((u) => u.includes('gemini-3.1-flash-lite')));

    const qa = await answerFinancialQuestion(sampleAnalytics, 'How much will I spend?', 'BDT', '৳', {
      fetchFn: async () => ({
        ok: true,
        status: 200,
        headers: new Map(),
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"response":"Regression projects around ৳5,000 by month end."}\n```',
                  },
                ],
              },
            },
          ],
        }),
      }),
    });
    assert.equal(qa.source, 'gemini');
    assert.equal(qa.answer, 'Regression projects around ৳5,000 by month end.');
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});
