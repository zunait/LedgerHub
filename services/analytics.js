const { getMonthDateBounds } = require('./time');
const { convertCents } = require('./currency');

function shiftMonth(monthStr, deltaMonths) {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getDaysInMonth(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Ordinary Least Squares (OLS) linear regression on cumulative daily spend (day -> cumulative_cents).
 * Forecasts month-end spend from actual daily burn velocity rather than a flat single-number mean.
 */
function computeLinearRegressionForecast(cumulativeSeries, daysInMonth, totalSpentCents, avgDailyCents) {
  const n = Array.isArray(cumulativeSeries) ? cumulativeSeries.length : 0;
  if (n < 2) {
    const slope = Math.max(0, Number(avgDailyCents) || 0);
    return {
      slopeCentsPerDay: slope,
      interceptCents: 0,
      predictedEndCents: Math.max(totalSpentCents, Math.round(slope * daysInMonth)),
      r2: n === 1 ? 1 : 0,
      trendDirection: 'steady',
      points: n,
    };
  }

  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (const pt of cumulativeSeries) {
    const x = pt.day;
    const y = pt.cumulative_cents;
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }

  const denom = n * sumXX - sumX * sumX;
  const rawSlope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : avgDailyCents;
  const slope = Math.max(0, rawSlope);
  const meanX = sumX / n;
  const meanY = sumY / n;
  const intercept = meanY - slope * meanX;

  let ssTot = 0;
  let ssRes = 0;
  for (const pt of cumulativeSeries) {
    const fitted = Math.max(0, Math.round(slope * pt.day + intercept));
    pt.regression_cents = fitted;
    ssTot += (pt.cumulative_cents - meanY) ** 2;
    ssRes += (pt.cumulative_cents - fitted) ** 2;
  }

  const r2 = ssTot > 0 ? Math.max(0, Math.min(1, Number((1 - ssRes / ssTot).toFixed(2)))) : 1;
  const predictedEndCents = Math.max(totalSpentCents, Math.round(slope * daysInMonth + intercept));
  const slopeCentsPerDay = Math.round(slope);

  let trendDirection = 'steady';
  if (avgDailyCents > 0) {
    if (slopeCentsPerDay > avgDailyCents * 1.15) trendDirection = 'accelerating';
    else if (slopeCentsPerDay < avgDailyCents * 0.85) trendDirection = 'slowing';
  }

  return {
    slopeCentsPerDay,
    interceptCents: Math.round(intercept),
    predictedEndCents,
    r2,
    trendDirection,
    points: n,
  };
}

function computeFinancialAnalytics(db, userId, month, options = {}) {
  const userRow = db
    .prepare('SELECT currency, timezone FROM users WHERE id = ?')
    .get(userId);
  const reportingCurrency = options.reportingCurrency || userRow?.currency || 'USD';
  const timezone = options.timezone || userRow?.timezone || 'UTC';

  const prevMonth = shiftMonth(month, -1);
  const daysInMonth = getDaysInMonth(month);
  let elapsedDays;
  let todayStr;

  if (options instanceof Date) {
    // Backwards-compatible support for explicit Date arg
    const now = options;
    todayStr = now.toISOString().slice(0, 10);
    const curMonth = todayStr.slice(0, 7);
    if (month === curMonth) {
      elapsedDays = Math.max(1, Math.min(daysInMonth, now.getUTCDate()));
    } else {
      elapsedDays = month < curMonth ? daysInMonth : 1;
    }
  } else {
    const bounds = getMonthDateBounds(month, timezone);
    todayStr = bounds.today;
    elapsedDays = month === bounds.currentMonth
      ? Math.max(1, Math.min(daysInMonth, bounds.daysElapsed))
      : month < bounds.currentMonth
        ? daysInMonth
        : 1;
  }

  const remainingDays = Math.max(0, daysInMonth - elapsedDays);

  const budgetRow = db
    .prepare('SELECT limit_cents, currency FROM budgets WHERE user_id = ? AND month = ?')
    .get(userId, month);
  const limitCents = budgetRow
    ? convertCents(
        Number(budgetRow.limit_cents),
        budgetRow.currency || reportingCurrency,
        reportingCurrency
      )
    : null;

  const expenseRows = db
    .prepare(
      `SELECT amount_cents, currency, fx_rate_micros, category, expense_date
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL
       ORDER BY expense_date ASC`
    )
    .all(userId, `${month}-%`);

  let totalSpentCents = 0;
  const catMap = new Map();
  const dailyMap = new Map();
  for (const r of expenseRows) {
    const amt = convertCents(
      r.amount_cents,
      r.currency || reportingCurrency,
      reportingCurrency,
      r.fx_rate_micros
    );
    totalSpentCents += amt;
    catMap.set(r.category, (catMap.get(r.category) || 0) + amt);
    dailyMap.set(r.expense_date, (dailyMap.get(r.expense_date) || 0) + amt);
  }

  const prevRows = db
    .prepare(
      `SELECT amount_cents, currency, fx_rate_micros, category
       FROM personal_expenses
       WHERE user_id = ? AND expense_date LIKE ? AND voided_at IS NULL`
    )
    .all(userId, `${prevMonth}-%`);

  let prevSpentCents = 0;
  const prevCatMap = new Map();
  for (const r of prevRows) {
    const amt = convertCents(
      r.amount_cents,
      r.currency || reportingCurrency,
      reportingCurrency,
      r.fx_rate_micros
    );
    prevSpentCents += amt;
    prevCatMap.set(r.category, (prevCatMap.get(r.category) || 0) + amt);
  }

  const byCategory = Array.from(catMap.entries())
    .map(([category, total_cents]) => ({ category, total_cents }))
    .sort((a, b) => b.total_cents - a.total_cents || a.category.localeCompare(b.category));

  // Build cumulative burn curve through elapsed days
  const cumulativeSeries = [];
  let running = 0;
  for (let day = 1; day <= elapsedDays; day += 1) {
    const dateStr = `${month}-${String(day).padStart(2, '0')}`;
    running += dailyMap.get(dateStr) || 0;
    const paceCents = limitCents !== null ? Math.round((limitCents / daysInMonth) * day) : null;
    cumulativeSeries.push({
      day,
      date: dateStr,
      cumulative_cents: running,
      pace_cents: paceCents,
    });
  }

  const savedRows = db
    .prepare(
      `SELECT amount_cents, currency, fx_rate_micros
       FROM goal_contributions
       WHERE user_id = ? AND contributed_date LIKE ? AND voided_at IS NULL`
    )
    .all(userId, `${month}-%`);
  const savedThisMonthCents = savedRows.reduce(
    (sum, r) =>
      sum +
      convertCents(
        r.amount_cents,
        r.currency || reportingCurrency,
        reportingCurrency,
        r.fx_rate_micros
      ),
    0
  );

  const avgDailyCents = Math.round(totalSpentCents / elapsedDays);
  const regression = computeLinearRegressionForecast(
    cumulativeSeries,
    daysInMonth,
    totalSpentCents,
    avgDailyCents
  );
  const projectedSpendCents = regression.predictedEndCents;
  const projectedDeltaCents = limitCents !== null ? projectedSpendCents - limitCents : null;

  const momChangePct =
    prevSpentCents > 0 ? Math.round(((totalSpentCents - prevSpentCents) / prevSpentCents) * 100) : null;

  const denominator =
    limitCents && limitCents > 0 ? limitCents : totalSpentCents + savedThisMonthCents;
  const savingsRatePct =
    denominator > 0 ? Math.round((savedThisMonthCents / denominator) * 100) : 0;

  const categoryInsights = byCategory.map((cat) => {
    const prev = prevCatMap.get(cat.category) || 0;
    const sharePct = totalSpentCents > 0 ? Math.round((cat.total_cents / totalSpentCents) * 100) : 0;
    const changePct = prev > 0 ? Math.round(((cat.total_cents - prev) / prev) * 100) : null;
    return {
      category: cat.category,
      total_cents: cat.total_cents,
      sharePct,
      prev_cents: prev,
      changePct,
    };
  });

  // Goal completion ETA
  const goalRows = db
    .prepare('SELECT id, title, target_cents, currency FROM goals WHERE user_id = ? ORDER BY id DESC')
    .all(userId);
  const goalEtas = goalRows.map((g) => {
    const goalCur = g.currency || reportingCurrency;
    const contribs = db
      .prepare(
        `SELECT amount_cents, currency, fx_rate_micros
         FROM goal_contributions
         WHERE goal_id = ? AND voided_at IS NULL`
      )
      .all(g.id);
    const savedCents = contribs.reduce(
      (sum, c) => sum + convertCents(c.amount_cents, c.currency || goalCur, reportingCurrency, c.fx_rate_micros),
      0
    );
    const targetCents = convertCents(Number(g.target_cents), goalCur, reportingCurrency);
    const remainingCents = Math.max(0, targetCents - savedCents);
    const pacePerMonth = savedThisMonthCents > 0 ? savedThisMonthCents : 0;
    const monthsLeft =
      remainingCents === 0
        ? 0
        : pacePerMonth > 0
          ? Math.ceil(remainingCents / pacePerMonth)
          : null;
    return {
      id: g.id,
      title: g.title,
      saved_cents: savedCents,
      target_cents: targetCents,
      remaining_cents: remainingCents,
      months_remaining: monthsLeft,
      achieved: remainingCents === 0,
    };
  });

  // Loans status
  const activeLoans = db
    .prepare(
      `SELECT direction, amount_cents, repaid_cents, currency, fx_rate_micros, due_date
       FROM loans
       WHERE user_id = ? AND status = 'pending' AND voided_at IS NULL`
    )
    .all(userId);

  let overdueLoans = 0;
  let pendingBorrowedCents = 0;
  let pendingLentCents = 0;
  for (const l of activeLoans) {
    const rem = Math.max(0, Number(l.amount_cents) - Number(l.repaid_cents || 0));
    const remReporting = convertCents(
      rem,
      l.currency || reportingCurrency,
      reportingCurrency,
      l.fx_rate_micros
    );
    if (l.due_date < todayStr) overdueLoans += 1;
    if (l.direction === 'borrowed') pendingBorrowedCents += remReporting;
    else pendingLentCents += remReporting;
  }

  // Rule-based Financial Health Score (0-100)
  let budgetScore = 20;
  if (limitCents !== null && limitCents > 0) {
    const ratio = (totalSpentCents + savedThisMonthCents) / limitCents;
    if (ratio <= 0.8) budgetScore = 35;
    else if (ratio <= 1.0) budgetScore = 26;
    else budgetScore = 10;
  }
  const savingsScore =
    savingsRatePct >= 15 ? 25 : savingsRatePct >= 5 ? 18 : savedThisMonthCents > 0 ? 12 : 5;
  const loanScore = overdueLoans === 0 ? (pendingBorrowedCents === 0 ? 20 : 15) : 6;
  const topShare = categoryInsights[0]?.sharePct || 0;
  const paceOk = limitCents !== null && limitCents > 0 ? projectedSpendCents <= limitCents : true;
  const balanceScore = (paceOk ? 12 : 5) + (topShare <= 55 ? 8 : 4);

  const healthScore = Math.min(100, budgetScore + savingsScore + loanScore + balanceScore);
  const healthGrade =
    healthScore >= 85
      ? 'Strong'
      : healthScore >= 65
        ? 'Good'
        : healthScore >= 45
          ? 'Fair'
          : 'Needs Attention';

  return {
    month,
    prevMonth,
    currency: reportingCurrency,
    daysInMonth,
    elapsedDays,
    remainingDays,
    limitCents,
    totalSpentCents,
    prevSpentCents,
    savedThisMonthCents,
    avgDailyCents,
    projectedSpendCents,
    projectedDeltaCents,
    momChangePct,
    savingsRatePct,
    categoryInsights,
    cumulativeSeries,
    goalEtas,
    overdueLoans,
    pendingBorrowedCents,
    pendingLentCents,
    healthScore,
    healthGrade,
    expenseScore: healthScore,
    expenseGrade: healthGrade,
    regression,
  };
}

module.exports = {
  computeFinancialAnalytics,
  computeLinearRegressionForecast,
  shiftMonth,
};
