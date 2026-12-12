(function () {
  window.LedgerViews = window.LedgerViews || {};

  let activeRenderToken = 0;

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

  function formatCentsForInput(cents) {
    return (Number(cents) / 100).toFixed(2);
  }

  function parseAmountCents(rawValue, options = {}) {
    const { formatCents, parseDollarsToCents } = window.LedgerUtils;
    try {
      const cents = parseDollarsToCents(rawValue, options);
      if (!Number.isInteger(cents)) {
        return { cents: null, error: 'Please enter a valid amount (e.g. 12.50).' };
      }
      if (!options.allowZero && cents <= 0) {
        return { cents: null, error: `Amount must be greater than ${formatCents(0)}.` };
      }
      if (options.allowZero && cents < 0) {
        return { cents: null, error: 'Amount cannot be negative.' };
      }
      return { cents, error: null };
    } catch (err) {
      return { cents: null, error: err.message || 'Please enter a valid amount.' };
    }
  }

  function isAuthError(err) {
    if (!err) return false;
    if (err.status === 401) return true;
    return /authentication required|unauthorized|session expired|not authenticated/i.test(
      err.message || ''
    );
  }

  function openExpenseDialog(containerEl, ctx, existingExpense = null) {
    window.LedgerPersonalModals?.openExpenseDialog?.(containerEl, ctx, existingExpense);
  }

  function openAddExpenseModal(containerEl, ctx) {
    openExpenseDialog(containerEl, ctx, null);
  }

  function buildBudgetCard(budget, month, containerEl, ctx) {
    const { el, formatCents, announce } = window.LedgerUtils;
    const api = window.LedgerApi;

    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const spentCents = Number(budget.spent_cents || 0);
    const limitCents = hasLimit ? Number(budget.limit_cents) : null;
    const percentUsed = Number(budget.percentUsed || 0);
    const warningState = budget.warningState || 'none';

    const card = el('article', { className: 'card card-textured' });
    card.appendChild(window.LedgerUtils.waveOverlay('rgba(11, 79, 70, 0.05)'));
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '14px';

    const title = el('h3', {
      className: 'section-title',
      textContent: `Monthly Budget for ${formatMonthLabel(month)}`,
    });

    const editToggleBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: hasLimit ? 'Edit Budget' : 'Set Budget',
    });
    editToggleBtn.setAttribute('aria-expanded', 'false');

    const headerRow = el('div', { className: 'kpi-head' }, title, editToggleBtn);
    card.appendChild(headerRow);

    const budgetError = el('div', { className: 'alert alert-error hidden' });
    budgetError.setAttribute('role', 'alert');

    const budgetInput = el('input', {
      id: 'personal-budget-limit',
      name: 'limit',
      type: 'text',
      value: hasLimit ? formatCentsForInput(limitCents) : '',
      placeholder: '400.00',
      className: 'tabular-nums',
    });
    budgetInput.setAttribute('inputmode', 'decimal');

    const budgetLabel = el('label', {
      textContent: `Monthly Limit (${window.LedgerUtils.getCurrencySymbol()}):`,
    });
    budgetLabel.htmlFor = 'personal-budget-limit';

    const saveBudgetBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-sm',
      textContent: 'Save',
    });

    const cancelBudgetBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Cancel',
    });

    const clearBudgetBtn = hasLimit
      ? el('button', {
          type: 'button',
          className: 'btn btn-danger-ghost btn-sm',
          textContent: 'Clear Limit',
          onClick: async () => {
            clearBudgetBtn.disabled = true;
            try {
              await api.deleteBudget(month);
              announce('Monthly budget limit cleared.', 'info');
              await render(containerEl, ctx);
            } catch (err) {
              budgetError.textContent = err.message || 'Could not clear budget.';
              budgetError.classList.remove('hidden');
              clearBudgetBtn.disabled = false;
            }
          },
        })
      : null;

    const inputRow = el('div', {}, budgetLabel, budgetInput, saveBudgetBtn, clearBudgetBtn, cancelBudgetBtn);
    inputRow.style.display = 'flex';
    inputRow.style.flexWrap = 'wrap';
    inputRow.style.alignItems = 'center';
    inputRow.style.gap = '10px';
    budgetInput.style.width = '140px';
    budgetInput.style.minHeight = '38px';
    budgetInput.style.padding = '6px 12px';

    const inlineForm = el('form', { className: 'sub-tile-stack form-stack hidden' }, budgetError, inputRow);
    inlineForm.style.border = '1px solid var(--border-subtle)';
    inlineForm.setAttribute('novalidate', 'true');

    function setEditorOpen(isOpen) {
      inlineForm.classList.toggle('hidden', !isOpen);
      editToggleBtn.setAttribute('aria-expanded', String(isOpen));
      editToggleBtn.textContent = isOpen ? 'Close' : hasLimit ? 'Edit Budget' : 'Set Budget';
      if (isOpen) {
        budgetError.classList.add('hidden');
        budgetError.textContent = '';
        budgetInput.focus();
      }
    }

    editToggleBtn.addEventListener('click', () => {
      setEditorOpen(inlineForm.classList.contains('hidden'));
    });

    cancelBudgetBtn.addEventListener('click', () => {
      setEditorOpen(false);
    });

    inlineForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      budgetError.classList.add('hidden');
      budgetError.textContent = '';

      const { cents, error } = parseAmountCents(budgetInput.value, { allowZero: true });
      if (error) {
        budgetError.textContent = error;
        budgetError.classList.remove('hidden');
        budgetInput.focus();
        return;
      }

      saveBudgetBtn.disabled = true;
      saveBudgetBtn.textContent = 'Saving...';

      try {
        await api.setBudget({ month, limit_cents: cents });
        announce('Monthly budget saved.', 'success');
        await render(containerEl, ctx);
      } catch (err) {
        if (isAuthError(err)) {
          if (ctx && typeof ctx.refreshAll === 'function') {
            await ctx.refreshAll();
          }
          return;
        }
        budgetError.textContent = err.message || 'Could not update budget.';
        budgetError.classList.remove('hidden');
      } finally {
        saveBudgetBtn.disabled = false;
        saveBudgetBtn.textContent = 'Save';
      }
    });

    card.appendChild(inlineForm);

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.appendChild(document.createTextNode(formatCents(spentCents)));
    kpiLine.appendChild(
      el('span', {
        className: 'kpi-sub',
        textContent: hasLimit ? ` / ${formatCents(limitCents)}` : ' spent · no monthly limit set',
      })
    );

    if (hasLimit) {
      const remaining = limitCents - spentCents;
      const summaryText =
        remaining >= 0
          ? `${formatCents(remaining)} remaining (${percentUsed}% used)`
          : `${formatCents(Math.abs(remaining))} over limit (${percentUsed}% used)`;
      const summarySpan = el('span', {
        className: 'muted tabular-nums',
        textContent: summaryText,
      });
      summarySpan.style.fontWeight = '600';

      const kpiRow = el('div', { className: 'kpi-head' }, kpiLine, summarySpan);
      kpiRow.style.flexWrap = 'wrap';
      card.appendChild(kpiRow);

      const track = el('div', { className: 'progress-track' });
      track.style.height = '12px';
      const fill = el('div', { className: 'progress-fill' });
      fill.style.width = `${Math.min(100, Math.max(0, percentUsed))}%`;
      if (warningState === 'over_limit') {
        fill.classList.add('is-over', 'over');
      } else if (warningState === 'near_limit') {
        fill.classList.add('is-warning', 'warning');
      }
      track.appendChild(fill);
      card.appendChild(track);

      if (warningState === 'near_limit' || warningState === 'over_limit') {
        const isOver = warningState === 'over_limit';
        const banner = el(
          'div',
          {
            className: isOver ? 'alert alert-error' : 'alert alert-warning',
          },
          window.LedgerUtils.makeIcon(isOver ? 'error' : 'warning'),
          el('span', {
            textContent: isOver
              ? `You have reached or exceeded your budget for ${formatMonthLabel(month)} (${percentUsed}% used).`
              : `Approaching your monthly budget limit (${percentUsed}% used).`,
          })
        );
        banner.setAttribute('role', 'status');
        card.appendChild(banner);
      }
    } else {
      card.appendChild(kpiLine);
    }

    return card;
  }

  function buildExpensesSection(expenses, month, containerEl, ctx) {
    const { el, formatCents, announce } = window.LedgerUtils;
    const api = window.LedgerApi;
    const items = Array.isArray(expenses) ? expenses : [];
    const totalCents = items.reduce((sum, exp) => sum + Number(exp.amount_cents || 0), 0);

    const card = el('section', { className: 'card card-textured' });
    card.appendChild(window.LedgerUtils.waveOverlay('rgba(180, 83, 9, 0.045)'));
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '12px';

    const title = el('h3', {
      className: 'section-title tabular-nums',
      textContent: `Expenses (${items.length})`,
    });

    const totalEl = el('span', {
      className: 'tabular-nums',
      textContent: `Total ${formatCents(totalCents)}`,
    });
    totalEl.style.fontFamily = 'var(--font-headline)';
    totalEl.style.fontWeight = '600';
    totalEl.style.fontSize = '1rem';

    card.appendChild(el('header', { className: 'kpi-head' }, title, totalEl));

    if (items.length === 0) {
      const emptyTitle = el('p', {
        textContent: `No personal expenses recorded for ${formatMonthLabel(month)}.`,
      });
      emptyTitle.style.margin = '0 0 6px 0';
      emptyTitle.style.fontWeight = '600';

      const emptySub = el('p', {
        className: 'muted',
        textContent: 'Log a coffee, meal, or textbook to start tracking this month.',
      });
      emptySub.style.margin = '0 0 16px 0';

      const emptyBtn = el(
        'button',
        { type: 'button', className: 'btn btn-primary btn-sm' },
        window.LedgerUtils.makeIcon('add'),
        el('span', { textContent: 'Add Expense' })
      );
      emptyBtn.addEventListener('click', () => openAddExpenseModal(containerEl, ctx));

      card.appendChild(el('div', { className: 'empty-state' }, emptyTitle, emptySub, emptyBtn));
      return card;
    }

    if (ctx && ctx.state) {
      if (ctx.state.expenseQuery === undefined) ctx.state.expenseQuery = '';
      if (ctx.state.expenseCategory === undefined) ctx.state.expenseCategory = 'all';
      if (ctx.state.expenseSort === undefined) ctx.state.expenseSort = 'date_desc';
    }

    const searchInput = el('input', {
      id: 'personal-search-input',
      type: 'search',
      value: ctx?.state?.expenseQuery || '',
      placeholder: 'Search note or category...',
      'aria-label': 'Search expenses',
    });

    const catFilter = el('select', { id: 'personal-category-filter', 'aria-label': 'Filter by category' });
    catFilter.appendChild(el('option', { value: 'all', textContent: 'All Categories' }));
    for (const c of window.LedgerUtils.EXPENSE_CATEGORIES) {
      catFilter.appendChild(el('option', { value: c, textContent: c }));
    }
    catFilter.value = ctx?.state?.expenseCategory || 'all';

    const sortSelect = el('select', { id: 'personal-sort-select', 'aria-label': 'Sort expenses' });
    sortSelect.appendChild(el('option', { value: 'date_desc', textContent: 'Newest first' }));
    sortSelect.appendChild(el('option', { value: 'amount_desc', textContent: 'Highest amount' }));
    sortSelect.appendChild(el('option', { value: 'amount_asc', textContent: 'Lowest amount' }));
    sortSelect.value = ctx?.state?.expenseSort || 'date_desc';

    const filterRow = el('div', { className: 'filter-toolbar' }, searchInput, catFilter, sortSelect);
    card.appendChild(filterRow);

    const list = el('div', { className: 'ledger-divide' });
    card.appendChild(list);

    function renderFilteredRows() {
      const q = (searchInput.value || '').trim().toLowerCase();
      const cat = catFilter.value || 'all';
      const sort = sortSelect.value || 'date_desc';
      if (ctx && ctx.state) {
        ctx.state.expenseQuery = searchInput.value;
        ctx.state.expenseCategory = cat;
        ctx.state.expenseSort = sort;
      }

      const filtered = items
        .filter((exp) => {
          if (cat !== 'all' && exp.category !== cat) return false;
          if (q) {
            const hay = `${exp.note || ''} ${exp.category || ''} ${exp.expense_date || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .sort((a, b) => {
          if (sort === 'amount_desc') return b.amount_cents - a.amount_cents || b.id - a.id;
          if (sort === 'amount_asc') return a.amount_cents - b.amount_cents || b.id - a.id;
          return (b.expense_date || '').localeCompare(a.expense_date || '') || b.id - a.id;
        });

      const filteredTotal = filtered.reduce((sum, exp) => sum + Number(exp.amount_cents || 0), 0);
      title.textContent =
        filtered.length === items.length
          ? `Expenses (${items.length})`
          : `Expenses (${filtered.length} of ${items.length})`;
      totalEl.textContent = `Total ${formatCents(filteredTotal)}`;

      if (filtered.length === 0) {
        list.replaceChildren(
          el('div', { className: 'empty-state', style: 'padding: 20px 10px;' }, el('p', { className: 'muted', style: 'margin: 0;', textContent: 'No expenses match your search or category filter.' }))
        );
        return;
      }

      const rowNodes = filtered.map((expense) => {
        const hasNote = expense.note && expense.note.trim();
        const primaryText = hasNote ? expense.note.trim() : expense.category;

        const catMeta = window.LedgerUtils.getCategoryMeta(expense.category);
        const iconTile = el(
          'span',
          { className: `squircle ${catMeta.sq}` },
          window.LedgerUtils.makeCategoryIcon(expense.category, 19)
        );

        const primaryLine = el('p', { textContent: primaryText });
        primaryLine.style.margin = '0';
        primaryLine.style.fontWeight = '600';
        primaryLine.style.fontSize = '0.9375rem';

        const metaLine = el(
          'div',
          {},
          el('span', { className: 'badge badge-neutral', textContent: expense.category }),
          el('span', {
            className: 'muted tabular-nums',
            textContent: formatDateLabel(expense.expense_date),
            style: 'font-size: 0.75rem;',
          })
        );
        metaLine.style.display = 'flex';
        metaLine.style.alignItems = 'center';
        metaLine.style.flexWrap = 'wrap';
        metaLine.style.gap = '8px';
        metaLine.style.marginTop = '4px';

        const leftCol = el('div', {}, iconTile, el('div', {}, primaryLine, metaLine));
        leftCol.style.display = 'flex';
        leftCol.style.alignItems = 'center';
        leftCol.style.gap = '12px';
        leftCol.style.minWidth = '0';

        const displayAmountCents = expense.converted_amount_cents ?? expense.amount_cents;
        const fxHint =
          expense.currency && expense.reporting_currency && expense.currency !== expense.reporting_currency
            ? el('span', {
                className: 'muted tabular-nums',
                textContent: `${(Number(expense.amount_cents) / 100).toFixed(2)} ${expense.currency}`,
                style: 'font-size: 0.72rem;',
              })
            : null;
        if (fxHint) metaLine.appendChild(fxHint);

        const amountEl = el('span', {
          className: 'tabular-nums',
          textContent: formatCents(displayAmountCents),
        });
        amountEl.style.fontFamily = 'var(--font-headline)';
        amountEl.style.fontWeight = '600';
        amountEl.style.fontSize = '1rem';

        const editBtn = el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Edit',
        });
        editBtn.addEventListener('click', () => openExpenseDialog(containerEl, ctx, expense));

        const deleteBtn = el('button', {
          type: 'button',
          className: 'btn btn-danger-ghost btn-sm',
          textContent: 'Delete',
        });
        deleteBtn.setAttribute(
          'aria-label',
          `Delete ${expense.category} expense of ${formatCents(expense.amount_cents)}`
        );

        deleteBtn.addEventListener('click', async () => {
          deleteBtn.disabled = true;
          deleteBtn.textContent = 'Deleting...';
          try {
            await api.deleteExpense(expense.id);
            announce('Expense deleted.', 'info');
            await render(containerEl, ctx);
          } catch (err) {
            if (isAuthError(err)) {
              if (ctx && typeof ctx.refreshAll === 'function') {
                await ctx.refreshAll();
              }
              return;
            }
            announce(err.message || 'Failed to delete expense.', 'error');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete';
          }
        });

        const rightCol = el('div', {}, amountEl, editBtn, deleteBtn);
        rightCol.style.display = 'flex';
        rightCol.style.alignItems = 'center';
        rightCol.style.gap = '12px';
        rightCol.style.flexShrink = '0';

        const row = el('div', {}, leftCol, rightCol);
        row.style.display = 'flex';
        row.style.justifyContent = 'space-between';
        row.style.alignItems = 'center';
        row.style.flexWrap = 'wrap';
        row.style.gap = '12px';
        row.style.padding = '14px 0';
        return row;
      });

      list.replaceChildren(...rowNodes);
    }

    searchInput.addEventListener('input', renderFilteredRows);
    catFilter.addEventListener('change', renderFilteredRows);
    sortSelect.addEventListener('change', renderFilteredRows);
    renderFilteredRows();

    return card;
  }

  async function render(containerEl, ctx) {
    const token = ++activeRenderToken;
    const { el, makeIcon, getCurrentMonth } = window.LedgerUtils;
    const api = window.LedgerApi;

    if (ctx && ctx.state && !ctx.state.selectedMonth) {
      ctx.state.selectedMonth = getCurrentMonth();
    }
    const month = (ctx && ctx.state && ctx.state.selectedMonth) || getCurrentMonth();

    if (containerEl.childElementCount === 0) {
      containerEl.replaceChildren(
        el('div', { className: 'card muted', textContent: 'Loading personal expenses...' })
      );
    }

    try {
      const [budget, expensesData, summary, insightsData, recurringData] = await Promise.all([
        api.getBudget(month),
        api.getExpenses(month),
        api.getExpenseSummary(month),
        api.getInsights(month).catch(() => null),
        api.getRecurring(month).catch(() => ({ recurring: [] })),
      ]);

      if (token !== activeRenderToken || !containerEl.isConnected) {
        return;
      }

      window.LedgerPersonalCharts?.destroyCharts?.();

      const heading = el('h2', { textContent: 'Personal Expenses' });
      heading.setAttribute('tabindex', '-1');
      const subtitle = el('p', {
        className: 'muted',
        textContent: formatMonthLabel(month),
      });
      subtitle.style.margin = '2px 0 0 0';

      const monthInput = el('input', {
        id: 'personal-month-select',
        className: 'month-input',
        type: 'month',
        value: month,
      });
      monthInput.setAttribute('aria-label', 'Select month');

      monthInput.addEventListener('change', () => {
        if (!/^\d{4}-\d{2}$/.test(monthInput.value)) {
          return;
        }
        if (ctx && ctx.state) {
          ctx.state.selectedMonth = monthInput.value;
        }
        render(containerEl, ctx);
      });

      const addBtn = el(
        'button',
        { type: 'button', className: 'btn btn-primary' },
        makeIcon('add'),
        el('span', { textContent: 'Add Expense' })
      );
      addBtn.addEventListener('click', () => openAddExpenseModal(containerEl, ctx));

      const exportBtn = el(
        'a',
        {
          href: api.getExportCsvUrl(month),
          className: 'btn btn-secondary',
          download: `ledgerhub-expenses-${month}.csv`,
          textContent: 'Export CSV',
        }
      );

      const recurringItems = Array.isArray(recurringData?.recurring) ? recurringData.recurring : [];
      const recurringBtn = el('button', {
        id: 'open-recurring-btn',
        type: 'button',
        className: 'btn btn-secondary',
        textContent: `Recurring (${recurringItems.length})`,
        onClick: () => window.LedgerPersonalModals?.openRecurringBillsDialog?.(recurringItems, month, containerEl, ctx),
      });

      const controls = el('div', {}, monthInput, recurringBtn, exportBtn, addBtn);
      controls.style.display = 'flex';
      controls.style.flexWrap = 'wrap';
      controls.style.alignItems = 'center';
      controls.style.gap = '10px';

      const topBar = el(
        'div',
        { className: 'dashboard-header' },
        el('div', {}, heading, subtitle),
        controls
      );

      const budgetCard = buildBudgetCard(budget, month, containerEl, ctx);
      const expensesSection = buildExpensesSection(
        expensesData?.expenses,
        month,
        containerEl,
        ctx
      );
      const insightsCard = window.LedgerPersonalCharts.buildInsightsAndChartsCard(summary, insightsData, month);

      const stack = el('div', {}, topBar, budgetCard, expensesSection, insightsCard.node);
      stack.style.display = 'flex';
      stack.style.flexDirection = 'column';
      stack.style.gap = '20px';

      containerEl.replaceChildren(stack);
      window.LedgerPersonalCharts.mountCharts(
        insightsCard.categoryCanvas,
        insightsCard.byCategory,
        insightsCard.dailyCanvas,
        insightsCard.dailySeries,
        insightsCard.paceCanvas,
        insightsCard.cumulativeSeries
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
          textContent: err.message || 'Failed to load personal expenses.',
        }),
        retryBtn
      );
      containerEl.replaceChildren(errCard);
    }
  }

  window.LedgerViews.personal = { render };
})();
