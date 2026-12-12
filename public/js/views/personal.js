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
    '#0B4F46',
    '#D97706',
    '#312E81',
    '#BE123C',
    '#0D9488',
    '#466460',
  ];

  let activeRenderToken = 0;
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

  function makeIcon(name) {
    const { el } = window.LedgerUtils;
    const span = el('span', {
      className: 'material-symbols-outlined',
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
    const { el, getTodayDate, announce, openDialog, closeDialog } = window.LedgerUtils;
    const api = window.LedgerApi;
    const isEdit = Boolean(existingExpense);

    const errorBox = el('div', { className: 'alert alert-error hidden' });
    errorBox.setAttribute('role', 'alert');

    const amountInput = el('input', {
      id: 'personal-expense-amount',
      name: 'amount',
      type: 'text',
      value: isEdit ? formatCentsForInput(existingExpense.amount_cents) : '',
      placeholder: '14.75',
      className: 'tabular-nums',
      required: true,
    });
    amountInput.setAttribute('inputmode', 'decimal');
    const amountLabel = el('label', {
      textContent: `Amount (${window.LedgerUtils.getCurrencySymbol()})`,
    });
    amountLabel.htmlFor = 'personal-expense-amount';
    const amountField = el('div', { className: 'field' }, amountLabel, amountInput);

    const categorySelect = el('select', {
      id: 'personal-expense-category',
      name: 'category',
      required: true,
    });
    for (const cat of EXPENSE_CATEGORIES) {
      categorySelect.appendChild(el('option', { value: cat, textContent: cat }));
    }
    if (isEdit && existingExpense.category) {
      if (!EXPENSE_CATEGORIES.includes(existingExpense.category)) {
        categorySelect.appendChild(el('option', { value: existingExpense.category, textContent: existingExpense.category }));
      }
      categorySelect.value = existingExpense.category;
    }
    const categoryLabel = el('label', { textContent: 'Category' });
    categoryLabel.htmlFor = 'personal-expense-category';
    const categoryField = el('div', { className: 'field' }, categoryLabel, categorySelect);

    const dateInput = el('input', {
      id: 'personal-expense-date',
      name: 'expense_date',
      type: 'date',
      value: isEdit ? existingExpense.expense_date : getTodayDate(),
      required: true,
    });
    const dateLabel = el('label', { textContent: 'Date' });
    dateLabel.htmlFor = 'personal-expense-date';
    const dateField = el('div', { className: 'field' }, dateLabel, dateInput);

    const noteInput = el('input', {
      id: 'personal-expense-note',
      name: 'note',
      type: 'text',
      value: isEdit ? existingExpense.note || '' : '',
      placeholder: 'Optional note (e.g. Hall lunch)',
    });
    const noteLabel = el('label', { textContent: 'Note (Optional)' });
    noteLabel.htmlFor = 'personal-expense-note';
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
      textContent: isEdit ? 'Update Expense' : 'Save Expense',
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
        errorBox.textContent = 'Please choose a valid date.';
        errorBox.classList.remove('hidden');
        dateInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';

      try {
        const payload = {
          amount_cents: cents,
          category,
          expense_date: expenseDate,
          note: noteInput.value.trim(),
        };
        if (isEdit) {
          await api.updateExpense(existingExpense.id, payload);
        } else {
          await api.createExpense(payload);
        }
        const expenseMonth = expenseDate.slice(0, 7);
        if (ctx && ctx.state && expenseMonth !== ctx.state.selectedMonth) {
          ctx.state.selectedMonth = expenseMonth;
        }
        closeDialog();
        announce(isEdit ? 'Expense updated.' : 'Expense added.', 'success');
        await render(containerEl, ctx);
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
        submitBtn.textContent = isEdit ? 'Update Expense' : 'Save Expense';
      }
    });

    openDialog(isEdit ? 'Edit Expense' : 'Add Expense', form);
    amountInput.focus();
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
          makeIcon(isOver ? 'error' : 'warning'),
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
        makeIcon('add'),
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
    for (const c of EXPENSE_CATEGORIES) {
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

  function buildChartsSection(summary, month) {
    const { el, formatCents, waveOverlay } = window.LedgerUtils;
    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const dailySeries = Array.isArray(summary?.dailySeries) ? summary.dailySeries : [];
    const totalCents = Number(summary?.total_cents || 0);

    const catCard = el('article', { className: 'card card-textured' }, waveOverlay('rgba(13, 148, 136, 0.045)'));
    catCard.style.display = 'flex';
    catCard.style.flexDirection = 'column';
    catCard.style.gap = '18px';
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

    const dailyCard = el('article', { className: 'card card-textured' }, waveOverlay('rgba(49, 46, 129, 0.045)'));
    dailyCard.style.display = 'flex';
    dailyCard.style.flexDirection = 'column';
    dailyCard.style.gap = '18px';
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
            { style: 'display: flex; flex-wrap: wrap; gap: 8px;' },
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

    // Interactive AI Advisor Q&A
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
          { style: 'display: flex; gap: 8px; flex-wrap: wrap;' },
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

  function openAddRecurringDialog(containerEl, ctx) {
    const { el, getCurrencySymbol, parseDollarsToCents, openDialog, closeDialog, announce } =
      window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const titleInput = el('input', { id: 'rec-title', type: 'text', placeholder: 'e.g. Hostel Seat Rent', required: true });
    const amtInput = el('input', { id: 'rec-amt', type: 'text', inputmode: 'decimal', className: 'tabular-nums', placeholder: '3500.00', required: true });
    const catSelect = el('select', { id: 'rec-cat' });
    EXPENSE_CATEGORIES.forEach((c) => catSelect.appendChild(el('option', { value: c, textContent: c })));
    catSelect.value = 'Rent & Utilities';
    const dayInput = el('input', { id: 'rec-day', type: 'number', min: '1', max: '31', value: '5', required: true });

    const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Save Recurring Bill' });
    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      el('div', { className: 'field' }, el('label', { htmlFor: 'rec-title', textContent: 'Bill Title' }), titleInput),
      el(
        'div',
        { className: 'grid-2-tight' },
        el('div', { className: 'field' }, el('label', { htmlFor: 'rec-amt', textContent: `Amount (${getCurrencySymbol()})` }), amtInput),
        el('div', { className: 'field' }, el('label', { htmlFor: 'rec-day', textContent: 'Day of Month (1-31)' }), dayInput)
      ),
      el('div', { className: 'field' }, el('label', { htmlFor: 'rec-cat', textContent: 'Category' }), catSelect),
      submitBtn
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorBox.classList.add('hidden');
      const title = titleInput.value.trim();
      const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
      const day = Number(dayInput.value);
      if (!title) {
        errorBox.textContent = 'Bill title is required.';
        errorBox.classList.remove('hidden');
        return;
      }
      if (!Number.isInteger(cents) || cents <= 0) {
        errorBox.textContent = 'Enter a valid amount greater than 0.';
        errorBox.classList.remove('hidden');
        return;
      }
      if (!Number.isInteger(day) || day < 1 || day > 31) {
        errorBox.textContent = 'Day of month must be 1 to 31.';
        errorBox.classList.remove('hidden');
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.createRecurring({
          title,
          amount_cents: cents,
          category: catSelect.value,
          day_of_month: day,
        });
        closeDialog();
        announce('Recurring bill added.', 'success');
        await render(containerEl, ctx);
      } catch (err) {
        errorBox.textContent = err.message || 'Could not save recurring bill.';
        errorBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Recurring Bill';
      }
    });

    openDialog('Add Recurring Bill', form);
    titleInput.focus();
  }

  function openRecurringBillsDialog(recurringList, month, containerEl, ctx) {
    const { el, formatCents, openDialog, closeDialog, announce } = window.LedgerUtils;
    const items = Array.isArray(recurringList) ? recurringList : [];

    const addRecBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      textContent: '+ Add Recurring',
      onClick: () => openAddRecurringDialog(containerEl, ctx),
    });

    const body =
      items.length === 0
        ? el('p', { className: 'muted', style: 'margin: 0; font-size: 13px;', textContent: 'Save repeating bills like hostel rent, mess fee, or Wi-Fi for 1-click monthly logging.' })
        : el(
            'div',
            { className: 'ledger-divide' },
            ...items.map((item) => {
              const logBtn = item.loggedThisMonth
                ? el('span', { className: 'badge badge-confirmed', textContent: 'Logged' })
                : el('button', {
                    type: 'button',
                    className: 'btn btn-soft btn-sm',
                    textContent: 'Log Now',
                    onClick: async () => {
                      logBtn.disabled = true;
                      try {
                        await window.LedgerApi.logRecurring(item.id, month);
                        closeDialog();
                        announce(`Logged "${item.title}" for ${month}`, 'success');
                        await render(containerEl, ctx);
                      } catch (err) {
                        announce(err.message || 'Could not log recurring bill.', 'error');
                        logBtn.disabled = false;
                      }
                    },
                  });

              const delBtn = el('button', {
                type: 'button',
                className: 'btn btn-danger-ghost btn-sm',
                textContent: 'Delete',
                onClick: async () => {
                  delBtn.disabled = true;
                  try {
                    await window.LedgerApi.deleteRecurring(item.id);
                    closeDialog();
                    announce('Recurring bill removed.', 'info');
                    await render(containerEl, ctx);
                  } catch (err) {
                    announce(err.message || 'Could not delete recurring bill.', 'error');
                    delBtn.disabled = false;
                  }
                },
              });

              return el(
                'div',
                { style: 'display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 0;' },
                el(
                  'div',
                  {},
                  el('div', { style: 'font-weight: 700; font-size: 13.5px;', textContent: item.title }),
                  el('div', { className: 'muted tabular-nums', style: 'font-size: 12px;', textContent: `${item.category} · Day ${item.day_of_month}` })
                ),
                el(
                  'div',
                  { style: 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;' },
                  el('span', { className: 'tabular-nums', style: 'font-weight: 700;', textContent: formatCents(item.amount_cents) }),
                  logBtn,
                  delBtn
                )
              );
            })
          );

    const wrap = el(
      'div',
      { style: 'display: flex; flex-direction: column; gap: 14px;' },
      el('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 10px;' },
        el('span', { className: 'muted', style: 'font-size: 12.5px;', textContent: `Templates for ${formatMonthLabel(month)}` }),
        addRecBtn
      ),
      body
    );

    openDialog('Recurring Monthly Bills', wrap);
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

    // Unwrap inner children of analyticsObj.card so it lives cleanly inside the tabbed wrapper without nested card borders
    analyticsObj.card.className = '';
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

  async function render(containerEl, ctx) {
    const token = ++activeRenderToken;
    const { el, getCurrentMonth } = window.LedgerUtils;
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

      destroyCharts();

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
        onClick: () => openRecurringBillsDialog(recurringItems, month, containerEl, ctx),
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
      const insightsCard = buildInsightsAndChartsCard(summary, insightsData, month);

      const stack = el('div', {}, topBar, budgetCard, expensesSection, insightsCard.node);
      stack.style.display = 'flex';
      stack.style.flexDirection = 'column';
      stack.style.gap = '20px';

      containerEl.replaceChildren(stack);
      mountCharts(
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
