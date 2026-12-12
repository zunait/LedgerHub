const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { getMonthInTimeZone } = require('../services/time');
const { computeFinancialAnalytics } = require('../services/analytics');
const { generateFinancialAdvice, answerFinancialQuestion } = require('../services/aiInsights');

const router = express.Router();
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

const CURRENCY_SYMBOLS = {
  USD: '$',
  BDT: '৳',
  EUR: '€',
  GBP: '£',
  INR: '₹',
  PKR: 'Rs',
  CAD: 'CA$',
  AUD: 'A$',
  SGD: 'S$',
  MYR: 'RM',
  AED: 'AED ',
  SAR: 'SAR ',
};

const aiAskLimiter = createRateLimiter({
  bucket: 'ai-insights-ask',
  max: () => {
    const envVal = Number(process.env.RATE_LIMIT_AI_MAX);
    return Number.isInteger(envVal) && envVal > 0 ? envVal : 20;
  },
  keyFn: (req) => `user:${req.user?.id || req.ip}`,
});

router.use(requireAuth);

function resolveMonth(rawMonth, timezone = 'UTC') {
  if (rawMonth === undefined || rawMonth === '') {
    return getMonthInTimeZone(timezone);
  }
  return typeof rawMonth === 'string' && MONTH_REGEX.test(rawMonth) ? rawMonth : null;
}

router.get('/', async (req, res) => {
  const month = resolveMonth(req.query.month, req.user.timezone);
  if (!month) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const db = getDb();
  const userRow = db.prepare('SELECT currency, timezone FROM users WHERE id = ?').get(req.user.id);
  const currencyCode = userRow?.currency || 'USD';
  const currencySymbol = CURRENCY_SYMBOLS[currencyCode] || '$';

  const analytics = computeFinancialAnalytics(db, req.user.id, month, {
    reportingCurrency: currencyCode,
    timezone: userRow?.timezone || req.user.timezone,
  });
  const advice = await generateFinancialAdvice(analytics, currencyCode, currencySymbol);

  return res.json({
    month,
    currency: currencyCode,
    analytics,
    advice,
  });
});

router.post('/ask', aiAskLimiter, async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const month = resolveMonth(body.month, req.user.timezone);
  if (!month) {
    return res.status(400).json({ error: 'Invalid month format. Expected YYYY-MM' });
  }

  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (!question) {
    return res.status(400).json({ error: 'Question is required' });
  }
  if (question.length > 300) {
    return res.status(400).json({ error: 'Question must be 300 characters or fewer' });
  }

  const db = getDb();
  const userRow = db.prepare('SELECT currency, timezone FROM users WHERE id = ?').get(req.user.id);
  const currencyCode = userRow?.currency || 'USD';
  const currencySymbol = CURRENCY_SYMBOLS[currencyCode] || '$';

  const analytics = computeFinancialAnalytics(db, req.user.id, month, {
    reportingCurrency: currencyCode,
    timezone: userRow?.timezone || req.user.timezone,
  });
  const reply = await answerFinancialQuestion(analytics, question, currencyCode, currencySymbol);

  return res.json({ month, ...reply });
});

module.exports = router;
