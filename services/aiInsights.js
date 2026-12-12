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

  if (analytics.limitCents === null) {
    tips.push('Set a monthly budget limit to unlock daily safe-spend forecasting.');
  } else if (analytics.projectedDeltaCents > 0) {
    tips.push(
      `At ${formatMinor(analytics.avgDailyCents, currencySymbol)}/day, projected month-end spend is ${formatMinor(analytics.projectedSpendCents, currencySymbol)} (${formatMinor(analytics.projectedDeltaCents, currencySymbol)} over limit).`
    );
  } else {
    tips.push(
      `Current burn rate (${formatMinor(analytics.avgDailyCents, currencySymbol)}/day) projects ${formatMinor(analytics.projectedSpendCents, currencySymbol)} by month end, within your budget.`
    );
  }

  const topCat = analytics.categoryInsights[0];
  if (topCat) {
    if (topCat.changePct !== null && topCat.changePct >= 20) {
      tips.push(
        `${topCat.category} makes up ${topCat.sharePct}% of spending and increased ${topCat.changePct}% from ${analytics.prevMonth}.`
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
        `Savings rate is ${analytics.savingsRatePct}%. At this pace, "${activeEta.title}" finishes in ~${activeEta.months_remaining} ${activeEta.months_remaining === 1 ? 'month' : 'months'}.`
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

  const summary =
    analytics.totalSpentCents === 0 && analytics.savedThisMonthCents === 0
      ? `Log expenses or set a budget in ${analytics.month} to generate personalized insights.`
      : `Financial Health Score is ${analytics.healthScore}/100 (${analytics.healthGrade}) for ${analytics.month}.`;

  return {
    source: 'statistical-engine',
    model: 'Local Statistical Model',
    hfConfigured: Boolean(process.env.HF_API_TOKEN),
    summary,
    tips,
  };
}

function buildStatsContextText(analytics, currencyCode, currencySymbol) {
  return JSON.stringify({
    month: analytics.month,
    currency: `${currencyCode} (${currencySymbol})`,
    budgetLimit: formatMinor(analytics.limitCents || 0, currencySymbol),
    budgetConfigured: analytics.limitCents !== null,
    totalSpent: formatMinor(analytics.totalSpentCents, currencySymbol),
    prevMonthSpent: formatMinor(analytics.prevSpentCents, currencySymbol),
    momChangePct: analytics.momChangePct,
    avgDailySpend: formatMinor(analytics.avgDailyCents, currencySymbol),
    projectedMonthEndSpend: formatMinor(analytics.projectedSpendCents, currencySymbol),
    savedThisMonth: formatMinor(analytics.savedThisMonthCents, currencySymbol),
    savingsRatePct: analytics.savingsRatePct,
    healthScore: analytics.healthScore,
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

async function generateFinancialAdvice(analytics, currencyCode = 'USD', currencySymbol = '$') {
  const fallback = buildStatisticalAdvice(analytics, currencySymbol);
  if (!process.env.HF_API_TOKEN) {
    return fallback;
  }

  const statsJson = buildStatsContextText(analytics, currencyCode, currencySymbol);
  const aiText = await callHuggingFace([
    {
      role: 'system',
      content:
        'You are a concise student finance analyst. Use ONLY the provided JSON statistics. Reply in plain JSON: {"summary":"one short sentence","tips":["tip 1","tip 2","tip 3"]}. No markdown fences.',
    },
    {
      role: 'user',
      content: `Analyze these student finance metrics and give actionable insights:\n${statsJson}`,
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
        hfConfigured: true,
        summary: parsed.summary.trim(),
        tips: parsed.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 4),
      };
    }
  } catch {
    return {
      source: 'huggingface',
      model: DEFAULT_HF_MODEL,
      hfConfigured: true,
      summary: aiText.split('\n')[0].trim(),
      tips: fallback.tips,
    };
  }

  return fallback;
}

async function answerFinancialQuestion(analytics, question, currencyCode = 'USD', currencySymbol = '$') {
  const statsJson = buildStatsContextText(analytics, currencyCode, currencySymbol);

  if (process.env.HF_API_TOKEN) {
    const aiAnswer = await callHuggingFace([
      {
        role: 'system',
        content:
          'You are a practical student finance advisor. Answer concisely in 2-4 sentences using ONLY the user metrics JSON provided.',
      },
      {
        role: 'user',
        content: `Metrics: ${statsJson}\nQuestion: ${question}`,
      },
    ]);
    if (aiAnswer) {
      return { source: 'huggingface', model: DEFAULT_HF_MODEL, answer: aiAnswer };
    }
  }

  const topCat = analytics.categoryInsights[0];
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
    `In ${analytics.month}, you have spent ${formatMinor(analytics.totalSpentCents, currencySymbol)} (${formatMinor(analytics.avgDailyCents, currencySymbol)}/day) and saved ${formatMinor(analytics.savedThisMonthCents, currencySymbol)}.`,
    analytics.limitCents !== null
      ? `Safe remaining daily limit is ${formatMinor(dailySafe, currencySymbol)}/day for ${analytics.remainingDays} days.`
      : 'Set a monthly budget limit to compute a daily safe spend cap.',
    topCat
      ? `Cutting ${topCat.category} (${topCat.sharePct}% of spending) gives you the biggest room to save.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return { source: 'statistical-engine', model: 'Local Statistical Model', answer };
}

module.exports = {
  buildStatisticalAdvice,
  generateFinancialAdvice,
  answerFinancialQuestion,
};
