(function () {
  const CHART_PALETTE = ['#0B4F46', '#D97706', '#312E81', '#BE123C', '#0D9488', '#466460'];
  let categoryChart = null;
  let dailyChart = null;
  let paceChart = null;

  function destroyCharts() {
    categoryChart?.destroy();
    categoryChart = null;
    dailyChart?.destroy();
    dailyChart = null;
    paceChart?.destroy();
    paceChart = null;
  }

  function renderChartsAndInsights(summary, insightsData, month) {
    const { el, formatCents, getCurrencySymbol } = window.LedgerUtils;
    destroyCharts();

    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const dailySeries = Array.isArray(summary?.dailySeries) ? summary.dailySeries : [];
    const totalCents = Number(summary?.total_cents || 0);

    // 1. Category Doughnut
    document.getElementById('chart-cat-total').textContent = formatCents(totalCents);
    document.getElementById('chart-cat-empty').classList.toggle('hidden', byCategory.length > 0);
    document.getElementById('chart-cat-split').classList.toggle('hidden', byCategory.length === 0);

    if (byCategory.length > 0) {
      document.getElementById('doughnut-center-val').textContent = formatCents(totalCents);
      const legend = document.getElementById('category-legend');
      legend.replaceChildren(
        ...byCategory.map((item, idx) => {
          const color = CHART_PALETTE[idx % CHART_PALETTE.length];
          const pct = totalCents > 0 ? Math.round((item.total_cents / totalCents) * 100) : 0;
          return el(
            'li',
            { className: 'field-head', style: 'padding: 7px 0;' },
            el('span', { className: 'row-actions', style: 'gap: 8px; font-size: 13px;' }, el('span', { style: `display:inline-block;width:10px;height:10px;border-radius:999px;background:${color};` }), item.category),
            el('span', { className: 'tabular-nums', style: 'font-size: 13px; font-weight: 600;' }, `${formatCents(item.total_cents)} · ${pct}%`)
          );
        })
      );

      if (typeof window.Chart === 'function') {
        categoryChart = new window.Chart(document.getElementById('chart-category').getContext('2d'), {
          type: 'doughnut',
          data: {
            labels: byCategory.map((i) => i.category),
            datasets: [{ data: byCategory.map((i) => i.total_cents), backgroundColor: byCategory.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]), borderColor: '#FFFFFF', borderWidth: 2 }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '72%',
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.label}: ${formatCents(Number(c.raw || 0))}` } } },
          },
        });
      }
    }

    // 2. Daily Spending Bar Chart
    document.getElementById('chart-days-badge').textContent = `${dailySeries.length} ${dailySeries.length === 1 ? 'day' : 'days'}`;
    document.getElementById('chart-daily-empty').classList.toggle('hidden', dailySeries.length > 0);
    document.getElementById('chart-daily-empty-text').textContent = `No daily totals in ${month} yet.`;
    document.getElementById('chart-daily-box').classList.toggle('hidden', dailySeries.length === 0);

    if (dailySeries.length > 0 && typeof window.Chart === 'function') {
      dailyChart = new window.Chart(document.getElementById('chart-daily').getContext('2d'), {
        type: 'bar',
        data: {
          labels: dailySeries.map((i) => i.date.slice(5)),
          datasets: [{ label: 'Daily Spending', data: dailySeries.map((i) => i.total_cents / 100), backgroundColor: '#0B4F46', borderRadius: 6, maxBarThickness: 28 }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${formatCents(dailySeries[c.dataIndex]?.total_cents || 0)}` } } },
          scales: {
            x: { border: { display: false }, grid: { display: false }, ticks: { color: '#3A504C' } },
            y: { beginAtZero: true, border: { display: false }, grid: { color: '#E6EFEC' }, ticks: { color: '#3A504C', callback: (v) => `${getCurrencySymbol()}${v}` } },
          },
        },
      });
    }

    // 3. AI Advisor & Pace Metrics
    const a = insightsData?.analytics;
    const advice = insightsData?.advice || {};
    document.getElementById('tab-advisor-btn').classList.toggle('hidden', !a);
    if (!a) return;

    const score = a.expenseScore ?? a.healthScore;
    const grade = a.expenseGrade ?? a.healthGrade;
    const scoreTone = score >= 85 ? 'badge-confirmed' : score >= 65 ? 'badge-neutral' : score >= 45 ? 'badge-pending' : 'badge-rejected';
    document.getElementById('advisor-summary').textContent = advice.summary || '';
    const scoreBadge = document.getElementById('advisor-score-badge');
    scoreBadge.className = `badge ${scoreTone} tabular-nums`;
    scoreBadge.textContent = `Expense ${score}/100`;

    document.getElementById('metric-health').textContent = `${score}/100 · ${grade}`;
    const regForecast = a.regression?.predictedEndCents ?? a.projectedSpendCents;
    document.getElementById('metric-projected').textContent = formatCents(regForecast);
    document.getElementById('metric-mom').textContent = a.momChangePct === null ? 'No prior month' : `${a.momChangePct > 0 ? '+' : ''}${a.momChangePct}% vs ${a.prevMonth}`;
    document.getElementById('metric-savings').textContent = `${a.savingsRatePct}%`;

    document.getElementById('advisor-tips').replaceChildren(...(advice.tips || []).map((t) => el('li', { textContent: t })));

    const etas = Array.isArray(a.goalEtas) ? a.goalEtas : [];
    const etaRow = document.getElementById('goal-eta-row');
    etaRow.classList.toggle('hidden', etas.length === 0);
    etaRow.replaceChildren(
      ...etas.map((g) =>
        el('span', {
          className: `badge ${g.achieved ? 'badge-confirmed' : 'badge-neutral'} tabular-nums`,
          textContent: g.achieved ? `${g.title}: Achieved` : g.months_remaining !== null ? `${g.title}: ~${g.months_remaining} mo left` : `${g.title}: Needs monthly deposit`,
        })
      )
    );

    const cumulative = Array.isArray(a.cumulativeSeries) ? a.cumulativeSeries : [];
    const paceBox = document.getElementById('pace-box');
    paceBox.classList.toggle('hidden', cumulative.length === 0);
    if (cumulative.length > 0 && typeof window.Chart === 'function') {
      const datasets = [{
        label: 'Cumulative Spend',
        data: cumulative.map((p) => p.cumulative_cents / 100),
        borderColor: '#0B4F46',
        backgroundColor: 'rgba(13, 148, 136, 0.14)',
        fill: true,
        tension: 0.25,
        borderWidth: 2.5,
        pointRadius: 2,
      }];
      if (cumulative.some((p) => typeof p.regression_cents === 'number')) {
        datasets.push({
          label: 'Regression Trend',
          data: cumulative.map((p) => (p.regression_cents ?? p.cumulative_cents) / 100),
          borderColor: '#0D9488',
          borderDash: [4, 4],
          fill: false,
          tension: 0,
          borderWidth: 2,
          pointRadius: 0,
        });
      }
      if (cumulative.some((p) => p.pace_cents !== null)) {
        datasets.push({
          label: 'Ideal Budget Pace',
          data: cumulative.map((p) => p.pace_cents / 100),
          borderColor: '#D97706',
          borderDash: [5, 5],
          fill: false,
          tension: 0,
          borderWidth: 2,
          pointRadius: 0,
        });
      }
      paceChart = new window.Chart(document.getElementById('chart-pace').getContext('2d'), {
        type: 'line',
        data: { labels: cumulative.map((p) => p.date.slice(5)), datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom', labels: { boxWidth: 12, color: '#3A504C' } },
            tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${formatCents(Math.round((c.raw || 0) * 100))}` } },
          },
          scales: {
            x: { border: { display: false }, grid: { display: false }, ticks: { color: '#3A504C', maxTicksLimit: 8 } },
            y: { beginAtZero: true, border: { display: false }, grid: { color: '#E6EFEC' }, ticks: { color: '#3A504C', callback: (v) => `${getCurrencySymbol()}${v}` } },
          },
        },
      });
    }
  }

  window.LedgerPersonalCharts = { renderChartsAndInsights };
})();
