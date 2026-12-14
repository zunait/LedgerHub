const {
  getGeminiConfig,
  parseGeminiJsonText,
  callGeminiWithFallback,
} = require('./gmailSync');

const DEFAULT_HF_MODEL = process.env.HF_MODEL || 'Qwen/Qwen2.5-7B-Instruct';
const HF_ROUTER_URL = 'https://router.huggingface.co/v1/chat/completions';

function formatMinor(cents, symbol) {
  const val = (Math.abs(Number(cents || 0)) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${cents < 0 ? '-' : ''}${symbol}${val}`;
}

function buildStatisticalAdvice(analytics, currencySymbol) {
  const tips = [];
  const reg = analytics.regression || {};
  const forecastCents = reg.predictedEndCents ?? analytics.projectedSpendCents;
  const slopeCents = reg.slopeCentsPerDay ?? analytics.avgDailyCents;
  const trendLabel =
    reg.trendDirection === 'accelerating'
      ? 'accelerating'
      : reg.trendDirection === 'slowing'
        ? 'slowing down'
        : 'steady';

  if (analytics.limitCents === null) {
    tips.push(
      `Linear regression forecasts ${formatMinor(forecastCents, currencySymbol)} by month end (${formatMinor(slopeCents, currencySymbol)}/day, ${trendLabel}). Set a monthly budget to track limit risk.`
    );
  } else if (analytics.projectedDeltaCents > 0) {
    tips.push(
      `Regression trend (${formatMinor(slopeCents, currencySymbol)}/day, ${trendLabel}) projects ${formatMinor(forecastCents, currencySymbol)} by month end (${formatMinor(analytics.projectedDeltaCents, currencySymbol)} over budget).`
    );
  } else {
    tips.push(
      `Regression pace (${formatMinor(slopeCents, currencySymbol)}/day, ${trendLabel}) projects ${formatMinor(forecastCents, currencySymbol)}, staying within your budget.`
    );
  }

  const topCat = analytics.categoryInsights[0];
  if (topCat) {
    if (topCat.changePct !== null && topCat.changePct >= 20) {
      tips.push(
        `${topCat.category} leads at ${topCat.sharePct}% of spending (+${topCat.changePct}% vs ${analytics.prevMonth}).`
      );
    } else {
      tips.push(
        `${topCat.category} is your largest category (${topCat.sharePct}% · ${formatMinor(topCat.total_cents, currencySymbol)}).`
      );
    }
  }

  if (analytics.savedThisMonthCents > 0) {
    const activeEta = analytics.goalEtas.find((g) => !g.achieved && g.months_remaining !== null);
    if (activeEta) {
      tips.push(
        `Savings rate is ${analytics.savingsRatePct}%. "${activeEta.title}" finishes in ~${activeEta.months_remaining} ${activeEta.months_remaining === 1 ? 'month' : 'months'}.`
      );
    } else {
      tips.push(`Savings rate this month is ${analytics.savingsRatePct}%.`);
    }
  } else if (analytics.goalEtas.length > 0) {
    tips.push('No deposits made to your savings goals this month yet.');
  }

  if (analytics.overdueLoans > 0) {
    tips.push(`You have ${analytics.overdueLoans} overdue ${analytics.overdueLoans === 1 ? 'loan' : 'loans'} needing follow-up.`);
  }

  const score = analytics.expenseScore ?? analytics.healthScore;
  const grade = analytics.expenseGrade ?? analytics.healthGrade;
  const summary =
    analytics.totalSpentCents === 0 && analytics.savedThisMonthCents === 0
      ? `Log expenses in ${analytics.month} to unlock regression forecasting.`
      : `Expense Score ${score}/100 (${grade}) · Regression R² ${reg.r2 ?? 0}`;

  return {
    source: 'statistical-engine',
    model: 'Linear Regression Engine',
    geminiConfigured: Boolean(getGeminiConfig().configured),
    hfConfigured: Boolean(process.env.HF_API_TOKEN),
    summary,
    tips,
  };
}

function buildStatsContextText(analytics, currencyCode, currencySymbol) {
  const reg = analytics.regression || {};
  return JSON.stringify({
    month: analytics.month,
    currency: `${currencyCode} (${currencySymbol})`,
    budgetLimit: formatMinor(analytics.limitCents || 0, currencySymbol),
    budgetConfigured: analytics.limitCents !== null,
    totalSpent: formatMinor(analytics.totalSpentCents, currencySymbol),
    prevMonthSpent: formatMinor(analytics.prevSpentCents, currencySymbol),
    momChangePct: analytics.momChangePct,
    avgDailySpend: formatMinor(analytics.avgDailyCents, currencySymbol),
    regressionForecastMonthEnd: formatMinor(reg.predictedEndCents ?? analytics.projectedSpendCents, currencySymbol),
    regressionDailySlope: formatMinor(reg.slopeCentsPerDay ?? analytics.avgDailyCents, currencySymbol),
    regressionR2: reg.r2 ?? null,
    regressionTrend: reg.trendDirection || 'steady',
    savedThisMonth: formatMinor(analytics.savedThisMonthCents, currencySymbol),
    savingsRatePct: analytics.savingsRatePct,
    expenseScore: analytics.expenseScore ?? analytics.healthScore,
    overdueLoans: analytics.overdueLoans,
    topCategories: analytics.categoryInsights.slice(0, 4).map((c) => ({
      category: c.category,
      spent: formatMinor(c.total_cents, currencySymbol),
      sharePct: c.sharePct,
    })),
    goals: analytics.goalEtas.slice(0, 3).map((g) => ({
      title: g.title,
      remaining: formatMinor(g.remaining_cents, currencySymbol),
      monthsRemaining: g.months_remaining,
    })),
  });
}

async function callHuggingFace(messages) {
  const token = process.env.HF_API_TOKEN;
  if (!token) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(HF_ROUTER_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: DEFAULT_HF_MODEL,
        messages,
        max_tokens: 260,
        temperature: 0.3,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' && content.trim() ? content.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractPlainAnswer(rawText) {
  let cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json|text|markdown)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (typeof parsed === 'string') {
        cleaned = parsed.trim();
      } else if (parsed && typeof parsed === 'object') {
        const candidate =
          parsed.response ||
          parsed.answer ||
          parsed.advice ||
          parsed.message ||
          parsed.reply ||
          parsed.summary ||
          parsed.text;
        if (typeof candidate === 'string' && candidate.trim()) {
          cleaned = candidate.trim();
        } else if (Array.isArray(parsed.tips)) {
          cleaned = parsed.tips.map((t) => String(t).trim()).filter(Boolean).join(' ');
        }
      }
    } catch {
      const match = cleaned.match(/"(?:response|answer|advice|message|reply|summary|text)"\s*:\s*"([\s\S]+?)"/i);
      if (match && match[1]) {
        cleaned = match[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').trim();
      }
    }
  }

  return cleaned.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\s+/g, ' ').trim();
}

async function callGeminiInsights(promptText, { json = false, fetchFn = fetch } = {}) {
  const cfg = getGeminiConfig();
  if (!cfg.configured) return null;
  try {
    const generationConfig = {
      temperature: 0.25,
      maxOutputTokens: 420,
      ...(json ? { responseMimeType: 'application/json' } : { responseMimeType: 'text/plain' }),
    };
    const { payload, usedModel } = await callGeminiWithFallback({
      contents: [{ role: 'user', parts: [{ text: promptText }] }],
      generationConfig,
      fetchFn,
    });
    const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== 'string' || !text.trim()) return null;
    return { text: text.trim(), model: usedModel };
  } catch {
    return null;
  }
}

async function generateFinancialAdvice(analytics, currencyCode = 'BDT', currencySymbol = '৳', options = {}) {
  const fallback = buildStatisticalAdvice(analytics, currencySymbol);
  const statsJson = buildStatsContextText(analytics, currencyCode, currencySymbol);

  const geminiRes = await callGeminiInsights(
    [
      'You are LedgerHub AI Insight, a concise student finance analyst.',
      'Use ONLY the JSON analytics & OLS Linear Regression forecast provided below.',
      'Return strict JSON only: {"summary":"1 short sentence mentioning Expense Score or regression forecast","tips":["short actionable tip 1","short tip 2","short tip 3"]}.',
      `Data: ${statsJson}`,
    ].join('\n'),
    { json: true, fetchFn: options.fetchFn }
  );

  if (geminiRes) {
    try {
      const parsed = parseGeminiJsonText(geminiRes.text);
      if (typeof parsed?.summary === 'string' && Array.isArray(parsed?.tips) && parsed.tips.length > 0) {
        return {
          source: 'gemini',
          model: geminiRes.model,
          geminiConfigured: true,
          hfConfigured: Boolean(process.env.HF_API_TOKEN),
          summary: parsed.summary.trim(),
          tips: parsed.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 3),
        };
      }
    } catch {
      const plain = extractPlainAnswer(geminiRes.text);
      return {
        source: 'gemini',
        model: geminiRes.model,
        geminiConfigured: true,
        hfConfigured: Boolean(process.env.HF_API_TOKEN),
        summary: plain && !plain.startsWith('{') ? plain : fallback.summary,
        tips: fallback.tips,
      };
    }
  }

  if (!process.env.HF_API_TOKEN) {
    return fallback;
  }

  const aiText = await callHuggingFace([
    {
      role: 'system',
      content:
        'You are a concise student finance analyst. Use ONLY the provided JSON statistics. Reply in plain JSON: {"summary":"one short sentence","tips":["tip 1","tip 2","tip 3"]}. No markdown fences.',
    },
    {
      role: 'user',
      content: `Analyze these student finance metrics and regression forecast:\n${statsJson}`,
    },
  ]);

  if (!aiText) {
    return fallback;
  }

  try {
    const cleaned = aiText.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(cleaned);
    if (typeof parsed.summary === 'string' && Array.isArray(parsed.tips) && parsed.tips.length > 0) {
      return {
        source: 'huggingface',
        model: DEFAULT_HF_MODEL,
        geminiConfigured: Boolean(getGeminiConfig().configured),
        hfConfigured: true,
        summary: parsed.summary.trim(),
        tips: parsed.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 3),
      };
    }
  } catch {
    return {
      source: 'huggingface',
      model: DEFAULT_HF_MODEL,
      geminiConfigured: Boolean(getGeminiConfig().configured),
      hfConfigured: true,
      summary: aiText.split('\n')[0].trim(),
      tips: fallback.tips,
    };
  }

  return fallback;
}

async function answerFinancialQuestion(analytics, question, currencyCode = 'BDT', currencySymbol = '৳', options = {}) {
  const statsJson = buildStatsContextText(analytics, currencyCode, currencySymbol);

  const geminiRes = await callGeminiInsights(
    [
      'You are LedgerHub AI Insight, a practical student finance advisor.',
      'Answer concisely in 2-3 plain conversational sentences using ONLY the user metrics and OLS regression forecast JSON below.',
      'CRITICAL: Reply in plain prose text ONLY. Do NOT output JSON, braces {}, markdown, or bullet points.',
      'If the user asks in Bengali or Banglish, answer in clean Bengali; otherwise answer in English.',
      `Metrics: ${statsJson}`,
      `Question: ${question}`,
    ].join('\n'),
    { json: false, fetchFn: options.fetchFn }
  );

  if (geminiRes) {
    return { source: 'gemini', model: geminiRes.model, answer: extractPlainAnswer(geminiRes.text) };
  }

  if (process.env.HF_API_TOKEN) {
    const aiAnswer = await callHuggingFace([
      {
        role: 'system',
        content:
          'You are a practical student finance advisor. Answer concisely in 2-4 plain sentences using ONLY the user metrics JSON provided. Do NOT return JSON.',
      },
      {
        role: 'user',
        content: `Metrics: ${statsJson}\nQuestion: ${question}`,
      },
    ]);
    if (aiAnswer) {
      return { source: 'huggingface', model: DEFAULT_HF_MODEL, answer: extractPlainAnswer(aiAnswer) };
    }
  }

  const topCat = analytics.categoryInsights[0];
  const reg = analytics.regression || {};
  const forecastCents = reg.predictedEndCents ?? analytics.projectedSpendCents;
  const dailySafe =
    analytics.limitCents !== null && analytics.remainingDays > 0
      ? Math.max(
          0,
          Math.round(
            (analytics.limitCents - analytics.totalSpentCents - analytics.savedThisMonthCents) /
              analytics.remainingDays
          )
        )
      : 0;
  const answer = [
    `In ${analytics.month}, you spent ${formatMinor(analytics.totalSpentCents, currencySymbol)} with a month-end forecast of ${formatMinor(forecastCents, currencySymbol)}.`,
    analytics.limitCents !== null
      ? `Safe remaining daily limit is ${formatMinor(dailySafe, currencySymbol)}/day for ${analytics.remainingDays} days.`
      : 'Set a monthly budget limit to compute a daily safe spend cap.',
    topCat
      ? `Cutting ${topCat.category} (${topCat.sharePct}% of spending) gives the biggest savings boost.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return { source: 'statistical-engine', model: 'Linear Regression Engine', answer };
}

module.exports = {
  buildStatisticalAdvice,
  generateFinancialAdvice,
  answerFinancialQuestion,
};
