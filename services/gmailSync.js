const { withTransaction } = require('../db/database');
const { isValidDate } = require('./validators');
const { getDateInTimeZone, getMonthInTimeZone } = require('./time');
const {
  normalizeCurrency,
  getFxMicrosForCurrency,
  convertCents,
} = require('./currency');
const {
  decryptToken,
  encryptToken,
  refreshGoogleAccessToken,
} = require('./googleOAuth');
const { recordAuditLog } = require('./audit');

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const DEFAULT_DECISION_MODEL = 'gemini-decision-1';
const COOLDOWN_MS = 5 * 60 * 1000;

const modelCooldownUntil = new Map();

function resetModelCooldowns() {
  modelCooldownUntil.clear();
}

const ALLOWED_CATEGORIES = [
  'Food & Drink',
  'Coffee & Snacks',
  'Groceries',
  'Transport',
  'Textbooks & Study',
  'Rent & Utilities',
  'Entertainment',
  'Health',
  'Art & Art Supplies',
  'Other',
];

function getGeminiConfig() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const model = String(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const fallbackModel =
    String(process.env.GEMINI_FALLBACK_MODEL || DEFAULT_GEMINI_FALLBACK_MODEL).trim() ||
    DEFAULT_GEMINI_FALLBACK_MODEL;
  const decisionModel =
    String(process.env.GEMINI_DECISION_MODEL || DEFAULT_DECISION_MODEL).trim() ||
    DEFAULT_DECISION_MODEL;
  return {
    configured: Boolean(apiKey),
    apiKey,
    model,
    fallbackModel,
    decisionModel,
    decisionEnabled: process.env.GEMINI_DECISION_ENABLED !== 'false',
  };
}

