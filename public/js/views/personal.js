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

  function openAddExpenseModal(containerEl, ctx) {
    const { el, getTodayDate, announce, openDialog, closeDialog } = window.LedgerUtils;
    const api = window.LedgerApi;

    const errorBox = el('div', { className: 'alert alert-error hidden' });
    errorBox.setAttribute('role', 'alert');

    const amountInput = el('input', {
      id: 'personal-expense-amount',
      name: 'amount',
      type: 'text',
      placeholder: '14.75',
      className: 'tabular-nums',
      required: true,
    });
    amountInput.setAttribute('inputmode', 'decimal');
    const amountLabel = el('label', { textContent: 'Amount ($)' });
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
    const categoryLabel = el('label', { textContent: 'Category' });
    categoryLabel.htmlFor = 'personal-expense-category';
    const categoryField = el('div', { className: 'field' }, categoryLabel, categorySelect);

    const dateInput = el('input', {
      id: 'personal-expense-date',
      name: 'expense_date',
      type: 'date',
      value: getTodayDate(),
      required: true,
    });
    const dateLabel = el('label', { textContent: 'Date' });
    dateLabel.htmlFor = 'personal-expense-date';
    const dateField = el('div', { className: 'field' }, dateLabel, dateInput);

    const noteInput = el('input', {
      id: 'personal-expense-note',
      name: 'note',
      type: 'text',
      placeholder: 'Optional note (e.g. Trader Joe’s groceries)',
    });
    const noteLabel = el('label', { textContent: 'Note (optional)' });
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
      textContent: 'Add Expense',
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
        errorBox.textContent = 'Please choose a valid date.';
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
        const expenseMonth = expenseDate.slice(0, 7);
        if (ctx && ctx.state && expenseMonth !== ctx.state.selectedMonth) {
          ctx.state.selectedMonth = expenseMonth;
        }
        closeDialog();
        announce('Expense added.', 'success');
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
        submitBtn.textContent = 'Add Expense';
      }
    });

    openDialog('Add Personal Expense', form);
    amountInput.focus();
  }

  function buildBudgetCard(budget, month, containerEl, ctx) {
    const { el, formatCents, announce } = window.LedgerUtils;
    const api = window.LedgerApi;

    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const spentCents = Number(budget.spent_cents || 0);
    const limitCents = hasLimit ? Number(budget.limit_cents) : null;
    const percentUsed = Number(budget.percentUsed || 0);
    const warningState = budget.warningState || 'none';

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '12px';

    const headerRow = el('div', {});
    headerRow.style.display = 'flex';
    headerRow.style.justifyContent = 'space-between';
    headerRow.style.alignItems = 'center';
    headerRow.style.flexWrap = 'wrap';
    headerRow.style.gap = '10px';

    const title = el('h3', { textContent: `Monthly Budget · ${formatMonthLabel(month)}` });
    title.style.margin = '0';

    const editToggleBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: hasLimit ? 'Edit Budget' : 'Set Budget',
    });
    editToggleBtn.setAttribute('aria-expanded', 'false');

    headerRow.appendChild(title);
    headerRow.appendChild(editToggleBtn);
    card.appendChild(headerRow);

    const kpiLine = el('p', { className: 'kpi tabular-nums' });
    kpiLine.style.margin = '0';
    kpiLine.appendChild(document.createTextNode(formatCents(spentCents)));
    kpiLine.appendChild(
      el('span', {
        className: 'kpi-sub',
        textContent: hasLimit ? ` / ${formatCents(limitCents)}` : ' spent · No monthly limit set',
      })
    );
    card.appendChild(kpiLine);

    if (hasLimit) {
      const track = el('div', { className: 'progress-track' });
      track.style.width = '100%';
      track.style.height = '12px';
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
      const summaryLine = el('p', {
        className: 'muted tabular-nums',
        textContent:
          remaining >= 0
            ? `${percentUsed}% of monthly budget used · ${formatCents(remaining)} remaining`
            : `${percentUsed}% of monthly budget used · ${formatCents(Math.abs(remaining))} over limit`,
      });
      summaryLine.style.margin = '0';
      summaryLine.style.fontSize = '0.875rem';
      card.appendChild(summaryLine);

      if (warningState === 'near_limit' || warningState === 'over_limit') {
        const isOver = warningState === 'over_limit';
        const banner = el('div', {
          className: isOver ? 'alert alert-error' : 'alert alert-warning',
          textContent: isOver
            ? `You have reached or exceeded your budget for ${formatMonthLabel(month)} (${percentUsed}% used).`
            : `Heads up: you have used ${percentUsed}% of your budget for ${formatMonthLabel(month)}.`,
        });
        banner.style.marginBottom = '0';
        if (!isOver) {
          banner.style.backgroundColor = 'var(--warning-bg, #FFFBEB)';
          banner.style.color = 'var(--warning, #D97706)';
          banner.style.border = '1px solid #FDE68A';
        }
        card.appendChild(banner);
      }
    }

    const budgetError = el('div', { className: 'alert alert-error hidden' });
    budgetError.setAttribute('role', 'alert');
    budgetError.style.marginBottom = '0';

    const budgetInput = el('input', {
      id: 'personal-budget-limit',
      name: 'limit',
      type: 'text',
      value: hasLimit ? formatCentsForInput(limitCents) : '',
      placeholder: '400.00',
      className: 'tabular-nums',
    });
    budgetInput.setAttribute('inputmode', 'decimal');

    const budgetLabel = el('label', { textContent: 'Monthly Limit ($)' });
    budgetLabel.htmlFor = 'personal-budget-limit';

    const saveBudgetBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-sm',
      textContent: 'Save Budget',
    });

    const cancelBudgetBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Cancel',
    });

    const inputRow = el('div', {}, budgetInput, saveBudgetBtn, cancelBudgetBtn);
    inputRow.style.display = 'flex';
    inputRow.style.flexWrap = 'wrap';
    inputRow.style.alignItems = 'center';
    inputRow.style.gap = '10px';
    budgetInput.style.flex = '1 1 160px';
    budgetInput.style.maxWidth = '240px';

    const budgetField = el('div', { className: 'field' }, budgetLabel, inputRow);

    const inlineForm = el('form', { className: 'form-stack hidden' }, budgetError, budgetField);
    inlineForm.style.paddingTop = '12px';
    inlineForm.style.borderTop = '1px solid var(--border-subtle, #E2E8F0)';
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
      const currentlyHidden = inlineForm.classList.contains('hidden');
      setEditorOpen(currentlyHidden);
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
        saveBudgetBtn.textContent = 'Save Budget';
      }
    });

    card.appendChild(inlineForm);
    return card;
  }

  function buildExpensesListCard(expenses, month, containerEl, ctx) {
    const { el, formatCents, announce } = window.LedgerUtils;
    const api = window.LedgerApi;
    const items = Array.isArray(expenses) ? expenses : [];
    const totalCents = items.reduce((sum, exp) => sum + Number(exp.amount_cents || 0), 0);

    const card = el('article', { className: 'card' });
    card.style.display = 'flex';
    card.style.flexDirection = 'column';
    card.style.gap = '14px';

    const header = el('div', {});
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'baseline';
    header.style.flexWrap = 'wrap';
    header.style.gap = '8px';

    const title = el('h3', {
      textContent: `Expenses (${items.length})`,
    });
    title.style.margin = '0';

    const totalEl = el('span', {
      className: 'muted tabular-nums',
      textContent: `Total: ${formatCents(totalCents)}`,
    });
    totalEl.style.fontWeight = '600';

    header.appendChild(title);
    header.appendChild(totalEl);
    card.appendChild(header);

    if (items.length === 0) {
      const emptyBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        textContent: '+ Add Expense',
      });
      emptyBtn.addEventListener('click', () => openAddExpenseModal(containerEl, ctx));

      const emptyBox = el(
        'div',
        { className: 'empty-state' },
        el('p', { textContent: `No personal expenses recorded for ${formatMonthLabel(month)}.` }),
        el('p', {
          className: 'muted',
          textContent: 'Log a coffee, meal, or textbook to start tracking this month.',
        }),
        emptyBtn
      );
      emptyBox.style.padding = '32px 16px';
      emptyBox.style.textAlign = 'center';
      emptyBox.style.border = '1px dashed var(--border-strong, #CBD5E1)';
      emptyBox.style.borderRadius = 'var(--radius-sm, 8px)';
      emptyBox.style.backgroundColor = 'var(--bg-page, #F8FAFC)';

      card.appendChild(emptyBox);
      return card;
    }

    const list = el('ul');
    list.style.listStyle = 'none';
    list.style.margin = '0';
    list.style.padding = '0';

    items.forEach((expense, idx) => {
      const categoryPill = el('span', {
        className: 'badge',
        textContent: expense.category,
      });
      categoryPill.style.backgroundColor = 'var(--bg-muted, #F1F5F9)';
      categoryPill.style.color = 'var(--text-secondary, #475569)';

      const dateSpan = el('span', {
        className: 'muted',
        textContent: formatDateLabel(expense.expense_date),
      });
      dateSpan.style.fontSize = '0.8125rem';

      const topMeta = el('div', {}, categoryPill, dateSpan);
      topMeta.style.display = 'flex';
      topMeta.style.flexWrap = 'wrap';
      topMeta.style.alignItems = 'center';
      topMeta.style.gap = '8px';

      const noteText = expense.note && expense.note.trim() ? expense.note.trim() : '';
      const leftCol = el('div', {}, topMeta);
      leftCol.style.display = 'flex';
      leftCol.style.flexDirection = 'column';
      leftCol.style.gap = '6px';
      leftCol.style.minWidth = '0';

      if (noteText) {
        const noteEl = el('p', { textContent: noteText });
        noteEl.style.margin = '0';
        noteEl.style.fontWeight = '500';
        noteEl.style.color = 'var(--text-primary, #0F172A)';
        leftCol.appendChild(noteEl);
      }

      const amountEl = el('span', {
        className: 'tabular-nums',
        textContent: formatCents(expense.amount_cents),
      });
      amountEl.style.fontWeight = '700';
      amountEl.style.fontSize = '1.0625rem';
      amountEl.style.textAlign = 'right';

      const deleteBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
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

      const rightCol = el('div', {}, amountEl, deleteBtn);
      rightCol.style.display = 'flex';
      rightCol.style.alignItems = 'center';
      rightCol.style.gap = '12px';
      rightCol.style.flexShrink = '0';

      const row = el('li', {}, leftCol, rightCol);
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.alignItems = 'center';
      row.style.flexWrap = 'wrap';
      row.style.gap = '12px';
      row.style.padding = '14px 0';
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
    const { el, getCurrentMonth } = window.LedgerUtils;
    const api = window.LedgerApi;

    if (ctx && ctx.state && !ctx.state.selectedMonth) {
      ctx.state.selectedMonth = getCurrentMonth();
    }
    const month = (ctx && ctx.state && ctx.state.selectedMonth) || getCurrentMonth();

    containerEl.replaceChildren(
      el('div', { className: 'card muted', textContent: 'Loading personal expenses...' })
    );

    try {
      const [budget, expensesData] = await Promise.all([
        api.getBudget(month),
        api.getExpenses(month),
      ]);

      if (token !== activeRenderToken || !containerEl.isConnected) {
        return;
      }

      const heading = el('h2', { textContent: 'Personal Expenses & Budget' });
      heading.setAttribute('tabindex', '-1');
      const subtitle = el('p', {
        className: 'muted',
        textContent: 'Track your monthly spending and stay ahead of your budget limit.',
      });
      subtitle.style.margin = '4px 0 0 0';
      const titleBlock = el('div', {}, heading, subtitle);

      const monthInput = el('input', {
        id: 'personal-month-select',
        type: 'month',
        value: month,
      });
      monthInput.setAttribute('aria-label', 'Select month');
      monthInput.style.minHeight = '44px';
      monthInput.style.padding = '8px 12px';
      monthInput.style.border = '1px solid var(--border-strong, #CBD5E1)';
      monthInput.style.borderRadius = 'var(--radius-sm, 8px)';
      monthInput.style.backgroundColor = 'var(--bg-card, #FFFFFF)';
      monthInput.style.font = 'inherit';

      monthInput.addEventListener('change', () => {
        if (!/^\d{4}-\d{2}$/.test(monthInput.value)) {
          return;
        }
        if (ctx && ctx.state) {
          ctx.state.selectedMonth = monthInput.value;
        }
        render(containerEl, ctx);
      });

      const addBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary',
        textContent: '+ Add Expense',
      });
      addBtn.addEventListener('click', () => openAddExpenseModal(containerEl, ctx));

      const controls = el('div', {}, monthInput, addBtn);
      controls.style.display = 'flex';
      controls.style.flexWrap = 'wrap';
      controls.style.alignItems = 'center';
      controls.style.gap = '10px';

      const topBar = el('div', { className: 'dashboard-header' }, titleBlock, controls);
      topBar.style.display = 'flex';
      topBar.style.justifyContent = 'space-between';
      topBar.style.alignItems = 'center';
      topBar.style.flexWrap = 'wrap';
      topBar.style.gap = '14px';

      const budgetCard = buildBudgetCard(budget, month, containerEl, ctx);
      const expensesCard = buildExpensesListCard(
        expensesData?.expenses,
        month,
        containerEl,
        ctx
      );

      const stack = el('div', {}, topBar, budgetCard, expensesCard);
      stack.style.display = 'flex';
      stack.style.flexDirection = 'column';
      stack.style.gap = '20px';

      containerEl.replaceChildren(stack);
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
