(function () {
  window.LedgerViews = window.LedgerViews || {};

  const EXPENSE_CATEGORIES = [
    'Food & Dining',
    'Coffee & Snacks',
    'Groceries',
    'Transport',
    'Textbooks & Study',
    'Rent & Utilities',
    'Entertainment',
    'Health',
    'Other',
  ];

  const CATEGORY_ICONS = {
    'Food & Dining': 'restaurant',
    'Coffee & Snacks': 'local_cafe',
    Groceries: 'shopping_bag',
    Transport: 'directions_bus',
    'Textbooks & Study': 'menu_book',
    'Rent & Utilities': 'home',
    Entertainment: 'movie',
    Health: 'favorite',
    Other: 'receipt_long',
  };

  const CHART_PALETTE = [
    '#0F766E',
    '#D97706',
    '#0284C7',
    '#466460',
    '#7E22CE',
    '#27847C',
  ];

  let categoryChart = null;
  let dailyChart = null;
  let activeRenderToken = 0;

  function destroyCharts() {
    if (categoryChart) {
      categoryChart.destroy();
      categoryChart = null;
    }
    if (dailyChart) {
      dailyChart.destroy();
      dailyChart = null;
    }
  }

  function makeIcon(name, className = '') {
    const { el } = window.LedgerUtils;
    const span = el('span', {
      className: `material-symbols-outlined ${className}`.trim(),
      textContent: name,
    });
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  function formatMonthLabel(monthStr) {
    if (typeof monthStr !== 'string' || !/^\d{4}-\d{2}$/.test(monthStr)) {
      return monthStr || '';
    }
    const [year, month] = monthStr.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, 1));
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  function formatDateLabel(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return dateStr || '';
    }
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  function formatShortDay(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return dateStr || '';
    }
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  function parseAmountCents(rawValue, options = {}) {
    try {
      const cents = window.LedgerUtils.parseDollarsToCents(rawValue, options);
      if (!Number.isInteger(cents)) {
        return { cents: null, error: 'Please enter a valid dollar amount (e.g. 12.50).' };
      }
      if (!options.allowZero && cents <= 0) {
        return { cents: null, error: 'Amount must be greater than $0.00.' };
      }
      if (options.allowZero && cents < 0) {
        return { cents: null, error: 'Amount cannot be negative.' };
      }
      return { cents, error: null };
    } catch (err) {
      return { cents: null, error: err.message || 'Please enter a valid dollar amount.' };
    }
  }

  function isAuthError(err) {
    if (!err) return false;
    if (err.status === 401) return true;
    return /authentication required|unauthorized|session expired|not authenticated/i.test(
      err.message || ''
    );
  }

  function createHeaderLink(label, onClick) {
    const { el } = window.LedgerUtils;
    const btn = el('button', {
      type: 'button',
      className: 'link-action',
      textContent: label,
    });
    btn.addEventListener('click', onClick);
    return btn;
  }

  function openQuickAddExpenseDialog(ctx) {
    const { el, getTodayDate, announce, openDialog, closeDialog } = window.LedgerUtils;
    const api = window.LedgerApi;

    const errorBox = el('div', { className: 'alert alert-error hidden' });
    errorBox.setAttribute('role', 'alert');

    const amountInput = el('input', {
      id: 'overview-expense-amount',
      name: 'amount',
      type: 'text',
      placeholder: '12.50',
      className: 'tabular-nums',
      required: true,
    });
    amountInput.setAttribute('inputmode', 'decimal');
    const amountLabel = el('label', { textContent: 'Amount ($)' });
    amountLabel.htmlFor = 'overview-expense-amount';
    const amountField = el('div', { className: 'field' }, amountLabel, amountInput);

    const categorySelect = el('select', {
      id: 'overview-expense-category',
      name: 'category',
      required: true,
    });
    for (const cat of EXPENSE_CATEGORIES) {
      categorySelect.appendChild(el('option', { value: cat, textContent: cat }));
    }
    const categoryLabel = el('label', { textContent: 'Category' });
    categoryLabel.htmlFor = 'overview-expense-category';
    const categoryField = el('div', { className: 'field' }, categoryLabel, categorySelect);

    const dateInput = el('input', {
      id: 'overview-expense-date',
      name: 'expense_date',
      type: 'date',
      value: getTodayDate(),
      required: true,
    });
    const dateLabel = el('label', { textContent: 'Date' });
    dateLabel.htmlFor = 'overview-expense-date';
    const dateField = el('div', { className: 'field' }, dateLabel, dateInput);

    const noteInput = el('input', {
      id: 'overview-expense-note',
      name: 'note',
      type: 'text',
      placeholder: 'e.g. Campus cafe lunch',
    });
    const noteLabel = el('label', { textContent: 'Note (Optional)' });
    noteLabel.htmlFor = 'overview-expense-note';
    const noteField = el('div', { className: 'field' }, noteLabel, noteInput);

    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      textContent: 'Cancel',
    });
    cancelBtn.addEventListener('click', () => closeDialog());

    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary',
      textContent: 'Save Expense',
    });

    const actions = el('div', {}, cancelBtn, submitBtn);
    actions.style.display = 'flex';
    actions.style.justifyContent = 'flex-end';
    actions.style.gap = '10px';
    actions.style.marginTop = '4px';

    const form = el(
      'form',
      { className: 'form-stack' },
      errorBox,
      amountField,
      categoryField,
      dateField,
      noteField,
      actions
    );
    form.setAttribute('novalidate', 'true');

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.classList.add('hidden');
      errorBox.textContent = '';

      const { cents, error } = parseAmountCents(amountInput.value, { allowZero: false });
      if (error) {
        errorBox.textContent = error;
        errorBox.classList.remove('hidden');
        amountInput.focus();
        return;
      }

      const category = categorySelect.value.trim();
      const expenseDate = dateInput.value.trim();
      if (!category) {
        errorBox.textContent = 'Please select a category.';
        errorBox.classList.remove('hidden');
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
        errorBox.textContent = 'Please select a valid date.';
        errorBox.classList.remove('hidden');
        dateInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';

      try {
        await api.createExpense({
          amount_cents: cents,
          category,
          expense_date: expenseDate,
          note: noteInput.value.trim(),
        });
        closeDialog();
        announce('Personal expense added.', 'success');
        if (ctx && typeof ctx.refreshAll === 'function') {
          await ctx.refreshAll();
        }
      } catch (err) {
        if (isAuthError(err)) {
          closeDialog();
          if (ctx && typeof ctx.refreshAll === 'function') {
            await ctx.refreshAll();
          }
          return;
        }
        errorBox.textContent = err.message || 'Could not save expense.';
        errorBox.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Expense';
      }
    });

    openDialog('Add Expense', form);
    amountInput.focus();
  }

  function buildBudgetCard(budget, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const spentCents = Number(budget.spent_cents || 0);
    const limitCents = hasLimit ? Number(budget.limit_cents) : null;
    const percentUsed = Number(budget.percentUsed || 0);
    const warningState = budget.warningState || 'none';

    const headerRow = el(
      'header',
      { className: 'kpi-head' },
      el('h3', { className: 'kpi-title', textContent: 'Monthly Budget' }),
      createHeaderLink(hasLimit ? 'Manage' : 'Set budget', () => ctx.navigate('personal'))
    );

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.appendChild(document.createTextNode(formatCents(spentCents)));
    kpiLine.appendChild(
      el('span', {
        className: 'kpi-sub',
        textContent: hasLimit ? ` / ${formatCents(limitCents)}` : ' spent · no limit set',
      })
    );

    const top = el('div', { className: 'kpi-card-top' }, headerRow, kpiLine);
    const card = el('article', { className: 'card kpi-card' }, top);

    if (hasLimit) {
      const track = el('div', { className: 'progress-track' });
      const fill = el('div', { className: 'progress-fill' });
      fill.style.width = `${Math.min(100, Math.max(0, percentUsed))}%`;
      if (warningState === 'over_limit') {
        fill.classList.add('is-over', 'over');
      } else if (warningState === 'near_limit') {
        fill.classList.add('is-warning', 'warning');
      }
      track.appendChild(fill);
      top.appendChild(track);

      const remaining = limitCents - spentCents;
      const metaText =
        remaining >= 0
          ? `${percentUsed}% used · ${formatCents(remaining)} remaining`
          : `${percentUsed}% used · ${formatCents(Math.abs(remaining))} over limit`;
      const meta = el('p', { className: 'muted tabular-nums', textContent: metaText });
      meta.style.margin = '0';
      meta.style.fontSize = '0.75rem';
      top.appendChild(meta);

      if (warningState === 'over_limit') {
        card.appendChild(
          el(
            'div',
            { className: 'alert alert-error alert-compact' },
            makeIcon('error'),
            el('span', { textContent: `Budget exceeded (${percentUsed}% used)` })
          )
        );
      } else if (warningState === 'near_limit') {
        card.appendChild(
          el(
            'div',
            { className: 'alert alert-warning alert-compact' },
            makeIcon('warning'),
            el('span', { textContent: `Approaching monthly limit (${percentUsed}%)` })
          )
        );
      }
    } else {
      const hint = el('p', {
        className: 'muted',
        textContent: 'Set a monthly limit to enable 80% and 100% alerts.',
      });
      hint.style.margin = '0';
      hint.style.fontSize = '0.8125rem';
      top.appendChild(hint);
    }

    return card;
  }

  function buildGroupNetCard(settlementsSummary, ctx) {
    const { el, formatSignedCents } = window.LedgerUtils;
    const netCents = Number(settlementsSummary?.totalNetCents || 0);
    const groups = Array.isArray(settlementsSummary?.groups) ? settlementsSummary.groups : [];

    const headerRow = el(
      'header',
      { className: 'kpi-head' },
      el('h3', { className: 'kpi-title', textContent: 'Group Net Balance' }),
      createHeaderLink('Groups', () => ctx.navigate('groups'))
    );

    let netText = '$0.00 All settled';
    let netClass = 'kpi tabular-nums';
    if (netCents > 0) {
      netText = `${formatSignedCents(netCents)} owed to you`;
      netClass = 'kpi tabular-nums text-positive';
    } else if (netCents < 0) {
      netText = `${formatSignedCents(netCents)} you owe`;
      netClass = 'kpi tabular-nums text-negative';
    }

    const kpiLine = el('p', { className: netClass, textContent: netText });
    const subText =
      groups.length > 0
        ? `Across ${groups.length} active ${groups.length === 1 ? 'group' : 'groups'}`
        : 'No shared groups yet';
    const sub = el('p', { className: 'muted', textContent: subText });
    sub.style.margin = '0';

    const top = el('div', { className: 'kpi-card-top' }, headerRow, kpiLine, sub);
    const card = el('article', { className: 'card kpi-card' }, top);

    if (groups.length > 0) {
      const topGroup = groups.find((g) => g.netCents !== 0) || groups[0];
      const gNet = Number(topGroup.netCents || 0);
      const valClass =
        gNet > 0
          ? 'tabular-nums text-positive'
          : gNet < 0
            ? 'tabular-nums text-negative'
            : 'tabular-nums muted';
      const valEl = el('span', {
        className: valClass,
        textContent: gNet === 0 ? '$0.00' : formatSignedCents(gNet),
      });
      valEl.style.fontWeight = '600';
      valEl.style.fontSize = '0.75rem';

      const nameEl = el('span', { className: 'muted', textContent: topGroup.groupName });
      nameEl.style.fontSize = '0.75rem';
      card.appendChild(el('div', { className: 'sub-tile' }, nameEl, valEl));
    }

    return card;
  }

  function buildLoansCard(loansData, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const summary = loansData?.summary || {};
    const activeCount = Number(summary.activeCount || 0);
    const overdueCount = Number(summary.overdueCount || 0);
    const lentCents = Number(summary.totalLentPendingCents || 0);
    const borrowedCents = Number(summary.totalBorrowedPendingCents || 0);

    const headerRow = el(
      'header',
      { className: 'kpi-head' },
      el('h3', { className: 'kpi-title', textContent: 'Informal Loans' }),
      createHeaderLink('Loans', () => ctx.navigate('loans'))
    );

    const kpiRow = el('div', {});
    kpiRow.style.display = 'flex';
    kpiRow.style.alignItems = 'center';
    kpiRow.style.flexWrap = 'wrap';
    kpiRow.style.gap = '10px';
    kpiRow.appendChild(
      el('span', {
        className: 'kpi tabular-nums',
        textContent: `${activeCount} active`,
      })
    );
    if (overdueCount > 0) {
      kpiRow.appendChild(
        el('span', {
          className: 'badge badge-overdue tabular-nums',
          textContent: `${overdueCount} overdue`,
        })
      );
    }

    const top = el('div', { className: 'kpi-card-top' }, headerRow, kpiRow);

    const lentTile = el(
      'div',
      { className: 'sub-tile-stack' },
      el('p', { className: 'sub-tile-label', textContent: 'Pending lent' }),
      el('p', {
        className: `sub-tile-val tabular-nums ${lentCents > 0 ? 'text-positive' : ''}`.trim(),
        textContent: formatCents(lentCents),
      })
    );

    const borrowedTile = el(
      'div',
      { className: 'sub-tile-stack' },
      el('p', { className: 'sub-tile-label', textContent: 'Pending borrowed' }),
      el('p', {
        className: `sub-tile-val tabular-nums ${borrowedCents > 0 ? 'text-negative' : ''}`.trim(),
        textContent: formatCents(borrowedCents),
      })
    );

    const tiles = el('div', { className: 'sub-tile-grid' }, lentTile, borrowedTile);
    return el('article', { className: 'card kpi-card' }, top, tiles);
  }

  function buildEmptyState(titleText, subtitleText) {
    const { el } = window.LedgerUtils;
    const titleEl = el('p', { textContent: titleText });
    titleEl.style.margin = '0 0 4px 0';
    titleEl.style.fontWeight = '600';

    const subEl = subtitleText ? el('p', { className: 'muted', textContent: subtitleText }) : null;
    if (subEl) {
      subEl.style.margin = '0';
      subEl.style.fontSize = '0.875rem';
    }
    return el('div', { className: 'empty-state' }, titleEl, subEl);
  }

  function buildCategoryChartCard(summary, month) {
    const { el, formatCents } = window.LedgerUtils;
    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const totalCents = Number(summary?.total_cents || 0);

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '20px';

    const titleWrap = el(
      'div',
      {},
      el('h3', { className: 'section-title', textContent: 'Spending by Category' }),
      el('p', {
        className: 'muted',
        textContent: `${formatMonthLabel(month)} breakdown`,
        style: 'margin: 2px 0 0 0; font-size: 0.75rem;',
      })
    );
    const totalLabel = el('span', {
      className: 'tabular-nums',
      textContent: formatCents(totalCents),
    });
    totalLabel.style.fontFamily = 'var(--font-headline)';
    totalLabel.style.fontSize = '1rem';
    totalLabel.style.fontWeight = '600';

    const header = el('header', { className: 'kpi-head' }, titleWrap, totalLabel);
    card.appendChild(header);

    if (byCategory.length === 0) {
      card.appendChild(
        buildEmptyState(
          'No expenses logged yet',
          'Add a personal expense to see your spending breakdown.'
        )
      );
      return { card, canvas: null, items: [] };
    }

    const chartBox = el('div', { className: 'chart-box-doughnut' });
    const canvas = el('canvas');
    canvas.setAttribute('aria-label', 'Doughnut chart showing personal spending by category');
    chartBox.appendChild(canvas);
    chartBox.appendChild(
      el(
        'div',
        { className: 'doughnut-center' },
        el('span', { className: 'doughnut-center-val tabular-nums', textContent: formatCents(totalCents) }),
        el('span', { className: 'doughnut-center-label', textContent: 'Total' })
      )
    );

    const list = el('ul', { className: 'ledger-divide' });
    list.style.listStyle = 'none';
    list.style.padding = '0';
    list.style.margin = '0';

    byCategory.forEach((item, index) => {
      const color = CHART_PALETTE[index % CHART_PALETTE.length];
      const pct = totalCents > 0 ? Math.round((item.total_cents / totalCents) * 100) : 0;

      const dot = el('span');
      dot.style.display = 'inline-block';
      dot.style.width = '10px';
      dot.style.height = '10px';
      dot.style.borderRadius = '999px';
      dot.style.backgroundColor = color;
      dot.style.flexShrink = '0';

      const left = el('span', {}, dot, el('span', { textContent: item.category }));
      left.style.display = 'inline-flex';
      left.style.alignItems = 'center';
      left.style.gap = '10px';
      left.style.fontSize = '0.875rem';

      const amtSpan = el('span', {
        className: 'tabular-nums',
        textContent: formatCents(item.total_cents),
      });
      amtSpan.style.fontWeight = '600';
      amtSpan.style.fontSize = '0.875rem';

      const pctSpan = el('span', {
        className: 'muted tabular-nums',
        textContent: `${pct}%`,
      });
      pctSpan.style.fontSize = '0.75rem';
      pctSpan.style.minWidth = '32px';
      pctSpan.style.textAlign = 'right';

      const right = el('span', {}, amtSpan, pctSpan);
      right.style.display = 'inline-flex';
      right.style.alignItems = 'center';
      right.style.gap = '10px';

      const row = el('li', {}, left, right);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '8px';
      row.style.padding = '8px 0';
      list.appendChild(row);
    });

    card.appendChild(el('div', { className: 'chart-split' }, chartBox, list));
    return { card, canvas, items: byCategory };
  }

  function buildDailyChartCard(summary, month) {
    const { el } = window.LedgerUtils;
    const dailySeries = Array.isArray(summary?.dailySeries) ? summary.dailySeries : [];

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '20px';

    const titleWrap = el(
      'div',
      {},
      el('h3', { className: 'section-title', textContent: 'Daily Spending' }),
      el('p', {
        className: 'muted',
        textContent: formatMonthLabel(month),
        style: 'margin: 2px 0 0 0; font-size: 0.75rem;',
      })
    );

    const header = el('header', { className: 'kpi-head' }, titleWrap);
    if (dailySeries.length > 0) {
      header.appendChild(
        el('span', {
          className: 'badge badge-neutral tabular-nums',
          textContent: `${dailySeries.length} active ${dailySeries.length === 1 ? 'day' : 'days'}`,
        })
      );
    }
    card.appendChild(header);

    if (dailySeries.length === 0) {
      card.appendChild(
        buildEmptyState(
          'No daily spending yet',
          'Daily totals will appear once you record an expense.'
        )
      );
      return { card, canvas: null, items: [] };
    }

    const chartBox = el('div', { className: 'chart-box' });
    const canvas = el('canvas');
    canvas.setAttribute('aria-label', 'Bar chart showing daily personal spending this month');
    chartBox.appendChild(canvas);
    card.appendChild(chartBox);

    return { card, canvas, items: dailySeries };
  }

  function mountCharts(categoryCanvas, byCategory, dailyCanvas, dailySeries) {
    if (typeof window.Chart !== 'function') {
      return;
    }

    const { formatCents } = window.LedgerUtils;

    if (categoryCanvas && byCategory.length > 0) {
      const colors = byCategory.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]);
      categoryChart = new window.Chart(categoryCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: byCategory.map((item) => item.category),
          datasets: [
            {
              data: byCategory.map((item) => item.total_cents),
              backgroundColor: colors,
              borderColor: '#FFFFFF',
              borderWidth: 2,
              hoverOffset: 3,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '72%',
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label(context) {
                  return ` ${context.label}: ${formatCents(Number(context.raw || 0))}`;
                },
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
          labels: dailySeries.map((item) => formatShortDay(item.date)),
          datasets: [
            {
              label: 'Daily Spending',
              data: dailySeries.map((item) => item.total_cents / 100),
              backgroundColor: '#005C55',
              borderRadius: 4,
              maxBarThickness: 28,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label(context) {
                  const item = dailySeries[context.dataIndex];
                  return ` ${formatCents(item ? item.total_cents : 0)}`;
                },
              },
            },
          },
          scales: {
            x: {
              border: { display: false },
              grid: { display: false },
              ticks: { color: '#3E4947' },
            },
            y: {
              beginAtZero: true,
              border: { display: false },
              grid: { color: '#EBEFED' },
              ticks: {
                color: '#3E4947',
                callback(value) {
                  return `$${value}`;
                },
              },
            },
          },
        },
      });
    }
  }

  function buildRecentSpendingSection(expenses, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const recent = Array.isArray(expenses) ? expenses.slice(0, 5) : [];

    const card = el('section', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '12px';

    const header = el(
      'header',
      { className: 'kpi-head' },
      el('h3', { className: 'section-title', textContent: 'Recent Spending' }),
      createHeaderLink('View all', () => ctx.navigate('personal'))
    );
    card.appendChild(header);

    if (recent.length === 0) {
      card.appendChild(
        buildEmptyState(
          'No recent personal expenses',
          'Use "+ Add Expense" above to log your first purchase.'
        )
      );
      return card;
    }

    const list = el('div', { className: 'ledger-divide' });
    recent.forEach((expense) => {
      const hasNote = expense.note && expense.note.trim();
      const titleText = hasNote ? expense.note.trim() : expense.category;
      const metaText = hasNote
        ? `${expense.category} · ${formatDateLabel(expense.expense_date)}`
        : formatDateLabel(expense.expense_date);

      const iconTile = el(
        'span',
        { className: 'icon-tile' },
        makeIcon(CATEGORY_ICONS[expense.category] || 'receipt_long')
      );

      const titleEl = el('p', { textContent: titleText });
      titleEl.style.margin = '0';
      titleEl.style.fontWeight = '600';
      titleEl.style.fontSize = '0.9375rem';

      const metaEl = el('p', { className: 'muted', textContent: metaText });
      metaEl.style.margin = '0';
      metaEl.style.fontSize = '0.75rem';

      const leftGroup = el('div', {}, iconTile, el('div', {}, titleEl, metaEl));
      leftGroup.style.display = 'flex';
      leftGroup.style.alignItems = 'center';
      leftGroup.style.gap = '12px';
      leftGroup.style.minWidth = '0';

      const amountEl = el('span', {
        className: 'tabular-nums',
        textContent: formatCents(expense.amount_cents),
      });
      amountEl.style.fontFamily = 'var(--font-headline)';
      amountEl.style.fontWeight = '600';
      amountEl.style.fontSize = '1rem';

      const row = el('div', {}, leftGroup, amountEl);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '12px';
      row.style.padding = '12px 0';
      list.appendChild(row);
    });

    card.appendChild(list);
    return card;
  }

  async function render(containerEl, ctx) {
    const token = ++activeRenderToken;
    destroyCharts();

    const { el, getCurrentMonth } = window.LedgerUtils;
    const api = window.LedgerApi;
    const month = (ctx && ctx.state && ctx.state.selectedMonth) || getCurrentMonth();

    containerEl.replaceChildren(
      el('div', { className: 'card muted', textContent: 'Loading overview...' })
    );

    try {
      const [budget, summary, settlementsSummary, loansData, expensesData] = await Promise.all([
        api.getBudget(month),
        api.getExpenseSummary(month),
        api.getSettlementsSummary(),
        api.getLoans(),
        api.getExpenses(month),
      ]);

      if (token !== activeRenderToken || !containerEl.isConnected) {
        return;
      }

      const userName = ctx && ctx.user && ctx.user.name ? ctx.user.name : 'Student';
      const heading = el('h2', { textContent: `Welcome back, ${userName}` });
      heading.setAttribute('tabindex', '-1');
      const subtitle = el('p', {
        className: 'muted',
        textContent: formatMonthLabel(month),
      });
      subtitle.style.margin = '2px 0 0 0';

      const addExpenseBtn = el(
        'button',
        { type: 'button', className: 'btn btn-primary' },
        makeIcon('add'),
        el('span', { textContent: 'Add Expense' })
      );
      addExpenseBtn.addEventListener('click', () => openQuickAddExpenseDialog(ctx));

      const topBar = el(
        'div',
        { className: 'dashboard-header' },
        el('div', {}, heading, subtitle),
        addExpenseBtn
      );

      const kpiGrid = el(
        'div',
        { className: 'kpi-grid-3' },
        buildBudgetCard(budget, ctx),
        buildGroupNetCard(settlementsSummary, ctx),
        buildLoansCard(loansData, ctx)
      );

      const categoryCardObj = buildCategoryChartCard(summary, month);
      const dailyCardObj = buildDailyChartCard(summary, month);
      const chartsGrid = el('div', { className: 'grid-2' }, categoryCardObj.card, dailyCardObj.card);

      const recentSection = buildRecentSpendingSection(expensesData?.expenses, ctx);

      const stack = el('div', {}, topBar, kpiGrid, chartsGrid, recentSection);
      stack.style.display = 'flex';
      stack.style.flexDirection = 'column';
      stack.style.gap = '24px';

      containerEl.replaceChildren(stack);

      mountCharts(
        categoryCardObj.canvas,
        categoryCardObj.items,
        dailyCardObj.canvas,
        dailyCardObj.items
      );
    } catch (err) {
      if (token !== activeRenderToken) {
        return;
      }
      if (isAuthError(err)) {
        throw err;
      }

      const retryBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: 'Try again',
      });
      retryBtn.addEventListener('click', () => render(containerEl, ctx));

      const errCard = el(
        'div',
        { className: 'card' },
        el('div', {
          className: 'alert alert-error',
          textContent: err.message || 'Failed to load dashboard overview.',
        }),
        retryBtn
      );
      containerEl.replaceChildren(errCard);
    }
  }

  window.LedgerViews.overview = { render };
})();