function decodeBase64Url(str = '') {
  try {
    const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(normalized, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function stripHtmlTags(html = '') {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEmailBodyFromPayload(payload) {
  if (!payload) return '';
  let plain = '';
  let html = '';

  function walk(part) {
    if (!part) return;
    if (part.body?.data) {
      if (part.mimeType === 'text/plain' && !plain) {
        plain = decodeBase64Url(part.body.data);
      } else if (part.mimeType === 'text/html' && !html) {
        html = stripHtmlTags(decodeBase64Url(part.body.data));
      } else if (!part.mimeType && !plain) {
        plain = decodeBase64Url(part.body.data);
      }
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  }

  walk(payload);
  return (plain || html || '').replace(/\s+/g, ' ').trim().slice(0, 3500);
}

function parseGmailMessage(raw) {
  const headers = Array.isArray(raw?.payload?.headers) ? raw.payload.headers : [];
  const getHeader = (name) =>
    headers.find((h) => String(h.name || '').toLowerCase() === name.toLowerCase())?.value || '';

  const internalMs = Number(raw?.internalDate || 0);
  const receivedAt = Number.isFinite(internalMs) && internalMs > 0
    ? new Date(internalMs).toISOString()
    : new Date().toISOString();

  return {
    id: String(raw?.id || ''),
    subject: String(getHeader('Subject') || '(No subject)').slice(0, 200),
    sender: String(getHeader('From') || 'Unknown sender').slice(0, 180),
    dateHeader: getHeader('Date') || '',
    receivedAt,
    snippet: String(raw?.snippet || '').slice(0, 400),
    body: extractEmailBodyFromPayload(raw?.payload) || String(raw?.snippet || ''),
  };
}

function normalizeCategory(rawCat) {
  if (typeof rawCat !== 'string') return 'Other';
  const clean = rawCat.trim().toLowerCase();
  const exact = ALLOWED_CATEGORIES.find((c) => c.toLowerCase() === clean);
  if (exact) return exact;
  if (clean === 'food & dining') return 'Food & Drink';
  if (/food|meal|dinner|lunch|restaurant|pathao food|foodpanda|drink|beverage|juice|soda|cola|mojo|pepsi|coke/.test(clean)) return 'Food & Drink';
  if (/coffee|cafe|snack|tea/.test(clean)) return 'Coffee & Snacks';
  if (/grocer|mart|supermarket|chaldal|shwapno/.test(clean)) return 'Groceries';
  if (/uber|pathao|bus|train|flight|ride|transport|fuel/.test(clean)) return 'Transport';
  if (/book|course|tuition|study|udemy|coursera|exam/.test(clean)) return 'Textbooks & Study';
  if (/rent|utility|electric|water|gas|wifi|internet|mobile|recharge|bill/.test(clean)) return 'Rent & Utilities';
  if (/netflix|spotify|youtube|movie|game|entertainment|subscription|saas|cloud|openai/.test(clean)) return 'Entertainment';
  if (/health|pharmacy|medicine|doctor|clinic/.test(clean)) return 'Health';
  if (/art|paint|sketch/.test(clean)) return 'Art & Art Supplies';
  return 'Other';
}

function normalizeParsedCurrency(rawCurrency, fallbackCurrency = 'BDT') {
  if (typeof rawCurrency !== 'string') return normalizeCurrency(fallbackCurrency) || 'BDT';
  const upper = rawCurrency.trim().toUpperCase();
  if (upper === 'TK' || upper === 'TAKA' || upper === '৳') return 'BDT';
  if (upper === '$' || upper === 'US$') return 'USD';
  return normalizeCurrency(upper) || normalizeCurrency(fallbackCurrency) || 'BDT';
}

function parseGeminiJsonText(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

function shouldSwitchModelOnResponse(res, payload) {
  if (res.status === 429 || res.status === 503) return true;
  const msg = String(payload?.error?.message || '').toLowerCase();
  return /quota|resource_exhausted|rate limit|too many requests/.test(msg);
}

function isQuotaNearLimit(res) {
  const rawRemaining =
    res.headers?.get?.('x-ratelimit-remaining') ??
    res.headers?.get?.('x-ratelimit-remaining-requests');
  if (rawRemaining === null || rawRemaining === undefined || rawRemaining === '') return false;
  const num = Number(rawRemaining);
  return Number.isFinite(num) && num <= 2;
}

/**
 * Stage 1 fast zero-output-token filter using gemini-decision-1 when supported by the API key.
 * Falls through gracefully on any unsupported/error status so extraction still runs.
 */
async function prefilterWithDecisionOne(email, cfg, fetchImpl) {
  if (!cfg.decisionEnabled) return null;
  try {
    const res = await fetchImpl(GEMINI_DECISIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body: JSON.stringify({
        model: cfg.decisionModel,
        input: `From: ${email.sender}\nSubject: ${email.subject}\nBody: ${email.body.slice(0, 1800)}`,
        questions: {
          is_expense_or_subscription: {
            type: 'noul',
            instructions:
              'Is this email a financial charge, paid receipt, debit alert, or active paid subscription billing notice (NOT an OTP, login code, shipping-only update, or promo)?',
          },
        },
      }),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const ans =
      data?.answers?.is_expense_or_subscription ??
      data?.results?.is_expense_or_subscription ??
      data?.decisions?.is_expense_or_subscription;
    const prob = typeof ans?.noul === 'number' ? ans.noul : ans?.probability;
    if (typeof prob !== 'number') return null;
    return prob >= 0.4;
  } catch {
    return null;
  }
}

async function callGeminiWithFallback({ contents, generationConfig = {}, fetchFn = fetch }) {
  const cfg = getGeminiConfig();
  if (!cfg.configured) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const candidateModels = [];
  const primaryCooldown = modelCooldownUntil.get(cfg.model) || 0;
  if (Date.now() >= primaryCooldown) {
    candidateModels.push(cfg.model);
  }
  if (cfg.fallbackModel && cfg.fallbackModel !== cfg.model) {
    candidateModels.push(cfg.fallbackModel);
  }
  if (candidateModels.length === 0) {
    candidateModels.push(cfg.model);
  }

  let payload = null;
  let usedModel = candidateModels[0];
  let lastError = null;

  for (let i = 0; i < candidateModels.length; i += 1) {
    const modelName = candidateModels[i];
    usedModel = modelName;
    const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(modelName)}:generateContent`;
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body: JSON.stringify({
        contents,
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 320,
          responseMimeType: 'application/json',
          ...generationConfig,
        },
      }),
    });

    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      if (isQuotaNearLimit(res) && modelName === cfg.model) {
        modelCooldownUntil.set(cfg.model, Date.now() + COOLDOWN_MS);
      }
      payload = body;
      lastError = null;
      break;
    }

    const errMsg = body?.error?.message || `Gemini API failed (${res.status})`;
    lastError = new Error(errMsg);
    if (shouldSwitchModelOnResponse(res, body) && i + 1 < candidateModels.length) {
      modelCooldownUntil.set(modelName, Date.now() + COOLDOWN_MS);
      continue;
    }
    throw lastError;
  }

  if (lastError || !payload) {
    throw lastError || new Error('Gemini API returned empty payload');
  }

  return { payload, usedModel };
}

/**
 * Calls Google Gemini (gemini-decision-1 prefilter -> gemini-3.5-flash-lite -> gemini-3.1-flash-lite fallback on quota).
 */
async function analyzeEmailWithGemini(email, userProfile = {}, options = {}) {
  if (typeof options.classifyEmail === 'function') {
    return options.classifyEmail(email, userProfile);
  }

  const cfg = getGeminiConfig();
  if (!cfg.configured) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const today = getDateInTimeZone(userProfile.timezone || 'UTC');
  const fallbackDate = isValidDate(email.receivedAt?.slice(0, 10))
    ? email.receivedAt.slice(0, 10)
    : today;

  const fetchImpl = options.fetchFn || fetch;

  if (options.useDecisionFilter !== false) {
    const likelyFinancial = await prefilterWithDecisionOne(email, cfg, fetchImpl);
    if (likelyFinancial === false) {
      return {
        isExpense: false,
        isSubscription: false,
        amountCents: null,
        currency: normalizeParsedCurrency(userProfile.currency || 'BDT'),
        merchant: '',
        category: 'Other',
        expenseDate: fallbackDate,
        summary: `Filtered out non-expense email: ${String(email.subject || '').slice(0, 80)}`,
        modelUsed: cfg.decisionModel,
      };
    }
  }

  const prompt = [
    'You are a strict financial receipt & subscription extractor for a student finance app.',
    'Analyze the email below and return ONLY valid JSON matching this schema:',
    '{',
    '  "is_transaction": boolean,',
    '  "transaction_type": "expense" | "income" | "ignore",',
    '  "is_subscription": boolean,',
    '  "amount": number | null,',
    '  "currency": string | null,',
    '  "merchant": string,',
    `  "category": one of ${JSON.stringify(ALLOWED_CATEGORIES)},`,
    '  "expense_date": "YYYY-MM-DD",',
    '  "summary": string',
    '}',
    '',
    'Rules:',
    '- Ignore OTP codes, password resets, marketing promos, newsletters, shipping notifications without payment amount, and bank balance summaries without a specific charge.',
    '- Set transaction_type="expense" ONLY for confirmed purchases, card/bKash/Nagad/bank debits, paid invoices, or active subscription renewals.',
    '- Set is_subscription=true for recurring software, streaming, telecom, AI tools, cloud, or monthly memberships.',
    `- If date is ambiguous, use "${fallbackDate}".`,
    `- Default currency if written in Taka/Tk/৳ is "BDT"; otherwise extract ISO code ("USD", "EUR", "BDT", etc.).`,
    '',
    `From: ${email.sender}`,
    `Subject: ${email.subject}`,
    `ReceivedAt: ${email.receivedAt}`,
    `Body: ${email.body}`,
  ].join('\n');

  const { payload, usedModel } = await callGeminiWithFallback({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    fetchFn: fetchImpl,
  });

  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const parsed = parseGeminiJsonText(rawText);

  const isExpense =
    Boolean(parsed?.is_transaction) && String(parsed?.transaction_type || '').toLowerCase() === 'expense';
  const amountNum = Number(parsed?.amount);
  const amountCents =
    isExpense && Number.isFinite(amountNum) && amountNum > 0
      ? Math.round(amountNum * 100)
      : null;

  return {
    isExpense: Boolean(isExpense && amountCents && amountCents <= 10_000_000_00),
    isSubscription: Boolean(parsed?.is_subscription),
    amountCents,
    currency: normalizeParsedCurrency(parsed?.currency, userProfile.currency || 'BDT'),
    merchant: String(parsed?.merchant || email.sender || 'Gmail Receipt').trim().slice(0, 80),
    category: normalizeCategory(parsed?.category),
    expenseDate: isValidDate(parsed?.expense_date) ? parsed.expense_date : fallbackDate,
    summary: String(parsed?.summary || email.subject || '').trim().slice(0, 180),
    modelUsed: usedModel,
  };
}

async function getValidGmailAccessToken(db, userId) {
  const conn = db
    .prepare(
      `SELECT user_id, gmail_email, encrypted_refresh_token, encrypted_access_token, token_expires_at, last_synced_at
       FROM gmail_connections
       WHERE user_id = ?`
    )
    .get(userId);

  if (!conn) {
    return null;
  }

  const existingAccess = decryptToken(conn.encrypted_access_token);
  const expiresMs = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : 0;
  if (existingAccess && expiresMs - Date.now() > 30 * 1000) {
    return { conn, accessToken: existingAccess };
  }

  const refreshToken = decryptToken(conn.encrypted_refresh_token);
  if (!refreshToken) {
    throw new Error('Stored Gmail refresh token could not be decrypted. Reconnect Gmail.');
  }

  const refreshed = await refreshGoogleAccessToken(refreshToken);
  const newEncAccess = encryptToken(refreshed.access_token);
  const nextExpires = new Date(
    Date.now() + Math.max(60, Number(refreshed.expires_in || 3600) - 60) * 1000
  ).toISOString();

  db.prepare(
    `UPDATE gmail_connections
     SET encrypted_access_token = ?, token_expires_at = ?
     WHERE user_id = ?`
  ).run(newEncAccess, nextExpires, userId);

  return { conn, accessToken: refreshed.access_token };
}

function getCurrentMonthStartUnix(timeZone = 'UTC', now = new Date()) {
  const ym = getMonthInTimeZone(timeZone, now);
  const [y, m] = ym.split('-').map(Number);
  // Start 1 day before UTC month start so Gmail's coarse `after:` never misses timezone boundary mail
  return Math.floor(Date.UTC(y, m - 1, 1) / 1000) - 86400;
}

async function fetchGmailMessages({
  accessToken,
  mode = 'new',
  timeZone = 'UTC',
  lastSyncedAt = null,
  maxResults = 25,
}) {
  const safeMax = Math.min(25, Math.max(1, Number(maxResults) || 25));
  const monthStartUnix = getCurrentMonthStartUnix(timeZone);

  let afterUnix = monthStartUnix;
  if (mode === 'new' && lastSyncedAt) {
    const unixSec = Math.floor(new Date(lastSyncedAt).getTime() / 1000);
    if (Number.isFinite(unixSec) && unixSec > monthStartUnix) {
      afterUnix = Math.max(monthStartUnix, unixSec - 300);
    }
  }
  const query = `after:${Math.max(0, afterUnix)} -in:spam -in:trash`;

  const listUrl = `${GMAIL_API_BASE}/messages?maxResults=${safeMax}&q=${encodeURIComponent(query)}`;
  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const listJson = await listRes.json().catch(() => ({}));
  if (!listRes.ok) {
    throw new Error(listJson?.error?.message || `Gmail list API failed (${listRes.status})`);
  }

  const refs = Array.isArray(listJson.messages) ? listJson.messages : [];
  const emails = [];
  for (const ref of refs) {
    if (!ref?.id) continue;
    const msgRes = await fetch(`${GMAIL_API_BASE}/messages/${encodeURIComponent(ref.id)}?format=full`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!msgRes.ok) continue;
    const rawMsg = await msgRes.json().catch(() => null);
    if (rawMsg) emails.push(parseGmailMessage(rawMsg));
  }

  return emails;
}

/**
 * Syncs unseen Gmail messages through Gemini AI and records detected expenses/subscriptions idempotently.
 */
async function syncUserGmail(db, user, options = {}) {
  const conn = db
    .prepare('SELECT user_id, gmail_email, last_synced_at FROM gmail_connections WHERE user_id = ?')
    .get(user.id);
  if (!conn) {
    const err = new Error('Gmail is not connected for this account.');
    err.status = 400;
    throw err;
  }

  const currentMonth = options.targetMonth || getMonthInTimeZone(user.timezone || 'UTC');
  const currentMonthOnly = options.currentMonthOnly !== false;

  let emails = Array.isArray(options.emails) ? options.emails : null;
  if (!emails) {
    const tokenInfo = await getValidGmailAccessToken(db, user.id);
    if (!tokenInfo?.accessToken) {
      const err = new Error('Gmail authorization missing. Please reconnect Gmail.');
      err.status = 401;
      throw err;
    }
    emails = await fetchGmailMessages({
      accessToken: tokenInfo.accessToken,
      mode: options.mode || 'new',
      timeZone: user.timezone || 'UTC',
      lastSyncedAt: conn.last_synced_at,
      maxResults: options.maxResults || 25,
    });
  }

  let scannedCount = 0;
  let skippedExisting = 0;
  let skippedOutOfMonth = 0;
  let importedCount = 0;
  let subscriptionCount = 0;
  let ignoredCount = 0;
  let failedCount = 0;
  const processedItems = [];

  for (const email of emails) {
    const msgId = String(email.id || '').trim();
    if (!msgId) continue;

    if (currentMonthOnly && email.receivedAt) {
      const emailMonth = getDateInTimeZone(user.timezone || 'UTC', new Date(email.receivedAt)).slice(0, 7);
      if (emailMonth !== currentMonth) {
        skippedOutOfMonth += 1;
        continue;
      }
    }

    const already = db
      .prepare('SELECT id FROM gmail_synced_emails WHERE user_id = ? AND gmail_message_id = ?')
      .get(user.id, msgId);
    if (already) {
      skippedExisting += 1;
      continue;
    }

    scannedCount += 1;
    let extracted;
    try {
      extracted = await analyzeEmailWithGemini(email, user, options);
    } catch (err) {
      failedCount += 1;
      db.prepare(
        `INSERT OR IGNORE INTO gmail_synced_emails
           (user_id, gmail_message_id, subject, sender, received_at, status, ai_summary)
         VALUES (?, ?, ?, ?, ?, 'failed', ?)`
      ).run(
        user.id,
        msgId,
        String(email.subject || '').slice(0, 200),
        String(email.sender || '').slice(0, 180),
        email.receivedAt || new Date().toISOString(),
        String(err?.message || 'AI extraction failed').slice(0, 180)
      );
      continue;
    }

    const itemResult = withTransaction(db, () => {
      if (!extracted.isExpense) {
        ignoredCount += 1;
        db.prepare(
          `INSERT INTO gmail_synced_emails
             (user_id, gmail_message_id, subject, sender, received_at, status, is_subscription, ai_summary)
           VALUES (?, ?, ?, ?, ?, 'ignored', ?, ?)`
        ).run(
          user.id,
          msgId,
          String(email.subject || '').slice(0, 200),
          String(email.sender || '').slice(0, 180),
          email.receivedAt || new Date().toISOString(),
          extracted.isSubscription ? 1 : 0,
          extracted.summary || 'Not a financial charge'
        );
        return {
          gmail_message_id: msgId,
          status: 'ignored',
          subject: email.subject,
          summary: extracted.summary,
        };
      }

      const rowCurrency = normalizeParsedCurrency(extracted.currency, user.currency || 'BDT');
      const fxMicros = getFxMicrosForCurrency(rowCurrency);
      const noteText = `${extracted.isSubscription ? '[Sub] ' : ''}${extracted.merchant}${
        extracted.summary && extracted.summary !== extracted.merchant ? ` - ${extracted.summary}` : ''
      }`.slice(0, 200);

      const expRes = db
        .prepare(
          `INSERT INTO personal_expenses
             (user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          user.id,
          extracted.amountCents,
          rowCurrency,
          fxMicros,
          extracted.category,
          noteText,
          extracted.expenseDate
        );
      const expenseId = Number(expRes.lastInsertRowid);

      let recurringId = null;
      if (extracted.isSubscription) {
        subscriptionCount += 1;
        const reportingCents = convertCents(
          extracted.amountCents,
          rowCurrency,
          user.currency || 'BDT',
          fxMicros
        );
        const title = extracted.merchant.slice(0, 80) || 'Subscription';
        const existingRec = db
          .prepare('SELECT id FROM recurring_expenses WHERE user_id = ? AND lower(title) = lower(?)')
          .get(user.id, title);

        const dayOfMonth = Math.min(31, Math.max(1, Number(extracted.expenseDate.slice(8, 10)) || 1));
        const loggedMonth = extracted.expenseDate.slice(0, 7);

        if (existingRec) {
          recurringId = existingRec.id;
          db.prepare(
            "UPDATE recurring_expenses SET last_logged_month = MAX(COALESCE(last_logged_month, ''), ?) WHERE id = ?"
          ).run(loggedMonth, recurringId);
        } else {
          const recRes = db
            .prepare(
              `INSERT INTO recurring_expenses
                 (user_id, title, amount_cents, category, day_of_month, last_logged_month)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(user.id, title, Math.max(1, reportingCents), extracted.category, dayOfMonth, loggedMonth);
          recurringId = Number(recRes.lastInsertRowid);
        }
      }

      importedCount += 1;
      db.prepare(
        `INSERT INTO gmail_synced_emails
           (user_id, gmail_message_id, subject, sender, received_at, status, is_subscription, amount_cents, currency, category, expense_id, recurring_id, ai_summary)
         VALUES (?, ?, ?, ?, ?, 'imported', ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        user.id,
        msgId,
        String(email.subject || '').slice(0, 200),
        String(email.sender || '').slice(0, 180),
        email.receivedAt || new Date().toISOString(),
        extracted.isSubscription ? 1 : 0,
        extracted.amountCents,
        rowCurrency,
        extracted.category,
        expenseId,
        recurringId,
        extracted.summary || extracted.merchant
      );

      recordAuditLog(db, {
        actorUserId: user.id,
        entityType: 'personal_expense',
        entityId: expenseId,
        action: 'gmail_import',
        after: {
          amount_cents: extracted.amountCents,
          currency: rowCurrency,
          category: extracted.category,
          is_subscription: extracted.isSubscription,
        },
        req: options.req || null,
      });

      return {
        gmail_message_id: msgId,
        status: 'imported',
        is_subscription: extracted.isSubscription,
        amount_cents: extracted.amountCents,
        currency: rowCurrency,
        category: extracted.category,
        merchant: extracted.merchant,
        expense_id: expenseId,
      };
    });

    processedItems.push(itemResult);
  }

  db.prepare("UPDATE gmail_connections SET last_synced_at = datetime('now') WHERE user_id = ?").run(
    user.id
  );

  return {
    month: currentMonth,
    scannedCount,
    skippedExisting,
    skippedOutOfMonth,
    importedCount,
    subscriptionCount,
    ignoredCount,
    failedCount,
    items: processedItems,
  };
}

module.exports = {
  ALLOWED_CATEGORIES,
  getGeminiConfig,
  getCurrentMonthStartUnix,
  resetModelCooldowns,
  normalizeCategory,
  parseGeminiJsonText,
  callGeminiWithFallback,
  parseGmailMessage,
  analyzeEmailWithGemini,
  syncUserGmail,
};
