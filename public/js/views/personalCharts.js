(function () {
  const CHART_PALETTE = [
    '#0B4F46',
    '#D97706',
    '#312E81',
    '#BE123C',
    '#0D9488',
    '#466460',
  ];

  let categoryChart = null;
  let dailyChart = null;
  let paceChart = null;

  function destroyCharts() {
    if (categoryChart) {
      categoryChart.destroy();
      categoryChart = null;
    }
    if (dailyChart) {
      dailyChart.destroy();
      dailyChart = null;
    }
    if (paceChart) {
      paceChart.destroy();
      paceChart = null;
    }
  }

  function formatMonthLabel(monthStr) {
    if (typeof monthStr !== 'string' || !/^\d{4}-\d{2}$/.test(monthStr)) {
      return monthStr || '';
    }
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  function buildChartsSection(summary, month) {
    const { el, formatCents, waveOverlay } = window.LedgerUtils;
    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const dailySeries = Array.isArray(summary?.dailySeries) ? summary.dailySeries : [];
    const totalCents = Number(summary?.total_cents || 0);

    const catCard = el('article', { className: 'card card-textured col-stack-lg' }, waveOverlay('rgba(13, 148, 136, 0.045)'));
    catCard.appendChild(
      el(
        'header',
        { className: 'kpi-head' },
        el('h3', { className: 'section-title', textContent: 'Spending by Category' }),
        el('span', { className: 'tabular-nums', style: 'font-weight: 700;', textContent: formatCents(totalCents) })
      )
    );

    let categoryCanvas = null;
    if (byCategory.length === 0) {
      catCard.appendChild(
        el('div', { className: 'empty-state', style: 'padding: 20px 10px;' }, el('p', { className: 'muted', style: 'margin: 0;', textContent: 'No category breakdown for this month yet.' }))
      );
    } else {
      const chartBox = el('div', { className: 'chart-box-doughnut' });
      categoryCanvas = el('canvas');
      categoryCanvas.setAttribute('aria-label', 'Doughnut chart showing personal spending by category');
      chartBox.appendChild(categoryCanvas);
      chartBox.appendChild(
        el(
          'div',
          { className: 'doughnut-center' },
          el('span', { className: 'doughnut-center-val tabular-nums', textContent: formatCents(totalCents) }),
          el('span', { className: 'doughnut-center-label', textContent: 'Total' })
        )
      );

      const legendList = el('ul', { className: 'ledger-divide', style: 'list-style:none;padding:0;margin:0;' });
      byCategory.forEach((item, idx) => {
        const color = CHART_PALETTE[idx % CHART_PALETTE.length];
        const pct = totalCents > 0 ? Math.round((item.total_cents / totalCents) * 100) : 0;
        const dot = el('span', { style: `display:inline-block;width:10px;height:10px;border-radius:999px;background:${color};flex-shrink:0;` });
        legendList.appendChild(
          el(
            'li',
            { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 0;' },
            el('span', { style: 'display:inline-flex;align-items:center;gap:8px;font-size:13px;' }, dot, item.category),
            el('span', { className: 'tabular-nums', style: 'font-size:13px;font-weight:600;' }, `${formatCents(item.total_cents)} · ${pct}%`)
          )
        );
      });
      catCard.appendChild(el('div', { className: 'chart-split' }, chartBox, legendList));
    }

    const dailyCard = el('article', { className: 'card card-textured col-stack-lg' }, waveOverlay('rgba(49, 46, 129, 0.045)'));
    dailyCard.appendChild(
      el(
        'header',
        { className: 'kpi-head' },
        el('h3', { className: 'section-title', textContent: 'Daily Spending' }),
        el('span', { className: 'badge badge-neutral tabular-nums', textContent: `${dailySeries.length} ${dailySeries.length === 1 ? 'day' : 'days'}` })
      )
    );

    let dailyCanvas = null;
    if (dailySeries.length === 0) {
      dailyCard.appendChild(
        el('div', { className: 'empty-state', style: 'padding: 20px 10px;' }, el('p', { className: 'muted', style: 'margin: 0;', textContent: `No daily totals in ${formatMonthLabel(month)} yet.` }))
      );
    } else {
      const box = el('div', { className: 'chart-box' });
      dailyCanvas = el('canvas');
      dailyCanvas.setAttribute('aria-label', 'Bar chart showing daily personal spending');
      box.appendChild(dailyCanvas);
      dailyCard.appendChild(box);
    }

    return {
      grid: el('div', { className: 'grid-2' }, catCard, dailyCard),
      categoryCanvas,
      byCategory,
      dailyCanvas,
      dailySeries,
    };
  }

  function buildAnalyticsSection(insightsData, month) {
    const { el, formatCents, waveOverlay } = window.LedgerUtils;
    const a = insightsData?.analytics;
    const advice = insightsData?.advice || {};
    if (!a) return { card: null, paceCanvas: null, cumulativeSeries: [] };

    const scoreTone =
      a.healthScore >= 85 ? 'badge-confirmed' : a.healthScore >= 65 ? 'badge-neutral' : a.healthScore >= 45 ? 'badge-pending' : 'badge-rejected';
    const sourceLabel =
      advice.source === 'huggingface'
        ? `Hugging Face AI · ${advice.model}`
        : 'Statistical Engine';

    const momLabel =
      a.momChangePct === null
        ? 'No prior month'
        : `${a.momChangePct > 0 ? '+' : ''}${a.momChangePct}% vs ${a.prevMonth}`;

    const metricsGrid = el(
      'div',
      { className: 'sub-tile-grid', style: 'grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));' },
      el('div', { className: 'sub-tile-stack' }, el('p', { className: 'sub-tile-label', textContent: 'Health Score' }), el('p', { className: 'sub-tile-val tabular-nums', textContent: `${a.healthScore}/100 · ${a.healthGrade}` })),
      el('div', { className: 'sub-tile-stack' }, el('p', { className: 'sub-tile-label', textContent: 'Projected Month-End' }), el('p', { className: 'sub-tile-val tabular-nums', textContent: formatCents(a.projectedSpendCents) })),
      el('div', { className: 'sub-tile-stack' }, el('p', { className: 'sub-tile-label', textContent: 'Month-over-Month' }), el('p', { className: 'sub-tile-val tabular-nums', textContent: momLabel })),
      el('div', { className: 'sub-tile-stack' }, el('p', { className: 'sub-tile-label', textContent: 'Savings Rate' }), el('p', { className: 'sub-tile-val tabular-nums', textContent: `${a.savingsRatePct}%` }))
    );

    const tipsList = el(
      'ul',
      { style: 'margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--ink);' },
      ...(advice.tips || []).map((t) => el('li', { textContent: t }))
    );

    const goalEtas = Array.isArray(a.goalEtas) ? a.goalEtas : [];
    const etaRow =
      goalEtas.length > 0
        ? el(
            'div',
            { className: 'row-wrap' },
            ...goalEtas.map((g) =>
              el('span', {
                className: `badge ${g.achieved ? 'badge-confirmed' : 'badge-neutral'} tabular-nums`,
                textContent: g.achieved
                  ? `${g.title}: Achieved`
                  : g.months_remaining !== null
                    ? `${g.title}: ~${g.months_remaining} mo left`
                    : `${g.title}: Needs monthly deposit`,
              })
            )
          )
        : null;

    let paceCanvas = null;
    const cumulativeSeries = Array.isArray(a.cumulativeSeries) ? a.cumulativeSeries : [];
    const paceBox =
      cumulativeSeries.length > 0
        ? el('div', { className: 'chart-box', style: 'height: 190px;' })
        : null;
    if (paceBox) {
      paceCanvas = el('canvas');
      paceCanvas.setAttribute('aria-label', 'Cumulative spending burn rate versus monthly budget pace');
      paceBox.appendChild(paceCanvas);
    }

    const qInput = el('input', {
      id: 'ai-advisor-question',
      type: 'text',
      placeholder: 'Ask advisor (e.g. How can I cut spending this month?)',
      maxLength: 300,
    });
    const askBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', textContent: 'Ask Advisor' });
    const answerBox = el('div', { className: 'sub-tile hidden', style: 'align-items: flex-start; flex-direction: column; gap: 4px;' });

    const askForm = el(
      'form',
      { style: 'display: flex; gap: 10px; flex-wrap: wrap;', novalidate: true },
      el('div', { style: 'flex: 1 1 220px;' }, qInput),
      askBtn
    );
    qInput.style.width = '100%';
    qInput.style.minHeight = '38px';
    qInput.style.padding = '6px 12px';
    qInput.style.borderRadius = '12px';
    qInput.style.border = '1px solid var(--card-border)';

    askForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const question = qInput.value.trim();
      if (!question) return;
      askBtn.disabled = true;
      askBtn.textContent = 'Thinking...';
      try {
        const res = await window.LedgerApi.askInsights({ month, question });
        answerBox.replaceChildren(
          el('span', { className: 'badge badge-neutral', textContent: res.source === 'huggingface' ? `Hugging Face · ${res.model}` : 'Statistical Advisor' }),
          el('p', { style: 'margin: 4px 0 0 0; font-size: 13.5px;', textContent: res.answer || '' })
        );
        answerBox.classList.remove('hidden');
      } catch (err) {
        answerBox.replaceChildren(el('p', { className: 'text-negative', style: 'margin: 0; font-size: 13px;', textContent: err.message || 'Could not get advisor answer.' }));
        answerBox.classList.remove('hidden');
      } finally {
        askBtn.disabled = false;
        askBtn.textContent = 'Ask Advisor';
      }
    });

    const card = el(
      'section',
      { className: 'card card-textured', style: 'display: flex; flex-direction: column; gap: 16px;' },
      waveOverlay('rgba(190, 18, 60, 0.04)'),
      el(
        'header',
        { className: 'kpi-head', style: 'flex-wrap: wrap;' },
        el(
          'div',
          {},
          el('h3', { className: 'section-title', textContent: 'Financial Analytics & AI Insights' }),
          el('p', { className: 'muted', style: 'margin: 2px 0 0 0; font-size: 0.75rem;', textContent: advice.summary || '' })
        ),
        el(
          'div',
          { className: 'row-wrap' },
          el('span', { className: `badge ${scoreTone} tabular-nums`, textContent: `Score ${a.healthScore}/100` }),
          el('span', { className: 'badge badge-neutral', textContent: sourceLabel })
        )
      ),
      metricsGrid,
      paceBox,
      tipsList,
      etaRow,
      askForm,
      answerBox
    );

    return { card, paceCanvas, cumulativeSeries };
  }

  function buildInsightsAndChartsCard(summary, insightsData, month) {
    const { el, waveOverlay } = window.LedgerUtils;
    const chartsObj = buildChartsSection(summary, month);
    const analyticsObj = buildAnalyticsSection(insightsData, month);

    if (!analyticsObj.card) {
      return {
        node: chartsObj.grid,
        ...chartsObj,
        paceCanvas: null,
        cumulativeSeries: [],
      };
    }

    const chartsPanel = el('div', {}, chartsObj.grid);
    const advisorPanel = el('div', { className: 'hidden' }, analyticsObj.card);

    // Unwrap inner card styles so analytics sits cleanly inside the tabbed wrapper.
    analyticsObj.card.className = 'col-stack';
    analyticsObj.card.style.boxShadow = 'none';
    analyticsObj.card.style.border = 'none';
    analyticsObj.card.style.padding = '0';
    analyticsObj.card.style.background = 'transparent';
    const analyticsWave = analyticsObj.card.querySelector('.tile-wave');
    if (analyticsWave) analyticsWave.remove();

    const chartsTabBtn = el('button', {
      type: 'button',
      className: 'pill-btn active',
      textContent: 'Charts & Mix',
      'aria-pressed': 'true',
    });
    const advisorTabBtn = el('button', {
      type: 'button',
      className: 'pill-btn',
      textContent: 'AI Advisor & Pace',
      'aria-pressed': 'false',
    });

    function switchTab(mode) {
      const showAdvisor = mode === 'advisor';
      chartsTabBtn.classList.toggle('active', !showAdvisor);
      chartsTabBtn.setAttribute('aria-pressed', String(!showAdvisor));
      advisorTabBtn.classList.toggle('active', showAdvisor);
      advisorTabBtn.setAttribute('aria-pressed', String(showAdvisor));
      chartsPanel.classList.toggle('hidden', showAdvisor);
      advisorPanel.classList.toggle('hidden', !showAdvisor);
    }

    chartsTabBtn.addEventListener('click', () => switchTab('charts'));
    advisorTabBtn.addEventListener('click', () => switchTab('advisor'));

    const wrapper = el(
      'section',
      { className: 'card card-textured', style: 'display: flex; flex-direction: column; gap: 16px;' },
      waveOverlay('rgba(13, 148, 136, 0.04)'),
      el(
        'header',
        { className: 'kpi-head', style: 'flex-wrap: wrap;' },
        el('h3', { className: 'section-title', textContent: 'Insights & Charts' }),
        el('div', { className: 'pill-row' }, chartsTabBtn, advisorTabBtn)
      ),
      chartsPanel,
      advisorPanel
    );

    return {
      node: wrapper,
      categoryCanvas: chartsObj.categoryCanvas,
      byCategory: chartsObj.byCategory,
      dailyCanvas: chartsObj.dailyCanvas,
      dailySeries: chartsObj.dailySeries,
      paceCanvas: analyticsObj.paceCanvas,
      cumulativeSeries: analyticsObj.cumulativeSeries,
    };
  }

  function mountCharts(categoryCanvas, byCategory, dailyCanvas, dailySeries, paceCanvas, cumulativeSeries) {
    if (typeof window.Chart !== 'function') return;
    const { formatCents, getCurrencySymbol } = window.LedgerUtils;

    if (categoryCanvas && byCategory.length > 0) {
      categoryChart = new window.Chart(categoryCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: byCategory.map((item) => item.category),
          datasets: [{
            data: byCategory.map((item) => item.total_cents),
            backgroundColor: byCategory.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]),
            borderColor: '#FFFFFF',
            borderWidth: 2,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '72%',
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => ` ${c.label}: ${formatCents(Number(c.raw || 0))}`,
              },
            },
          },
        },
      });
    }

    if (dailyCanvas && dailySeries.length > 0) {
      dailyChart = new window.Chart(dailyCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: dailySeries.map((item) => item.date.slice(5)),
          datasets: [{
            label: 'Daily Spending',
            data: dailySeries.map((item) => item.total_cents / 100),
            backgroundColor: '#0B4F46',
            borderRadius: 6,
            maxBarThickness: 28,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => ` ${formatCents(dailySeries[c.dataIndex]?.total_cents || 0)}`,
              },
            },
          },
          scales: {
            x: { border: { display: false }, grid: { display: false }, ticks: { color: '#3A504C' } },
            y: {
              beginAtZero: true,
              border: { display: false },
              grid: { color: '#E6EFEC' },
              ticks: {
                color: '#3A504C',
                callback: (v) => `${getCurrencySymbol()}${v}`,
              },
            },
          },
        },
      });
    }

    if (paceCanvas && cumulativeSeries && cumulativeSeries.length > 0) {
      const hasPace = cumulativeSeries.some((p) => p.pace_cents !== null);
      const datasets = [
        {
          label: 'Cumulative Spend',
          data: cumulativeSeries.map((p) => p.cumulative_cents / 100),
          borderColor: '#0B4F46',
          backgroundColor: 'rgba(13, 148, 136, 0.14)',
          fill: true,
          tension: 0.25,
          borderWidth: 2.5,
          pointRadius: 2,
        },
      ];
      if (hasPace) {
        datasets.push({
          label: 'Ideal Budget Pace',
          data: cumulativeSeries.map((p) => p.pace_cents / 100),
          borderColor: '#D97706',
          borderDash: [5, 5],
          fill: false,
          tension: 0,
          borderWidth: 2,
          pointRadius: 0,
        });
      }
      paceChart = new window.Chart(paceCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: cumulativeSeries.map((p) => p.date.slice(5)),
          datasets,
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom', labels: { boxWidth: 12, color: '#3A504C' } },
            tooltip: {
              callbacks: {
                label: (c) => ` ${c.dataset.label}: ${formatCents(Math.round((c.raw || 0) * 100))}`,
              },
            },
          },
          scales: {
            x: { border: { display: false }, grid: { display: false }, ticks: { color: '#3A504C', maxTicksLimit: 8 } },
            y: {
              beginAtZero: true,
              border: { display: false },
              grid: { color: '#E6EFEC' },
              ticks: { color: '#3A504C', callback: (v) => `${getCurrencySymbol()}${v}` },
            },
          },
        },
      });
    }
  }

  window.LedgerPersonalCharts = {
    destroyCharts,
    buildInsightsAndChartsCard,
    mountCharts,
  };
})();
