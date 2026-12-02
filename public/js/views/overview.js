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
    '#2563EB', // --accent-primary
    '#059669', // --positive
    '#D97706', // --warning
    '#DC2626', // --negative
    '#64748B', // muted slate
    '#94A3B8', // lighter slate
    '#3B82F6',
    '#10B981',
    '#475569',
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

  function buildBudgetCard(budget, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const spentCents = Number(budget.spent_cents || 0);
    const limitCents = hasLimit ? Number(budget.limit_cents) : null;
    const percentUsed = Number(budget.percentUsed || 0);
    const warningState = budget.warningState || 'none';

    const title = el('h3', { textContent: 'Monthly Budget' });

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.appendChild(document.createTextNode(formatCents(spentCents)));
    kpiLine.appendChild(
      el('span', {
        className: 'kpi-sub',
        textContent: hasLimit ? ` / ${formatCents(limitCents)}` : ' / No limit set',
      })
    );

    const card = el('article', { className: 'card' }, title, kpiLine);
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '10px';

    if (hasLimit) {
      const track = el('div', { className: 'progress-track' });
      track.style.width = '100%';
      track.style.height = '10px';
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
      card.appendChild(track);

      const remaining = limitCents - spentCents;
      const metaText =
        remaining >= 0
          ? `${percentUsed}% used · ${formatCents(remaining)} remaining`
          : `${percentUsed}% used · ${formatCents(Math.abs(remaining))} over limit`;
      const meta = el('p', { className: 'muted tabular-nums', textContent: metaText });
      meta.style.margin = '0';
      meta.style.fontSize = '0.875rem';
      card.appendChild(meta);

      if (warningState === 'near_limit' || warningState === 'over_limit') {
        const isOver = warningState === 'over_limit';
        const banner = el('div', {
          className: isOver ? 'alert alert-error' : 'alert alert-warning',
          textContent: isOver
            ? `Budget exceeded (${percentUsed}% used).`
            : `Approaching monthly limit (${percentUsed}% used).`,
        });
        banner.style.marginBottom = '0';
        if (!isOver) {
          banner.style.backgroundColor = 'var(--warning-bg, #FFFBEB)';
          banner.style.color = 'var(--warning, #D97706)';
          banner.style.border = '1px solid #FDE68A';
        }
        card.appendChild(banner);
      }
    } else {
      const hint = el('p', {
        className: 'muted',
        textContent: 'Set a monthly target to track spending warnings at 80% and 100%.',
      });
      hint.style.margin = '0';
      hint.style.fontSize = '0.875rem';
      card.appendChild(hint);
    }

    const actionLink = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: hasLimit ? 'Manage Budget' : 'Set Budget',
    });
    actionLink.style.alignSelf = 'flex-start';
    actionLink.style.marginTop = 'auto';
    actionLink.addEventListener('click', () => ctx.navigate('personal'));
    card.appendChild(actionLink);

    return card;
  }

  function buildGroupNetCard(settlementsSummary, ctx) {
    const { el, formatSignedCents } = window.LedgerUtils;
    const netCents = Number(settlementsSummary?.totalNetCents || 0);
    const groups = Array.isArray(settlementsSummary?.groups) ? settlementsSummary.groups : [];

    const title = el('h3', { textContent: 'Group Net Balance' });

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
    const amountSpan = el('span', { textContent: displayText });
    amountSpan.style.color = colorVar;
    kpiLine.appendChild(amountSpan);
    kpiLine.appendChild(el('span', { className: 'kpi-sub', textContent: ` ${stateLabel}` }));

    const subText =
      groups.length > 0
        ? `Across ${groups.length} active ${groups.length === 1 ? 'group' : 'groups'}`
        : 'Join or create a group to split bills';
    const sub = el('p', { className: 'muted', textContent: subText });
    sub.style.margin = '0';
    sub.style.fontSize = '0.875rem';

    const linkBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Open Groups',
    });
    linkBtn.style.alignSelf = 'flex-start';
    linkBtn.style.marginTop = 'auto';
    linkBtn.addEventListener('click', () => ctx.navigate('groups'));

    const card = el('article', { className: 'card' }, title, kpiLine, sub, linkBtn);
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '10px';
    return card;
  }

  function buildLoansCard(loansData, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const summary = loansData?.summary || {};
    const activeCount = Number(summary.activeCount || 0);
    const overdueCount = Number(summary.overdueCount || 0);
    const lentCents = Number(summary.totalLentPendingCents || 0);
    const borrowedCents = Number(summary.totalBorrowedPendingCents || 0);

    const headerRow = el('div', {}, el('h3', { textContent: 'Informal Loans' }));
    headerRow.style.display = 'flex';
    headerRow.style.justifyContent = 'space-between';
    headerRow.style.alignItems = 'center';
    headerRow.style.gap = '8px';

    if (overdueCount > 0) {
      const overduePill = el('span', {
        className: 'badge badge-overdue',
        textContent: `${overdueCount} overdue`,
      });
      overduePill.style.backgroundColor = 'var(--negative-bg, #FEF2F2)';
      overduePill.style.color = 'var(--negative, #DC2626)';
      headerRow.appendChild(overduePill);
    }

    const kpiLine = el('p', { className: 'kpi tabular-nums', textContent: `${activeCount} active` });

    const totalsRow = el('div', { className: 'tabular-nums' });
    totalsRow.style.display = 'flex';
    totalsRow.style.flexWrap = 'wrap';
    totalsRow.style.gap = '12px';
    totalsRow.style.fontSize = '0.875rem';

    const lentSpan = el('span', { textContent: `Lent: ${formatCents(lentCents)}` });
    lentSpan.style.color = 'var(--positive, #059669)';
    lentSpan.style.fontWeight = '600';

    const borrowedSpan = el('span', { textContent: `Borrowed: ${formatCents(borrowedCents)}` });
    borrowedSpan.style.color = borrowedCents > 0 ? 'var(--negative, #DC2626)' : 'var(--text-secondary, #475569)';
    borrowedSpan.style.fontWeight = '600';

    totalsRow.appendChild(lentSpan);
    totalsRow.appendChild(borrowedSpan);

    const linkBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Open Loans',
    });
    linkBtn.style.alignSelf = 'flex-start';
    linkBtn.style.marginTop = 'auto';
    linkBtn.addEventListener('click', () => ctx.navigate('loans'));

    const card = el('article', { className: 'card' }, headerRow, kpiLine, totalsRow, linkBtn);
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '10px';
    return card;
  }

  function buildEmptyState(titleText, subtitleText) {
    const { el } = window.LedgerUtils;
    const box = el(
      'div',
      { className: 'empty-state' },
      el('p', { textContent: titleText }),
      subtitleText ? el('p', { className: 'muted', textContent: subtitleText }) : null
    );
    box.style.padding = '28px 16px';
    box.style.textAlign = 'center';
    box.style.border = '1px dashed var(--border-strong, #CBD5E1)';
    box.style.borderRadius = 'var(--radius-sm, 8px)';
    box.style.backgroundColor = 'var(--bg-page, #F8FAFC)';
    return box;
  }

  function buildCategoryChartCard(summary) {
    const { el, formatCents } = window.LedgerUtils;
    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const totalCents = Number(summary?.total_cents || 0);

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '14px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'baseline';
    header.appendChild(el('h3', { textContent: 'Spending by Category' }));
    header.appendChild(
      el('span', {
        className: 'muted tabular-nums',
        textContent: `Total: ${formatCents(totalCents)}`,
      })
    );
    card.appendChild(header);

    if (byCategory.length === 0) {
      card.appendChild(
        buildEmptyState(
          'No expenses logged this month',
          'Add your first personal expense to see a category breakdown.'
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
    list.style.margin = '4px 0 0 0';
    list.style.display = 'flex';
    list.style.flexDirection = 'column';
    list.style.gap = '8px';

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
      left.style.gap = '8px';
      left.style.fontSize = '0.875rem';

      const right = el('span', {
        className: 'tabular-nums',
        textContent: `${formatCents(item.total_cents)} (${pct}%)`,
      });
      right.style.fontSize = '0.875rem';
      right.style.fontWeight = '600';

      const row = el('li', {}, left, right);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '8px';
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
    card.style.gap = '14px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'baseline';
    header.appendChild(el('h3', { textContent: 'Daily Spending This Month' }));
    header.appendChild(
      el('span', {
        className: 'muted',
        textContent: dailySeries.length > 0 ? `${dailySeries.length} active days` : '',
      })
    );
    card.appendChild(header);

    if (dailySeries.length === 0) {
      card.appendChild(
        buildEmptyState(
          'No daily spending yet',
          'Your daily spending bars will appear here once you add an expense.'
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
              hoverOffset: 4,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '64%',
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
              borderRadius: 6,
              maxBarThickness: 36,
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
                  return ` Spent: ${formatCents(cents)}`;
                },
              },
            },
          },
          scales: {
            x: {
              grid: {
                display: false,
              },
              ticks: {
                color: '#64748B',
              },
            },
            y: {
              beginAtZero: true,
              grid: {
                color: '#E2E8F0',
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

  function buildRecentSpendingCard(expenses, ctx) {
    const { el, formatCents } = window.LedgerUtils;
    const recent = Array.isArray(expenses) ? expenses.slice(0, 5) : [];

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '14px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.gap = '12px';

    const title = el('h3', { textContent: 'Recent Spending' });
    title.style.margin = '0';

    const viewAllBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'View all',
    });
    viewAllBtn.addEventListener('click', () => ctx.navigate('personal'));

    header.appendChild(title);
    header.appendChild(viewAllBtn);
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

    const list = el('ul');
    list.style.listStyle = 'none';
    list.style.margin = '0';
    list.style.padding = '0';

    recent.forEach((expense, idx) => {
      const catBadge = el('span', {
        className: 'badge',
        textContent: expense.category,
      });
      catBadge.style.backgroundColor = 'var(--bg-muted, #F1F5F9)';
      catBadge.style.color = 'var(--text-secondary, #475569)';

      const dateSpan = el('span', {
        className: 'muted',
        textContent: formatDateLabel(expense.expense_date),
      });
      dateSpan.style.fontSize = '0.8125rem';

      const metaLine = el('div', {}, catBadge, dateSpan);
      metaLine.style.display = 'flex';
      metaLine.style.flexWrap = 'wrap';
      metaLine.style.alignItems = 'center';
      metaLine.style.gap = '8px';

      const noteEl = el('div', {
        textContent: expense.note ? expense.note : expense.category,
      });
      noteEl.style.fontWeight = '500';

      const leftCol = el('div', {}, noteEl, metaLine);
      leftCol.style.display = 'flex';
      leftCol.style.flexDirection = 'column';
      leftCol.style.gap = '4px';

      const amountEl = el('span', {
        className: 'tabular-nums',
        textContent: formatCents(expense.amount_cents),
      });
      amountEl.style.fontWeight = '700';
      amountEl.style.fontSize = '1rem';

      const row = el('li', {}, leftCol, amountEl);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.gap = '12px';
      row.style.padding = '12px 0';
      if (idx > 0) {
        row.style.borderTop = '1px solid var(--border-subtle, #E2E8F0)';
      }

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
        textContent: `Snapshot for ${formatMonthLabel(month)}`,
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

      const kpiGrid = el(
        'div',
        { className: 'grid-cards' },
        buildBudgetCard(budget, ctx),
        buildGroupNetCard(settlementsSummary, ctx),
        buildLoansCard(loansData, ctx)
      );

      const categoryCardObj = buildCategoryChartCard(summary);
      const dailyCardObj = buildDailyChartCard(summary);

      const chartsGrid = el('div', { className: 'grid-cards' }, categoryCardObj.card, dailyCardObj.card);

      const recentCard = buildRecentSpendingCard(expensesData?.expenses, ctx);

      const stack = el('div', {}, topBar, kpiGrid, chartsGrid, recentCard);
      stack.style.display = 'flex';
      stack.style.flexDirection = 'column';
      stack.style.gap = '20px';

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
