(function () {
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
    const {
      EXPENSE_CATEGORIES,
      el,
      makeField,
      setFormError,
      getTodayDate,
      getCurrencySymbol,
      announce,
      openDialog,
      closeDialog,
    } = window.LedgerUtils;
    const api = window.LedgerApi;
    const isEdit = Boolean(existingExpense);

    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    const amountInput = el('input', {
      id: 'personal-expense-amount',
      name: 'amount',
      type: 'text',
      inputmode: 'decimal',
      value: isEdit ? (Number(existingExpense.amount_cents) / 100).toFixed(2) : '',
      placeholder: '14.75',
      className: 'tabular-nums',
      required: true,
    });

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

    const dateInput = el('input', {
      id: 'personal-expense-date',
      name: 'expense_date',
      type: 'date',
      value: isEdit ? existingExpense.expense_date : getTodayDate(),
      required: true,
    });

    const noteInput = el('input', {
      id: 'personal-expense-note',
      name: 'note',
      type: 'text',
      value: isEdit ? existingExpense.note || '' : '',
      placeholder: 'Optional note (e.g. Hall lunch)',
    });

    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });
    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary',
      textContent: isEdit ? 'Update Expense' : 'Save Expense',
    });

    const actions = el('div', { className: 'modal-actions' }, cancelBtn, submitBtn);

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      makeField(`Amount (${getCurrencySymbol()})`, amountInput),
      makeField('Category', categorySelect),
      makeField('Date', dateInput),
      makeField('Note (Optional)', noteInput),
      actions
    );

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      setFormError(errorBox, '');

      const { cents, error } = parseAmountCents(amountInput.value, { allowZero: false });
      if (error) {
        setFormError(errorBox, error);
        amountInput.focus();
        return;
      }

      const category = categorySelect.value.trim();
      const expenseDate = dateInput.value.trim();
      if (!category) {
        setFormError(errorBox, 'Please select a category.');
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
        setFormError(errorBox, 'Please choose a valid date.');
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
        await window.LedgerViews.personal.render(containerEl, ctx);
      } catch (err) {
        if (isAuthError(err)) {
          closeDialog();
          if (ctx && typeof ctx.refreshAll === 'function') {
            await ctx.refreshAll();
          }
          return;
        }
        setFormError(errorBox, err.message || 'Could not save expense.');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Update Expense' : 'Save Expense';
      }
    });

    openDialog(isEdit ? 'Edit Expense' : 'Add Expense', form);
    amountInput.focus();
  }

  function openAddRecurringDialog(containerEl, ctx) {
    const {
      EXPENSE_CATEGORIES,
      el,
      makeField,
      setFormError,
      getCurrencySymbol,
      parseDollarsToCents,
      openDialog,
      closeDialog,
      announce,
    } = window.LedgerUtils;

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
      makeField('Bill Title', titleInput),
      el(
        'div',
        { className: 'grid-2-tight' },
        makeField(`Amount (${getCurrencySymbol()})`, amtInput),
        makeField('Day of Month (1-31)', dayInput)
      ),
      makeField('Category', catSelect),
      submitBtn
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const title = titleInput.value.trim();
      const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
      const day = Number(dayInput.value);
      if (!title) {
        setFormError(errorBox, 'Bill title is required.');
        return;
      }
      if (!Number.isInteger(cents) || cents <= 0) {
        setFormError(errorBox, 'Enter a valid amount greater than 0.');
        return;
      }
      if (!Number.isInteger(day) || day < 1 || day > 31) {
        setFormError(errorBox, 'Day of month must be 1 to 31.');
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
        await window.LedgerViews.personal.render(containerEl, ctx);
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save recurring bill.');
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
                        await window.LedgerViews.personal.render(containerEl, ctx);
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
                    await window.LedgerViews.personal.render(containerEl, ctx);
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
      { className: 'col-stack' },
      el('div', { className: 'row-between' },
        el('span', { className: 'muted', style: 'font-size: 12.5px;', textContent: `Templates for ${formatMonthLabel(month)}` }),
        addRecBtn
      ),
      body
    );

    openDialog('Recurring Monthly Bills', wrap);
  }

  window.LedgerPersonalModals = {
    openExpenseDialog,
    openRecurringBillsDialog,
  };
})();
