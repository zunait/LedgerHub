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

  const CHART_PALETTE = [
    '#1E293B',
    '#2563EB',
    '#059669',
    '#D97706',
    '#64748B',
    '#94A3B8',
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
    btn.style.background = 'none';
    btn.style.border = 'none';
    btn.style.padding = '2px 0';
    btn.style.color = 'var(--accent-primary, #2563EB)';
    btn.style.font = 'inherit';
    btn.style.fontSize = '0.8125rem';
    btn.style.fontWeight = '500';
    btn.style.cursor = 'pointer';
    btn.style.whiteSpace = 'nowrap';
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
      placeholder: 'Optional note (e.g. Campus coffee)',
    });
    const noteLabel = el('label', { textContent: 'Note (optional)' });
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
    actions.style.marginTop = '6px';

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

    openDialog('Add Personal Expense', form);
    amountInput.focus();
  }

  function buildBudgetCell(budget, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const spentCents = Number(budget.spent_cents || 0);
    const limitCents = hasLimit ? Number(budget.limit_cents) : null;
    const percentUsed = Number(budget.percentUsed || 0);
    const warningState = budget.warningState || 'none';

    const label = el('span', { textContent: 'Monthly Budget' });
    label.style.fontSize = '0.8125rem';
    label.style.fontWeight = '600';
    label.style.color = 'var(--text-secondary, #475569)';

    const headerRow = el(
      'div',
      {},
      label,
      createHeaderLink(hasLimit ? 'Manage →' : 'Set budget →', () => ctx.navigate('personal'))
    );
    headerRow.style.display = 'flex';
    headerRow.style.justifyContent = 'space-between';
    headerRow.style.alignItems = 'center';
    headerRow.style.gap = '8px';

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.style.margin = '0';
    kpiLine.appendChild(document.createTextNode(formatCents(spentCents)));
    kpiLine.appendChild(
      el('span', {
        className: 'kpi-sub',
        textContent: hasLimit ? ` / ${formatCents(limitCents)}` : ' spent, no limit set',
      })
    );

    const cell = el('section', { className: 'kpi-cell' }, headerRow, kpiLine);
    cell.style.padding = '20px 24px';
    cell.style.display = 'flex';
    cell.style.flexDirection = 'column';
    cell.style.gap = '10px';

    if (hasLimit) {
      const track = el('div', { className: 'progress-track' });
      track.style.width = '100%';
      track.style.height = '6px';
      track.style.borderRadius = '999px';
      track.style.backgroundColor = 'var(--bg-muted, #F1F5F9)';
      track.style.overflow = 'hidden';

      const fill = el('div', { className: 'progress-fill' });
      fill.style.height = '100%';
      fill.style.width = `${Math.min(100, Math.max(0, percentUsed))}%`;
      fill.style.borderRadius = '999px';
      fill.style.transition = 'width 200ms ease';

      if (warningState === 'over_limit') {
        fill.classList.add('is-over', 'over');
        fill.style.backgroundColor = 'var(--negative, #DC2626)';
      } else if (warningState === 'near_limit') {
        fill.classList.add('is-warning', 'warning');
        fill.style.backgroundColor = 'var(--warning, #D97706)';
      } else {
        fill.style.backgroundColor = 'var(--accent-primary, #2563EB)';
      }

      track.appendChild(fill);
      cell.appendChild(track);

      const remaining = limitCents - spentCents;
      const metaText =
        remaining >= 0
          ? `${percentUsed}% used, ${formatCents(remaining)} remaining`
          : `${formatCents(Math.abs(remaining))} over your ${formatCents(limitCents)} limit`;
      const meta = el('p', { className: 'muted tabular-nums', textContent: metaText });
      meta.style.margin = '0';
      meta.style.fontSize = '0.8125rem';
      if (warningState === 'over_limit') {
        meta.style.color = 'var(--negative, #DC2626)';
        meta.style.fontWeight = '500';
      } else if (warningState === 'near_limit') {
        meta.style.color = 'var(--warning, #D97706)';
        meta.style.fontWeight = '500';
      }
      cell.appendChild(meta);
    } else {
      const hint = el('p', {
        className: 'muted',
        textContent: 'Set a limit to get 80% and 100% spending alerts.',
      });
      hint.style.margin = '0';
      hint.style.fontSize = '0.8125rem';
      cell.appendChild(hint);
    }

    return cell;
  }

  function buildGroupNetCell(settlementsSummary, ctx) {
    const { el, formatSignedCents } = window.LedgerUtils;
    const netCents = Number(settlementsSummary?.totalNetCents || 0);
    const groups = Array.isArray(settlementsSummary?.groups) ? settlementsSummary.groups : [];

    const label = el('span', { textContent: 'Group Net Balance' });
    label.style.fontSize = '0.8125rem';
    label.style.fontWeight = '600';
    label.style.color = 'var(--text-secondary, #475569)';

    const headerRow = el(
      'div',
      {},
      label,
      createHeaderLink('Groups →', () => ctx.navigate('groups'))
    );
    headerRow.style.display = 'flex';
    headerRow.style.justifyContent = 'space-between';
    headerRow.style.alignItems = 'center';
    headerRow.style.gap = '8px';

    let displayText = '$0.00';
    let stateLabel = 'All settled';
    let colorVar = 'var(--text-primary, #0F172A)';

    if (netCents > 0) {
      displayText = formatSignedCents(netCents);
      stateLabel = 'owed to you';
      colorVar = 'var(--positive, #059669)';
    } else if (netCents < 0) {
      displayText = formatSignedCents(netCents);
      stateLabel = 'you owe';
      colorVar = 'var(--negative, #DC2626)';
    }

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.style.margin = '0';
    const amountSpan = el('span', { textContent: displayText });
    amountSpan.style.color = colorVar;
    kpiLine.appendChild(amountSpan);
    kpiLine.appendChild(el('span', { className: 'kpi-sub', textContent: ` ${stateLabel}` }));

    const subText =
      groups.length > 0
        ? `Across ${groups.length} active ${groups.length === 1 ? 'group' : 'groups'}`
        : 'No shared groups yet';
    const sub = el('p', { className: 'muted', textContent: subText });
    sub.style.margin = '0';
    sub.style.fontSize = '0.8125rem';

    const cell = el('section', { className: 'kpi-cell' }, headerRow, kpiLine, sub);
    cell.style.padding = '20px 24px';
    cell.style.display = 'flex';
    cell.style.flexDirection = 'column';
    cell.style.gap = '10px';
    return cell;
  }

  function buildLoansCell(loansData, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const summary = loansData?.summary || {};
    const activeCount = Number(summary.activeCount || 0);
    const overdueCount = Number(summary.overdueCount || 0);
    const lentCents = Number(summary.totalLentPendingCents || 0);
    const borrowedCents = Number(summary.totalBorrowedPendingCents || 0);

    const label = el('span', { textContent: 'Informal Loans' });
    label.style.fontSize = '0.8125rem';
    label.style.fontWeight = '600';
    label.style.color = 'var(--text-secondary, #475569)';

    const headerRow = el(
      'div',
      {},
      label,
      createHeaderLink('Loans →', () => ctx.navigate('loans'))
    );
    headerRow.style.display = 'flex';
    headerRow.style.justifyContent = 'space-between';
    headerRow.style.alignItems = 'center';
    headerRow.style.gap = '8px';

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.style.margin = '0';
    kpiLine.style.display = 'flex';
    kpiLine.style.alignItems = 'baseline';
    kpiLine.style.flexWrap = 'wrap';
    kpiLine.style.gap = '8px';
    kpiLine.appendChild(document.createTextNode(`${activeCount} active`));

    if (overdueCount > 0) {
      const dot = el('span', { className: 'status-dot' });
      dot.style.display = 'inline-block';
      dot.style.width = '6px';
      dot.style.height = '6px';
      dot.style.borderRadius = '999px';
      dot.style.backgroundColor = 'var(--negative, #DC2626)';

      const overdueTag = el(
        'span',
        { className: 'kpi-sub' },
        dot,
        el('span', { textContent: `${overdueCount} overdue` })
      );
      overdueTag.style.display = 'inline-flex';
      overdueTag.style.alignItems = 'center';
      overdueTag.style.gap = '5px';
      overdueTag.style.color = 'var(--negative, #DC2626)';
      overdueTag.style.fontWeight = '500';
      kpiLine.appendChild(overdueTag);
    }

    const totalsLine = el('p', { className: 'muted tabular-nums' });
    totalsLine.style.margin = '0';
    totalsLine.style.fontSize = '0.8125rem';

    const lentSpan = el('span', { textContent: `${formatCents(lentCents)} lent` });
    if (lentCents > 0) {
      lentSpan.style.color = 'var(--positive, #059669)';
      lentSpan.style.fontWeight = '500';
    }
    const borrowedSpan = el('span', { textContent: `${formatCents(borrowedCents)} borrowed` });
    if (borrowedCents > 0) {
      borrowedSpan.style.color = 'var(--negative, #DC2626)';
      borrowedSpan.style.fontWeight = '500';
    }

    totalsLine.appendChild(lentSpan);
    totalsLine.appendChild(document.createTextNode(', '));
    totalsLine.appendChild(borrowedSpan);

    const cell = el('section', { className: 'kpi-cell' }, headerRow, kpiLine, totalsLine);
    cell.style.padding = '20px 24px';
    cell.style.display = 'flex';
    cell.style.flexDirection = 'column';
    cell.style.gap = '10px';
    return cell;
  }

  function buildEmptyState(titleText, subtitleText) {
    const { el } = window.LedgerUtils;
    const titleEl = el('p', { textContent: titleText });
    titleEl.style.margin = '0 0 4px 0';
    titleEl.style.fontWeight = '500';
    titleEl.style.color = 'var(--text-primary, #0F172A)';

    const subEl = subtitleText ? el('p', { className: 'muted', textContent: subtitleText }) : null;
    if (subEl) {
      subEl.style.margin = '0';
      subEl.style.fontSize = '0.875rem';
    }

    const box = el('div', { className: 'empty-state' }, titleEl, subEl);
    box.style.padding = '28px 16px';
    box.style.textAlign = 'center';
    return box;
  }

  function buildCategoryChartCard(summary) {
    const { el, formatCents } = window.LedgerUtils;
    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const totalCents = Number(summary?.total_cents || 0);

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '16px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'baseline';
    const title = el('h3', { textContent: 'Spending by Category' });
    title.style.margin = '0';
    const totalLabel = el('span', {
      className: 'muted tabular-nums',
      textContent: formatCents(totalCents),
    });
    totalLabel.style.fontSize = '0.875rem';
    totalLabel.style.fontWeight = '600';
    header.appendChild(title);
    header.appendChild(totalLabel);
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

    const chartBox = el('div', { className: 'chart-box' });
    chartBox.style.position = 'relative';
    const canvas = el('canvas');
    canvas.setAttribute('aria-label', 'Doughnut chart showing personal spending by category');
    chartBox.appendChild(canvas);
    card.appendChild(chartBox);

    const list = el('ul');
    list.style.listStyle = 'none';
    list.style.padding = '0';
    list.style.margin = '0';

    byCategory.forEach((item, index) => {
      const color = CHART_PALETTE[index % CHART_PALETTE.length];
      const pct = totalCents > 0 ? Math.round((item.total_cents / totalCents) * 100) : 0;

      const dot = el('span');
      dot.style.display = 'inline-block';
      dot.style.width = '8px';
      dot.style.height = '8px';
      dot.style.borderRadius = '999px';
      dot.style.backgroundColor = color;
      dot.style.flexShrink = '0';

      const left = el('span', {}, dot, el('span', { textContent: item.category }));
      left.style.display = 'inline-flex';
      left.style.alignItems = 'center';
      left.style.gap = '8px';
      left.style.fontSize = '0.875rem';

      const right = el('span', {
        className: 'tabular-nums',
        textContent: `${formatCents(item.total_cents)} (${pct}%)`,
      });
      right.style.fontSize = '0.875rem';
      right.style.fontWeight = '500';
      right.style.color = 'var(--text-secondary, #475569)';

      const row = el('li', {}, left, right);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '8px';
      row.style.padding = '8px 0';
      if (index > 0) {
        row.style.borderTop = '1px solid #F1F5F9';
      }
      list.appendChild(row);
    });

    card.appendChild(list);
    return { card, canvas, items: byCategory };
  }

  function buildDailyChartCard(summary) {
    const { el } = window.LedgerUtils;
    const dailySeries = Array.isArray(summary?.dailySeries) ? summary.dailySeries : [];

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '16px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'baseline';
    const title = el('h3', { textContent: 'Daily Spending' });
    title.style.margin = '0';
    const subtitle = el('span', {
      className: 'muted',
      textContent:
        dailySeries.length > 0
          ? `${dailySeries.length} ${dailySeries.length === 1 ? 'day' : 'days'} with spending`
          : '',
    });
    subtitle.style.fontSize = '0.8125rem';
    header.appendChild(title);
    header.appendChild(subtitle);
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
    chartBox.style.position = 'relative';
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
          cutout: '74%',
          plugins: {
            legend: {
              display: false,
            },
            tooltip: {
              callbacks: {
                label(context) {
                  const rawCents = Number(context.raw || 0);
                  return ` ${context.label}: ${formatCents(rawCents)}`;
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
              backgroundColor: '#2563EB',
              borderRadius: 4,
              maxBarThickness: 24,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: false,
            },
            tooltip: {
              callbacks: {
                label(context) {
                  const item = dailySeries[context.dataIndex];
                  const cents = item ? item.total_cents : 0;
                  return ` ${formatCents(cents)}`;
                },
              },
            },
          },
          scales: {
            x: {
              border: {
                display: false,
              },
              grid: {
                display: false,
              },
              ticks: {
                color: '#64748B',
              },
            },
            y: {
              beginAtZero: true,
              border: {
                display: false,
              },
              grid: {
                color: '#F1F5F9',
              },
              ticks: {
                color: '#64748B',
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

    const wrapper = el('section', {});
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'column';
    wrapper.style.gap = '10px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.gap = '12px';

    const title = el('h3', { textContent: 'Recent Spending' });
    title.style.margin = '0';
    title.style.fontSize = '1rem';

    header.appendChild(title);
    header.appendChild(createHeaderLink('View all →', () => ctx.navigate('personal')));
    wrapper.appendChild(header);

    const ledger = el('div', { className: 'ledger-list' });

    if (recent.length === 0) {
      ledger.appendChild(
        buildEmptyState(
          'No recent personal expenses',
          'Use "+ Add Expense" above to log your first purchase.'
        )
      );
      wrapper.appendChild(ledger);
      return wrapper;
    }

    recent.forEach((expense, idx) => {
      const hasNote = expense.note && expense.note.trim();
      const titleText = hasNote ? expense.note.trim() : expense.category;

      const mainLine = el('div', { textContent: titleText });
      mainLine.style.fontWeight = '500';
      mainLine.style.color = 'var(--text-primary, #0F172A)';

      const metaText = hasNote
        ? `${expense.category}, ${formatDateLabel(expense.expense_date)}`
        : formatDateLabel(expense.expense_date);
      const metaLine = el('div', { className: 'muted', textContent: metaText });
      metaLine.style.fontSize = '0.8125rem';

      const leftCol = el('div', {}, mainLine, metaLine);
      leftCol.style.display = 'flex';
      leftCol.style.flexDirection = 'column';
      leftCol.style.gap = '2px';

      const amountEl = el('span', {
        className: 'tabular-nums',
        textContent: formatCents(expense.amount_cents),
      });
      amountEl.style.fontWeight = '600';
      amountEl.style.fontSize = '0.9375rem';
      amountEl.style.color = 'var(--text-primary, #0F172A)';

      const row = el('div', { className: 'ledger-row' }, leftCol, amountEl);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '12px';
      row.style.padding = '14px 20px';
      if (idx > 0) {
        row.style.borderTop = '1px solid #F1F5F9';
      }

      ledger.appendChild(row);
    });

    wrapper.appendChild(ledger);
    return wrapper;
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
      subtitle.style.margin = '4px 0 0 0';

      const titleBlock = el('div', {}, heading, subtitle);

      const addExpenseBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary',
        textContent: '+ Add Expense',
      });
      addExpenseBtn.addEventListener('click', () => openQuickAddExpenseDialog(ctx));

      const topBar = el('div', { className: 'dashboard-header' }, titleBlock, addExpenseBtn);
      topBar.style.display = 'flex';
      topBar.style.justifyContent = 'space-between';
      topBar.style.alignItems = 'center';
      topBar.style.flexWrap = 'wrap';
      topBar.style.gap = '14px';
      topBar.style.marginBottom = '0';

      const kpiStrip = el(
        'div',
        { className: 'kpi-strip' },
        buildBudgetCell(budget, ctx),
        buildGroupNetCell(settlementsSummary, ctx),
        buildLoansCell(loansData, ctx)
      );

      const categoryCardObj = buildCategoryChartCard(summary);
      const dailyCardObj = buildDailyChartCard(summary);

      const chartsGrid = el('div', { className: 'grid-cards' }, categoryCardObj.card, dailyCardObj.card);

      const recentSection = buildRecentSpendingSection(expensesData?.expenses, ctx);

      const stack = el('div', {}, topBar, kpiStrip, chartsGrid, recentSection);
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
