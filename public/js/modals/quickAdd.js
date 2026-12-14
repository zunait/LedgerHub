(function () {
  // Shared Expense / Recurring Panel (used inside 3-mode Quick Add & Spending "+ Add Expense")
  function mountExpenseOrRecurringPanel(formContainer, errorBox, activeCtx) {
    const {
      EXPENSE_CATEGORIES,
      el,
      formatCents,
      getCurrencySymbol,
      getTodayDate,
      parseDollarsToCents,
      setFormError,
      announce,
      closeDialog,
    } = window.LedgerUtils;

    const sym = getCurrencySymbol();
    let subMode = 'one-time';
    let cachedRecurring = null;

    const oneTimeBtn = el('button', { type: 'button', className: 'tab-btn active', textContent: 'One-time' });
    const recurringBtn = el('button', { type: 'button', className: 'tab-btn', textContent: 'Recurring' });
    oneTimeBtn.setAttribute('aria-pressed', 'true');
    recurringBtn.setAttribute('aria-pressed', 'false');
    const toggleWrap = el('div', { className: 'tab-row', role: 'group', 'aria-label': 'Expense frequency' }, oneTimeBtn, recurringBtn);
    const bodySlot = el('div', { className: 'form-stack', style: 'flex: 1;' });

    function renderOneTimeForm() {
      const amtInput = el('input', {
        id: 'qa-exp-amt',
        type: 'text',
        inputmode: 'decimal',
        placeholder: '250.00',
        className: 'tabular-nums',
        required: true,
      });
      const catSelect = el('select', { id: 'qa-exp-cat' });
      EXPENSE_CATEGORIES.forEach((c) => catSelect.appendChild(el('option', { value: c, textContent: c })));
      const dateInput = el('input', { id: 'qa-exp-date', type: 'date', value: getTodayDate(), required: true });
      const noteInput = el('input', { id: 'qa-exp-note', type: 'text', placeholder: 'e.g. Hall lunch or snacks' });
      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Save Expense' });

      const form = el(
        'form',
        { className: 'form-stack', novalidate: true, style: 'flex: 1;' },
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-amt', textContent: `Amount (${sym})` }), amtInput),
        el(
          'div',
          { className: 'grid-2-tight' },
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-cat', textContent: 'Category' }), catSelect),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-date', textContent: 'Date' }), dateInput)
        ),
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-note', textContent: 'Note (Optional)' }), noteInput),
        el('div', { style: 'margin-top: auto;' }, saveBtn)
      );

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        setFormError(errorBox, '');
        const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
        if (!Number.isInteger(cents) || cents <= 0) {
          setFormError(errorBox, 'Enter a valid amount greater than 0.');
          amtInput.focus();
          return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) {
          setFormError(errorBox, 'Please choose a valid date.');
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
          await window.LedgerApi.createExpense({
            amount_cents: cents,
            category: catSelect.value,
            expense_date: dateInput.value,
            note: noteInput.value.trim(),
          });
          activeCtx.state.selectedMonth = dateInput.value.slice(0, 7);
          closeDialog();
          announce('Expense saved.', 'success');
          await activeCtx.refreshAll();
        } catch (err) {
          setFormError(errorBox, err.message || 'Could not save expense.');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Expense';
        }
      });

      bodySlot.replaceChildren(form);
    }

    async function renderRecurringForm() {
      const month = activeCtx.state.selectedMonth;
      const titleInput = el('input', { id: 'qa-rec-title', type: 'text', placeholder: 'e.g. Hostel Seat Rent', required: true });
      const amtInput = el('input', { id: 'qa-rec-amt', type: 'text', inputmode: 'decimal', placeholder: '3500.00', className: 'tabular-nums', required: true });
      const dayInput = el('input', { id: 'qa-rec-day', type: 'number', min: '1', max: '31', value: '5', className: 'tabular-nums', required: true });
      const catSelect = el('select', { id: 'qa-rec-cat' });
      EXPENSE_CATEGORIES.forEach((c) => catSelect.appendChild(el('option', { value: c, textContent: c })));
      catSelect.value = 'Rent & Utilities';
      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Save Recurring Bill' });

      const form = el(
        'form',
        { className: 'form-stack', novalidate: true },
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-rec-title', textContent: 'Bill Title' }), titleInput),
        el(
          'div',
          { className: 'grid-2-tight' },
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-rec-amt', textContent: `Amount (${sym})` }), amtInput),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-rec-day', textContent: 'Day (1-31)' }), dayInput)
        ),
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-rec-cat', textContent: 'Category' }), catSelect),
        saveBtn
      );

      const listBox = el('div', { className: 'drawer-section' }, el('p', { className: 'muted', style: 'margin: 0; font-size: 0.78rem;', textContent: 'Loading saved recurring bills...' }));

      const paintRecurringList = (items) => {
        if (!items || items.length === 0) {
          listBox.replaceChildren(
            el('p', { className: 'muted', style: 'margin: 0; font-size: 0.78rem;', textContent: 'No monthly templates saved yet.' })
          );
          return;
        }
        listBox.replaceChildren(
          el('div', { style: 'font-size: 0.78rem; font-weight: 700; color: var(--ink-sub);', textContent: `Saved Monthly Bills (${items.length})` }),
          ...items.map((item) => {
            const logBtn = item.loggedThisMonth
              ? el('span', { className: 'badge badge-confirmed', textContent: 'Logged' })
              : el('button', {
                  type: 'button',
                  className: 'chip-btn main',
                  textContent: 'Log Now',
                  onClick: async () => {
                    logBtn.disabled = true;
                    try {
                      await window.LedgerApi.logRecurring(item.id, month);
                      closeDialog();
                      announce(`Logged "${item.title}" for ${month}`, 'success');
                      await activeCtx.refreshAll();
                    } catch (err) {
                      setFormError(errorBox, err.message || 'Could not log recurring bill.');
                      logBtn.disabled = false;
                    }
                  },
                });
            const delBtn = el('button', {
              type: 'button',
              className: 'chip-btn danger',
              textContent: 'Delete',
              onClick: async () => {
                delBtn.disabled = true;
                try {
                  await window.LedgerApi.deleteRecurring(item.id);
                  cachedRecurring = (cachedRecurring || []).filter((x) => x.id !== item.id);
                  paintRecurringList(cachedRecurring);
                  announce('Recurring bill removed.', 'info');
                  await activeCtx.refreshAll();
                } catch (err) {
                  setFormError(errorBox, err.message || 'Could not delete recurring bill.');
                  delBtn.disabled = false;
                }
              },
            });
            return el(
              'div',
              { className: 'sub-tile', style: 'flex-wrap: wrap; gap: 8px;' },
              el(
                'div',
                {},
                el('strong', { style: 'font-size: 0.8125rem;', textContent: item.title }),
                el('div', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: `${formatCents(item.amount_cents)} · Day ${item.day_of_month}` })
              ),
              el('div', { className: 'row-actions', style: 'gap: 6px;' }, logBtn, delBtn)
            );
          })
        );
      };

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        setFormError(errorBox, '');
        const title = titleInput.value.trim();
        const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
        const day = Number(dayInput.value);
        if (!title) {
          setFormError(errorBox, 'Bill title is required.');
          titleInput.focus();
          return;
        }
        if (!Number.isInteger(cents) || cents <= 0) {
          setFormError(errorBox, 'Enter a valid amount greater than 0.');
          amtInput.focus();
          return;
        }
        if (!Number.isInteger(day) || day < 1 || day > 31) {
          setFormError(errorBox, 'Day of month must be 1 to 31.');
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
          await window.LedgerApi.createRecurring({
            title,
            amount_cents: cents,
            category: catSelect.value,
            day_of_month: day,
          });
          closeDialog();
          announce('Recurring bill added.', 'success');
          await activeCtx.refreshAll();
        } catch (err) {
          setFormError(errorBox, err.message || 'Could not save recurring bill.');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Recurring Bill';
        }
      });

      bodySlot.replaceChildren(form, listBox);

      if (cachedRecurring) {
        paintRecurringList(cachedRecurring);
      } else {
        try {
          const res = await window.LedgerApi.getRecurring(month);
          cachedRecurring = Array.isArray(res?.recurring) ? res.recurring : [];
          if (subMode === 'recurring') paintRecurringList(cachedRecurring);
        } catch {
          if (subMode === 'recurring') paintRecurringList([]);
        }
      }
    }

    function switchSubMode(next) {
      if (subMode === next) return;
      subMode = next;
      setFormError(errorBox, '');
      const isOneTime = next === 'one-time';
      oneTimeBtn.classList.toggle('active', isOneTime);
      recurringBtn.classList.toggle('active', !isOneTime);
      oneTimeBtn.setAttribute('aria-pressed', String(isOneTime));
      recurringBtn.setAttribute('aria-pressed', String(!isOneTime));
      if (isOneTime) renderOneTimeForm();
      else renderRecurringForm();
    }

    oneTimeBtn.addEventListener('click', () => switchSubMode('one-time'));
    recurringBtn.addEventListener('click', () => switchSubMode('recurring'));

    renderOneTimeForm();
    formContainer.replaceChildren(el('div', { className: 'form-stack', style: 'flex: 1;' }, toggleWrap, bodySlot));
  }

  function openAddExpenseDialog(activeCtx) {
    const { el, openDialog } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const formContainer = el('div', { className: 'qa-form-body' });
    const wrapper = el('div', { className: 'form-stack' }, errorBox, formContainer);
    mountExpenseOrRecurringPanel(formContainer, errorBox, activeCtx);
    openDialog('Add Expense', wrapper);
  }

  // 3-Mode Quick Add Modal (Expense | Loan | Goal)
  async function openQuickAddModal(initialMode = 'expense', activeCtx, preselectedGoalId = null) {
    const {
      el,
      getCurrencySymbol,
      getTodayDate,
      parseDollarsToCents,
      setFormError,
      announce,
      openDialog,
      closeDialog,
    } = window.LedgerUtils;

    const validModes = ['expense', 'iou', 'goal'];
    let currentMode = validModes.includes(initialMode) ? initialMode : 'expense';
    let cachedGoals = null;
    let renderSeq = 0;

    // Prefetch goals silently so switching modal tabs is instant.
    const prefetchGoals = window.LedgerApi.getGoals(activeCtx?.state?.selectedMonth)
      .then((res) => {
        cachedGoals = res?.goals || [];
      })
      .catch(() => {});

    const segTabs = el('div', { className: 'seg-tabs', role: 'tablist' });
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const formContainer = el('div', { className: 'qa-form-body' });
    const wrapper = el('div', { className: 'form-stack' }, segTabs, errorBox, formContainer);

    function renderExpenseMode() {
      mountExpenseOrRecurringPanel(formContainer, errorBox, activeCtx);
    }

    function renderIouMode(sym) {
      let direction = 'lent';
      const lentBtn = el('button', { type: 'button', className: 'tab-btn active', textContent: 'I Lent' });
      const borrowedBtn = el('button', { type: 'button', className: 'tab-btn', textContent: 'I Borrowed' });
      const dirWrap = el('div', { className: 'tab-row' }, lentBtn, borrowedBtn);

      lentBtn.addEventListener('click', () => {
        direction = 'lent';
        lentBtn.classList.add('active');
        borrowedBtn.classList.remove('active');
      });
      borrowedBtn.addEventListener('click', () => {
        direction = 'borrowed';
        borrowedBtn.classList.add('active');
        lentBtn.classList.remove('active');
      });

      const friendInput = el('input', { id: 'qa-iou-friend', type: 'text', placeholder: 'e.g. Tariq', required: true });
      const amtInput = el('input', { id: 'qa-iou-amt', type: 'text', inputmode: 'decimal', placeholder: '350.00', className: 'tabular-nums', required: true });
      const dueInput = el('input', { id: 'qa-iou-due', type: 'date', value: getTodayDate(), required: true });
      const noteInput = el('input', { id: 'qa-iou-note', type: 'text', placeholder: 'Optional note (e.g. Bus fare)' });
      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Log Friend Loan' });

      const form = el(
        'form',
        { className: 'form-stack', novalidate: true },
        dirWrap,
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-friend', textContent: "Friend's Name" }), friendInput),
        el(
          'div',
          { className: 'grid-2-tight' },
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-amt', textContent: `Amount (${sym})` }), amtInput),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-due', textContent: 'Due Date' }), dueInput)
        ),
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-note', textContent: 'Note (Optional)' }), noteInput),
        saveBtn
      );

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        setFormError(errorBox, '');
        const friend = friendInput.value.trim();
        if (!friend) {
          setFormError(errorBox, "Please enter friend's name.");
          friendInput.focus();
          return;
        }
        const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
        if (!Number.isInteger(cents) || cents <= 0) {
          setFormError(errorBox, 'Enter a valid amount greater than 0.');
          amtInput.focus();
          return;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        try {
          await window.LedgerApi.createLoan({
            direction,
            counterparty_name: friend,
            amount_cents: cents,
            due_date: dueInput.value,
            note: noteInput.value.trim(),
          });
          closeDialog();
          announce('Loan logged.', 'success');
          await activeCtx.refreshAll();
        } catch (err) {
          setFormError(errorBox, err.message || 'Could not log loan.');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Log Friend Loan';
        }
      });

      formContainer.replaceChildren(form);
    }

    async function renderGoalMode(sym, seq) {
      if (!cachedGoals) {
        try {
          await prefetchGoals;
          if (!cachedGoals) {
            const res = await window.LedgerApi.getGoals(activeCtx.state.selectedMonth);
            cachedGoals = res.goals || [];
          }
        } catch (err) {
          if (seq !== renderSeq) return;
          setFormError(errorBox, err.message || 'Could not load goals.');
          formContainer.replaceChildren();
          return;
        }
      }
      if (seq !== renderSeq) return;

      let creatingNew = cachedGoals.length === 0;
      const renderGoalSubform = () => {
        setFormError(errorBox, '');
        if (creatingNew) {
          const titleInput = el('input', { id: 'qa-goal-new-title', type: 'text', placeholder: 'e.g. Laptop Savings Goal', required: true });
          const targetInput = el('input', { id: 'qa-goal-new-target', type: 'text', inputmode: 'decimal', placeholder: '50000.00', className: 'tabular-nums', required: true });
          const depositInput = el('input', { id: 'qa-goal-new-deposit', type: 'text', inputmode: 'decimal', placeholder: '1500.00 (Optional)', className: 'tabular-nums' });
          const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Create Goal & Save' });
          const backBtn =
            cachedGoals.length > 0
              ? el('button', {
                  type: 'button',
                  className: 'link-action',
                  textContent: 'Back to existing goals',
                  onClick: () => {
                    creatingNew = false;
                    renderGoalSubform();
                  },
                })
              : null;

          const form = el(
            'form',
            { className: 'form-stack', novalidate: true },
            el(
              'div',
              { className: 'field' },
              el('div', { className: 'field-head' }, el('label', { htmlFor: 'qa-goal-new-title', textContent: 'Goal Name' }), backBtn),
              titleInput
            ),
            el(
              'div',
              { className: 'grid-2-tight' },
              el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-new-target', textContent: `Target (${sym})` }), targetInput),
              el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-new-deposit', textContent: `Save Now (${sym})` }), depositInput)
            ),
            submitBtn
          );

          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            setFormError(errorBox, '');
            const title = titleInput.value.trim();
            if (!title) {
              setFormError(errorBox, 'Please enter a goal name.');
              titleInput.focus();
              return;
            }
            const targetCents = parseDollarsToCents(targetInput.value, { allowZero: false });
            if (!Number.isInteger(targetCents) || targetCents <= 0) {
              setFormError(errorBox, 'Enter a valid target amount greater than 0.');
              targetInput.focus();
              return;
            }
            const depositRaw = depositInput.value.trim();
            const depositCents = depositRaw ? parseDollarsToCents(depositRaw, { allowZero: false }) : 0;
            if (depositRaw && (!Number.isInteger(depositCents) || depositCents <= 0)) {
              setFormError(errorBox, 'Initial deposit must be a valid positive amount.');
              depositInput.focus();
              return;
            }

            submitBtn.disabled = true;
            submitBtn.textContent = 'Saving...';
            try {
              const created = await window.LedgerApi.createGoal({ title, target_cents: targetCents });
              if (depositCents > 0 && created?.goal?.id) {
                await window.LedgerApi.contributeGoal(created.goal.id, {
                  amount_cents: depositCents,
                  contributed_date: getTodayDate(),
                  note: 'Initial goal deposit',
                });
              }
              closeDialog();
              announce(`Goal "${title}" saved.`, 'success');
              await activeCtx.refreshAll();
            } catch (err) {
              setFormError(errorBox, err.message || 'Could not create goal.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create Goal & Save';
            }
          });

          formContainer.replaceChildren(form);
          return;
        }

        const goalSelect = el('select', { id: 'qa-goal-select' });
        cachedGoals.forEach((g) => {
          goalSelect.appendChild(el('option', { value: String(g.id), textContent: `${g.title} (${g.percent}%)` }));
        });
        if (preselectedGoalId) {
          goalSelect.value = String(preselectedGoalId);
        }

        const amtInput = el('input', { id: 'qa-goal-amt', type: 'text', inputmode: 'decimal', placeholder: '1500.00', className: 'tabular-nums', required: true });
        const dateInput = el('input', { id: 'qa-goal-date', type: 'date', value: getTodayDate(), required: true });
        const noteInput = el('input', { id: 'qa-goal-note', type: 'text', placeholder: 'Set aside from monthly budget' });
        const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Set Aside for Goal' });

        const newBtn = el('button', {
          type: 'button',
          className: 'link-action',
          textContent: '+ Create new goal',
          onClick: () => {
            creatingNew = true;
            renderGoalSubform();
          },
        });

        const form = el(
          'form',
          { className: 'form-stack', novalidate: true },
          el(
            'div',
            { className: 'field' },
            el('div', { className: 'field-head' }, el('label', { htmlFor: 'qa-goal-select', textContent: 'Savings Goal' }), newBtn),
            goalSelect
          ),
          el(
            'div',
            { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-amt', textContent: `Amount (${sym})` }), amtInput),
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-date', textContent: 'Date' }), dateInput)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-note', textContent: 'Note (Optional)' }), noteInput),
          el('span', { className: 'field-hint', textContent: 'Set aside from your monthly safe-to-spend budget without counting as spending.' }),
          saveBtn
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          setFormError(errorBox, '');
          const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
          if (!Number.isInteger(cents) || cents <= 0) {
            setFormError(errorBox, 'Enter a valid amount greater than 0.');
            amtInput.focus();
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.contributeGoal(goalSelect.value, {
              amount_cents: cents,
              contributed_date: dateInput.value,
              note: noteInput.value.trim(),
            });
            activeCtx.state.selectedMonth = dateInput.value.slice(0, 7);
            closeDialog();
            announce('Saved to goal!', 'success');
            await activeCtx.refreshAll();
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not save to goal.');
            saveBtn.disabled = false;
            saveBtn.textContent = 'Set Aside for Goal';
          }
        });

        formContainer.replaceChildren(form);
      };

      renderGoalSubform();
    }

    async function renderModeForm() {
      const seq = ++renderSeq;
      setFormError(errorBox, '');
      segTabs.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === currentMode);
      });

      const sym = getCurrencySymbol();
      if (currentMode === 'expense') renderExpenseMode();
      else if (currentMode === 'iou') renderIouMode(sym);
      else if (currentMode === 'goal') await renderGoalMode(sym, seq);
    }

    [
      { id: 'expense', label: 'Expense' },
      { id: 'iou', label: 'Loan' },
      { id: 'goal', label: 'Goal' },
    ].forEach((m) => {
      segTabs.appendChild(
        el('button', {
          type: 'button',
          className: `seg-btn ${m.id === currentMode ? 'active' : ''}`.trim(),
          dataset: { mode: m.id },
          textContent: m.label,
          onClick: () => {
            currentMode = m.id;
            renderModeForm();
          },
        })
      );
    });

    openDialog('Quick Add', wrapper);
    await renderModeForm();
  }

  window.LedgerQuickAdd = { open: openQuickAddModal, openExpense: openAddExpenseDialog };
})();
