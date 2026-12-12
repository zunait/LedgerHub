(function () {
  window.LedgerViews = window.LedgerViews || {};
  const {
    EXPENSE_CATEGORIES,
    el,
    cloneTemplate,
    setFormError,
    formatCents,
    parseDollarsToCents,
    getCurrencySymbol,
    getTodayDate,
    populateMonthSelect,
    getCategoryMeta,
    makeCategoryIcon,
    waveOverlay,
    openDialog,
    closeDialog,
    confirmDialog,
    announce,
  } = window.LedgerUtils;

  let currentExpenses = [];
  let currentRecurring = [];
  let hasBudgetLimit = false;

  function formatMonthLabel(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return monthStr || '';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, 1))
    );
  }

  function formatDateLabel(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return dateStr || '';
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, day))
    );
  }

  function getCatFilterEl() {
    return document.getElementById('personal-category-filter');
  }

  function renderExpenseRows(ctx) {
    const catFilterEl = getCatFilterEl();
    const searchVal = (document.getElementById('personal-search-input').value || '').trim().toLowerCase();
    const catVal = catFilterEl.value || 'all';
    const sortVal = document.getElementById('personal-sort-select').value || 'date_desc';

    const filtered = currentExpenses
      .filter((exp) => {
        if (catVal !== 'all' && exp.category !== catVal) return false;
        if (searchVal) {
          const hay = `${exp.note || ''} ${exp.category || ''} ${exp.expense_date || ''}`.toLowerCase();
          if (!hay.includes(searchVal)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortVal === 'amount_desc') return b.amount_cents - a.amount_cents || b.id - a.id;
        if (sortVal === 'amount_asc') return a.amount_cents - b.amount_cents || b.id - a.id;
        return (b.expense_date || '').localeCompare(a.expense_date || '') || b.id - a.id;
      });

    const totalCents = filtered.reduce((sum, e) => sum + Number(e.amount_cents || 0), 0);
    document.getElementById('expenses-title').textContent =
      filtered.length === currentExpenses.length
        ? `Expenses (${currentExpenses.length})`
        : `Expenses (${filtered.length} of ${currentExpenses.length})`;
    document.getElementById('expenses-total').textContent = `Total ${formatCents(totalCents)}`;

    const listEl = document.getElementById('expenses-list');
    if (filtered.length === 0) {
      listEl.replaceChildren(
        el('div', { className: 'empty-state' }, el('p', { className: 'muted', textContent: 'No expenses match your search or category filter.' }))
      );
      return;
    }

    listEl.replaceChildren(
      ...filtered.map((expense) => {
        const row = cloneTemplate('expense-row-tpl');
        const meta = getCategoryMeta(expense.category);
        const sq = row.querySelector('.squircle');
        sq.className = `squircle ${meta.sq}`;
        sq.appendChild(makeCategoryIcon(expense.category, 19));

        row.querySelector('.row-title').textContent = expense.note?.trim() ? expense.note.trim() : expense.category;
        row.querySelector('.exp-cat').textContent = expense.category;
        row.querySelector('.exp-date').textContent = formatDateLabel(expense.expense_date);

        if (expense.currency && expense.reporting_currency && expense.currency !== expense.reporting_currency) {
          const fx = row.querySelector('.exp-fx');
          fx.textContent = `${(Number(expense.amount_cents) / 100).toFixed(2)} ${expense.currency}`;
          fx.classList.remove('hidden');
        }

        row.querySelector('.exp-amt').textContent = formatCents(expense.converted_amount_cents ?? expense.amount_cents);
        row.querySelector('.exp-edit').addEventListener('click', () => openExpenseModal(ctx, expense));

        const delBtn = row.querySelector('.exp-del');
        const expLabel = expense.note?.trim() ? expense.note.trim() : expense.category;
        delBtn.setAttribute('aria-label', `Delete ${expense.category} expense of ${formatCents(expense.amount_cents)}`);
        delBtn.addEventListener('click', () => {
          confirmDialog({
            title: 'Delete Expense?',
            message: `Delete "${expLabel}" (${formatCents(expense.converted_amount_cents ?? expense.amount_cents)}) from ${formatDateLabel(expense.expense_date)}? This updates your monthly spending and budget.`,
            confirmLabel: 'Delete Expense',
            onConfirm: async () => {
              await window.LedgerApi.deleteExpense(expense.id);
              announce('Expense deleted.', 'info');
              await ctx.refreshAll();
            },
          });
        });
        return row;
      })
    );
  }

  function openExpenseModal(ctx, existingExpense = null) {
    const isEdit = Boolean(existingExpense);
    const form = cloneTemplate('expense-modal-tpl');
    const errorBox = form.querySelector('.alert-error');
    const amtInput = form.querySelector('#personal-expense-amount');
    const catSelect = form.querySelector('#personal-expense-category');
    const dateInput = form.querySelector('#personal-expense-date');
    const noteInput = form.querySelector('#personal-expense-note');
    const submitBtn = form.querySelector('.modal-submit');

    form.querySelector('#exp-modal-amt-label').textContent = `Amount (${getCurrencySymbol()})`;
    EXPENSE_CATEGORIES.forEach((c) => catSelect.appendChild(el('option', { value: c, textContent: c })));

    if (isEdit) {
      amtInput.value = (Number(existingExpense.amount_cents) / 100).toFixed(2);
      if (existingExpense.category && !EXPENSE_CATEGORIES.includes(existingExpense.category)) {
        catSelect.appendChild(el('option', { value: existingExpense.category, textContent: existingExpense.category }));
      }
      catSelect.value = existingExpense.category;
      dateInput.value = existingExpense.expense_date;
      noteInput.value = existingExpense.note || '';
      submitBtn.textContent = 'Update Expense';
    } else {
      dateInput.value = getTodayDate();
    }

    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
      if (!Number.isInteger(cents) || cents <= 0) {
        setFormError(errorBox, `Amount must be greater than ${formatCents(0)}.`);
        amtInput.focus();
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) {
        setFormError(errorBox, 'Please choose a valid date.');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        const payload = {
          amount_cents: cents,
          category: catSelect.value,
          expense_date: dateInput.value,
          note: noteInput.value.trim(),
        };
        if (isEdit) await window.LedgerApi.updateExpense(existingExpense.id, payload);
        else await window.LedgerApi.createExpense(payload);
        ctx.state.selectedMonth = dateInput.value.slice(0, 7);
        closeDialog();
        announce(isEdit ? 'Expense updated.' : 'Expense added.', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save expense.');
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Update Expense' : 'Save Expense';
      }
    });

    openDialog(isEdit ? 'Edit Expense' : 'Add Expense', form);
    amtInput.focus();
  }

  function openAddRecurringModal(ctx) {
    const form = cloneTemplate('recurring-add-tpl');
    const errorBox = form.querySelector('.alert-error');
    const titleInput = form.querySelector('#rec-title');
    const amtInput = form.querySelector('#rec-amt');
    const dayInput = form.querySelector('#rec-day');
    const catSelect = form.querySelector('#rec-cat');
    const submitBtn = form.querySelector('button[type="submit"]');

    form.querySelector('#rec-amt-label').textContent = `Amount (${getCurrencySymbol()})`;
    EXPENSE_CATEGORIES.forEach((c) => catSelect.appendChild(el('option', { value: c, textContent: c })));
    catSelect.value = 'Rent & Utilities';

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const title = titleInput.value.trim();
      const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
      const day = Number(dayInput.value);
      if (!title) return setFormError(errorBox, 'Bill title is required.');
      if (!Number.isInteger(cents) || cents <= 0) return setFormError(errorBox, 'Enter a valid amount greater than 0.');
      if (!Number.isInteger(day) || day < 1 || day > 31) return setFormError(errorBox, 'Day of month must be 1 to 31.');

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.createRecurring({ title, amount_cents: cents, category: catSelect.value, day_of_month: day });
        closeDialog();
        announce('Recurring bill added.', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save recurring bill.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Recurring Bill';
      }
    });

    openDialog('Add Recurring Bill', form);
    titleInput.focus();
  }

  function openRecurringModal(ctx) {
    const month = ctx.state.selectedMonth;
    const wrap = cloneTemplate('recurring-modal-tpl');
    wrap.querySelector('#rec-subtitle').textContent = `Templates for ${formatMonthLabel(month)}`;
    wrap.querySelector('#add-recurring-btn').addEventListener('click', () => openAddRecurringModal(ctx));

    const body = wrap.querySelector('#rec-body');
    if (currentRecurring.length === 0) {
      body.replaceChildren(
        el('p', { className: 'muted', style: 'margin: 0; font-size: 13px;', textContent: 'Save repeating bills like hostel rent, mess fee, or Wi-Fi for 1-click monthly logging.' })
      );
    } else {
      body.replaceChildren(
        el(
          'div',
          { className: 'ledger-divide' },
          ...currentRecurring.map((item) => {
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
                      await ctx.refreshAll();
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
                  await ctx.refreshAll();
                } catch (err) {
                  announce(err.message || 'Could not delete recurring bill.', 'error');
                  delBtn.disabled = false;
                }
              },
            });

            return el(
              'div',
              { className: 'expense-row' },
              el('div', {}, el('div', { className: 'row-title', textContent: item.title }), el('div', { className: 'muted tabular-nums', style: 'font-size: 12px;', textContent: `${item.category} · Day ${item.day_of_month}` })),
              el('div', { className: 'row-actions' }, el('span', { className: 'row-amount tabular-nums', textContent: formatCents(item.amount_cents) }), logBtn, delBtn)
            );
          })
        )
      );
    }

    openDialog('Recurring Monthly Bills', wrap);
  }

  async function loadPersonalPage(ctx) {
    const month = ctx.state.selectedMonth;
    const api = window.LedgerApi;

    document.getElementById('personal-month-label').textContent = formatMonthLabel(month);
    populateMonthSelect(document.getElementById('personal-month-select'), month);
    const exportLink = document.getElementById('export-csv-btn');
    exportLink.href = api.getExportCsvUrl(month);
    exportLink.download = `ledgerhub-expenses-${month}.csv`;

    const [budget, expensesData, summary, insightsData, recurringData] = await Promise.all([
      api.getBudget(month),
      api.getExpenses(month),
      api.getExpenseSummary(month),
      api.getInsights(month).catch(() => null),
      api.getRecurring(month).catch(() => ({ recurring: [] })),
    ]);

    currentExpenses = Array.isArray(expensesData?.expenses) ? expensesData.expenses : [];
    currentRecurring = Array.isArray(recurringData?.recurring) ? recurringData.recurring : [];
    document.getElementById('open-recurring-btn').textContent = `Recurring (${currentRecurring.length})`;

    // Update Budget Card
    hasBudgetLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const spentCents = Number(budget.spent_cents || 0);
    const limitCents = hasBudgetLimit ? Number(budget.limit_cents) : 0;
    const pct = Number(budget.percentUsed || 0);
    const warningState = budget.warningState || 'none';

    document.getElementById('budget-title').textContent = `Monthly Budget for ${formatMonthLabel(month)}`;
    document.getElementById('personal-budget-label').textContent = `Monthly Limit (${getCurrencySymbol()}):`;
    document.getElementById('personal-budget-limit').value = hasBudgetLimit ? (limitCents / 100).toFixed(2) : '';
    document.getElementById('clear-budget-btn').classList.toggle('hidden', !hasBudgetLimit);

    const editBudgetBtn = document.getElementById('edit-budget-btn');
    editBudgetBtn.textContent = hasBudgetLimit ? 'Edit Budget' : 'Set Budget';
    editBudgetBtn.setAttribute('aria-expanded', 'false');
    document.getElementById('budget-inline-form').classList.add('hidden');

    const kpiLine = document.getElementById('budget-spent-kpi');
    kpiLine.replaceChildren(
      document.createTextNode(formatCents(spentCents)),
      el('span', { className: 'kpi-sub', textContent: hasBudgetLimit ? ` / ${formatCents(limitCents)}` : ' spent · no monthly limit set' })
    );

    const sumText = document.getElementById('budget-summary-text');
    const track = document.getElementById('budget-track');
    const fill = document.getElementById('budget-fill');
    sumText.classList.toggle('hidden', !hasBudgetLimit);
    track.classList.toggle('hidden', !hasBudgetLimit);
    if (hasBudgetLimit) {
      const rem = limitCents - spentCents;
      sumText.textContent = rem >= 0 ? `${formatCents(rem)} remaining (${pct}% used)` : `${formatCents(Math.abs(rem))} over limit (${pct}% used)`;
      fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
      fill.className = `progress-fill ${warningState === 'over_limit' ? 'is-over over' : warningState === 'near_limit' ? 'is-warning warning' : ''}`.trim();
    }

    const banner = document.getElementById('budget-warning-banner');
    const showWarn = hasBudgetLimit && (warningState === 'near_limit' || warningState === 'over_limit');
    banner.classList.toggle('hidden', !showWarn);
    if (showWarn) {
      const isOver = warningState === 'over_limit';
      banner.className = isOver ? 'alert alert-error' : 'alert alert-warning';
      document.getElementById('budget-warning-icon').textContent = isOver ? 'error' : 'warning';
      document.getElementById('budget-warning-msg').textContent = isOver
        ? `You have reached or exceeded your budget for ${formatMonthLabel(month)} (${pct}% used).`
        : `Approaching your monthly budget limit (${pct}% used).`;
    }

    // Update Expenses Section
    const isEmpty = currentExpenses.length === 0;
    document.getElementById('expenses-empty').classList.toggle('hidden', !isEmpty);
    document.getElementById('expenses-empty-title').textContent = `No personal expenses recorded for ${formatMonthLabel(month)}.`;
    document.getElementById('expenses-toolbar').classList.toggle('hidden', isEmpty);
    document.getElementById('expenses-list').classList.toggle('hidden', isEmpty);
    if (isEmpty) {
      document.getElementById('expenses-list').replaceChildren();
      document.getElementById('expenses-title').textContent = 'Expenses (0)';
      document.getElementById('expenses-total').textContent = `Total ${formatCents(0)}`;
    } else {
      renderExpenseRows(ctx);
    }

    // Update Charts & Insights
    window.LedgerPersonalCharts.renderChartsAndInsights(summary, insightsData, month);
  }

  function mount(panel, ctx) {
    const budgetCard = panel.querySelector('#budget-card');
    if (budgetCard && !budgetCard.querySelector('.tile-wave')) {
      budgetCard.prepend(waveOverlay('rgba(255, 255, 255, 0.12)'));
    }
    const catFilterEl = getCatFilterEl();
    if (catFilterEl.options.length <= 1) {
      EXPENSE_CATEGORIES.forEach((cat) => catFilterEl.appendChild(el('option', { value: cat, textContent: cat })));
    }

    panel.querySelector('#personal-month-select').addEventListener('change', (e) => {
      if (!/^\d{4}-\d{2}$/.test(e.target.value)) return;
      ctx.state.selectedMonth = e.target.value;
      ctx.refreshAll();
    });

    panel.querySelector('#open-add-expense-btn').addEventListener('click', () => openExpenseModal(ctx));
    panel.querySelector('#expenses-empty-add-btn').addEventListener('click', () => openExpenseModal(ctx));
    panel.querySelector('#open-recurring-btn').addEventListener('click', () => openRecurringModal(ctx));

    const inlineForm = panel.querySelector('#budget-inline-form');
    const editBudgetBtn = panel.querySelector('#edit-budget-btn');
    const budgetError = panel.querySelector('#budget-error');
    const budgetInput = panel.querySelector('#personal-budget-limit');

    function toggleBudgetEditor(open) {
      inlineForm.classList.toggle('hidden', !open);
      editBudgetBtn.setAttribute('aria-expanded', String(open));
      editBudgetBtn.textContent = open ? 'Close' : hasBudgetLimit ? 'Edit Budget' : 'Set Budget';
      if (open) {
        setFormError(budgetError, '');
        budgetInput.focus();
      }
    }

    editBudgetBtn.addEventListener('click', () => toggleBudgetEditor(inlineForm.classList.contains('hidden')));
    panel.querySelector('#cancel-budget-btn').addEventListener('click', () => toggleBudgetEditor(false));

    panel.querySelector('#clear-budget-btn').addEventListener('click', () => {
      confirmDialog({
        title: 'Clear Monthly Budget?',
        message: `Remove the monthly budget limit for ${formatMonthLabel(ctx.state.selectedMonth)}? Your logged expenses will stay.`,
        confirmLabel: 'Clear Limit',
        confirmBusyLabel: 'Clearing...',
        onConfirm: async () => {
          await window.LedgerApi.deleteBudget(ctx.state.selectedMonth);
          announce('Monthly budget limit cleared.', 'info');
          await ctx.refreshAll();
        },
      });
    });

    inlineForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(budgetError, '');
      const cents = parseDollarsToCents(budgetInput.value, { allowZero: true });
      if (!Number.isInteger(cents) || cents < 0) {
        setFormError(budgetError, 'Please enter a valid non-negative amount.');
        budgetInput.focus();
        return;
      }
      const saveBtn = panel.querySelector('#save-budget-btn');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.setBudget({ month: ctx.state.selectedMonth, limit_cents: cents });
        announce('Monthly budget saved.', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(budgetError, err.message || 'Could not update budget.');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    });

    panel.querySelector('#personal-search-input').addEventListener('input', () => renderExpenseRows(ctx));
    catFilterEl.addEventListener('change', () => renderExpenseRows(ctx));
    panel.querySelector('#personal-sort-select').addEventListener('change', () => renderExpenseRows(ctx));

    const chartsTabBtn = panel.querySelector('#tab-charts-btn');
    const advisorTabBtn = panel.querySelector('#tab-advisor-btn');
    const chartsPanel = panel.querySelector('#charts-panel');
    const advisorPanel = panel.querySelector('#advisor-panel');

    function switchInsightsTab(showAdvisor) {
      chartsTabBtn.classList.toggle('active', !showAdvisor);
      chartsTabBtn.setAttribute('aria-pressed', String(!showAdvisor));
      advisorTabBtn.classList.toggle('active', showAdvisor);
      advisorTabBtn.setAttribute('aria-pressed', String(showAdvisor));
      chartsPanel.classList.toggle('hidden', showAdvisor);
      advisorPanel.classList.toggle('hidden', !showAdvisor);
    }
    chartsTabBtn.addEventListener('click', () => switchInsightsTab(false));
    advisorTabBtn.addEventListener('click', () => switchInsightsTab(true));

    panel.querySelector('#advisor-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const qInput = panel.querySelector('#ai-advisor-question');
      const question = qInput.value.trim();
      if (!question) return;
      const askBtn = panel.querySelector('#ask-advisor-btn');
      const answerBox = panel.querySelector('#advisor-answer');
      askBtn.disabled = true;
      askBtn.textContent = 'Thinking...';
      try {
        const res = await window.LedgerApi.askInsights({ month: ctx.state.selectedMonth, question });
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
  }

  window.LedgerViews.personal = { mount, refresh: loadPersonalPage };
})();
