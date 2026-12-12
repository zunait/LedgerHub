(function () {
  // Universal 4-Mode Quick Add Modal (Expense | Split | IOU | Goal)
  async function openQuickAddModal(initialMode = 'expense', activeCtx, preselectedGoalId = null) {
    const {
      EXPENSE_CATEGORIES,
      el,
      getCurrencySymbol,
      getTodayDate,
      parseDollarsToCents,
      setFormError,
      announce,
      openDialog,
      closeDialog,
    } = window.LedgerUtils;

    const validModes = ['expense', 'split', 'iou', 'goal'];
    let currentMode = validModes.includes(initialMode) ? initialMode : 'expense';
    let cachedGroups = null;
    const cachedGroupDetails = new Map();
    let cachedGoals = null;
    let renderSeq = 0;

    // Prefetch groups & goals silently so switching modal tabs is instant.
    const prefetchGroups = window.LedgerApi.getGroups()
      .then((res) => {
        cachedGroups = res?.groups || [];
        const selectedId = activeCtx?.state?.selectedGroupId;
        const targetGid =
          selectedId && cachedGroups.some((g) => g.id === selectedId)
            ? selectedId
            : cachedGroups[0]?.id;
        if (targetGid && !cachedGroupDetails.has(targetGid)) {
          return window.LedgerApi.getGroupDetail(targetGid)
            .then((d) => cachedGroupDetails.set(targetGid, d))
            .catch(() => {});
        }
        return null;
      })
      .catch(() => {});

    const prefetchGoals = window.LedgerApi.getGoals(activeCtx?.state?.selectedMonth)
      .then((res) => {
        cachedGoals = res?.goals || [];
      })
      .catch(() => {});

    const segTabs = el('div', { className: 'seg-tabs', role: 'tablist' });
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const formContainer = el('div', { className: 'qa-form-body' });
    const wrapper = el('div', { className: 'form-stack' }, segTabs, errorBox, formContainer);

    function renderExpenseMode(sym) {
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
        { className: 'form-stack', novalidate: true },
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-amt', textContent: `Amount (${sym})` }), amtInput),
        el(
          'div',
          { className: 'grid-2-tight' },
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-cat', textContent: 'Category' }), catSelect),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-date', textContent: 'Date' }), dateInput)
        ),
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-note', textContent: 'Note (Optional)' }), noteInput),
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

      formContainer.replaceChildren(form);
      amtInput.focus();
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
      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Log Friend IOU' });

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
          saveBtn.textContent = 'Log Friend IOU';
        }
      });

      formContainer.replaceChildren(form);
      friendInput.focus();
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
              el('div', { className: 'row-between' }, el('label', { htmlFor: 'qa-goal-new-title', textContent: 'Goal Name' }), backBtn),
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
          titleInput.focus();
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
            el('div', { className: 'row-between' }, el('label', { htmlFor: 'qa-goal-select', textContent: 'Savings Goal' }), newBtn),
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
        amtInput.focus();
      };

      renderGoalSubform();
    }

    async function renderSplitMode(sym, seq) {
      if (!cachedGroups) {
        try {
          await prefetchGroups;
          if (!cachedGroups) {
            const res = await window.LedgerApi.getGroups();
            cachedGroups = res.groups || [];
          }
        } catch (err) {
          if (seq !== renderSeq) return;
          setFormError(errorBox, err.message || 'Could not load groups.');
          formContainer.replaceChildren();
          return;
        }
      }
      if (seq !== renderSeq) return;

      if (cachedGroups.length === 0) {
        formContainer.replaceChildren(
          el(
            'div',
            { className: 'empty-state', style: { padding: '16px 8px' } },
            el('p', { style: { margin: '0 0 6px 0', fontWeight: '600' }, textContent: 'No groups yet' }),
            el('p', { className: 'muted', style: { margin: '0 0 14px 0', fontSize: '0.8125rem' }, textContent: 'Create or join a group first to split roommate bills.' }),
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              textContent: 'Open Groups',
              onClick: () => {
                closeDialog();
                activeCtx.navigate('groups');
              },
            })
          )
        );
        return;
      }

      const groupSelect = el('select', { id: 'qa-split-group' });
      cachedGroups.forEach((g) => {
        groupSelect.appendChild(
          el('option', {
            value: String(g.id),
            textContent: `${g.name} (${g.memberCount} ${g.memberCount === 1 ? 'member' : 'members'})`,
          })
        );
      });
      if (activeCtx.state.selectedGroupId && cachedGroups.some((g) => g.id === activeCtx.state.selectedGroupId)) {
        groupSelect.value = String(activeCtx.state.selectedGroupId);
      }

      const descInput = el('input', { id: 'qa-split-desc', type: 'text', placeholder: 'e.g. Water Filter Refill', required: true });
      const totalInput = el('input', { id: 'qa-split-total', type: 'text', inputmode: 'decimal', placeholder: '360.00', className: 'tabular-nums', required: true });
      const dateInput = el('input', { id: 'qa-split-date', type: 'date', value: getTodayDate(), required: true });
      const paidBySelect = el('select', { id: 'qa-split-payer' });
      const membersChecklist = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
      let selectedMemberCheckboxes = [];
      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Split Equally & Send' });

      function populateSplitMembers(members) {
        paidBySelect.replaceChildren(
          ...members.map((m) =>
            el('option', { value: String(m.id), textContent: m.id === activeCtx.user?.id ? `${m.name} (You)` : m.name })
          )
        );
        if (activeCtx.user?.id && members.some((m) => m.id === activeCtx.user.id)) {
          paidBySelect.value = String(activeCtx.user.id);
        }

        selectedMemberCheckboxes = members.map((m) => {
          const cb = el('input', { type: 'checkbox', value: String(m.id), checked: true });
          const chip = el(
            'label',
            {
              className: 'share-chip split-chip',
              style: { cursor: 'pointer', userSelect: 'none' },
            },
            cb,
            el('span', { textContent: m.id === activeCtx.user?.id ? 'You' : m.name })
          );
          return { id: m.id, cb, chip };
        });
        membersChecklist.replaceChildren(...selectedMemberCheckboxes.map((x) => x.chip));
      }

      async function loadMembersForSelectedGroup() {
        const gid = Number(groupSelect.value);
        if (!cachedGroupDetails.has(gid)) {
          paidBySelect.replaceChildren(el('option', { value: '', textContent: 'Loading members...' }));
          membersChecklist.replaceChildren(el('span', { className: 'muted', style: { fontSize: '12px' }, textContent: 'Loading members...' }));
          const detail = await window.LedgerApi.getGroupDetail(gid);
          cachedGroupDetails.set(gid, detail);
        }
        if (seq !== renderSeq || Number(groupSelect.value) !== gid) return;
        const detail = cachedGroupDetails.get(gid);
        populateSplitMembers(detail?.members || []);
      }

      const initialGid = Number(groupSelect.value);
      if (cachedGroupDetails.has(initialGid)) {
        populateSplitMembers(cachedGroupDetails.get(initialGid)?.members || []);
      } else {
        loadMembersForSelectedGroup();
      }
      groupSelect.addEventListener('change', loadMembersForSelectedGroup);

      const openFullBtn = el('button', {
        type: 'button',
        className: 'link-action',
        textContent: 'Need custom split?',
        onClick: () => {
          activeCtx.state.selectedGroupId = Number(groupSelect.value);
          closeDialog();
          activeCtx.navigate('groups');
        },
      });

      const form = el(
        'form',
        { className: 'form-stack', novalidate: true },
        el(
          'div',
          { className: 'field' },
          el('div', { className: 'row-between' }, el('label', { htmlFor: 'qa-split-group', textContent: 'Group' }), openFullBtn),
          groupSelect
        ),
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-desc', textContent: 'Bill Description' }), descInput),
        el(
          'div',
          { className: 'grid-2-tight' },
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-total', textContent: `Total (${sym})` }), totalInput),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-date', textContent: 'Date' }), dateInput)
        ),
        el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-payer', textContent: 'Paid By' }), paidBySelect),
        el('div', { className: 'field' }, el('label', { textContent: 'Split Between' }), membersChecklist),
        saveBtn
      );

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        setFormError(errorBox, '');
        const description = descInput.value.trim();
        if (!description) {
          setFormError(errorBox, 'Please enter a description.');
          descInput.focus();
          return;
        }
        const totalCents = parseDollarsToCents(totalInput.value, { allowZero: false });
        if (!Number.isInteger(totalCents) || totalCents <= 0) {
          setFormError(errorBox, 'Enter a valid total amount greater than 0.');
          totalInput.focus();
          return;
        }
        const gid = Number(groupSelect.value);
        const participantIds = selectedMemberCheckboxes
          .filter((x) => x.cb.checked)
          .map((x) => x.id);
        if (participantIds.length === 0) {
          setFormError(errorBox, 'Select at least one member to split with.');
          return;
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Splitting...';
        try {
          await window.LedgerApi.createSharedExpense(gid, {
            description,
            total_cents: totalCents,
            split_type: 'equal',
            expense_date: dateInput.value,
            paid_by: Number(paidBySelect.value),
            participant_ids: participantIds,
          });
          activeCtx.state.selectedGroupId = gid;
          closeDialog();
          announce('Shared bill split & sent for approval.', 'success');
          await activeCtx.refreshAll();
        } catch (err) {
          setFormError(errorBox, err.message || 'Could not split bill.');
          saveBtn.disabled = false;
          saveBtn.textContent = 'Split Equally & Send';
        }
      });

      formContainer.replaceChildren(form);
      descInput.focus();
    }

    async function renderModeForm() {
      const seq = ++renderSeq;
      setFormError(errorBox, '');
      segTabs.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === currentMode);
      });

      const sym = getCurrencySymbol();
      if (currentMode === 'expense') renderExpenseMode(sym);
      else if (currentMode === 'iou') renderIouMode(sym);
      else if (currentMode === 'goal') await renderGoalMode(sym, seq);
      else if (currentMode === 'split') await renderSplitMode(sym, seq);
    }

    [
      { id: 'expense', label: 'Expense' },
      { id: 'split', label: 'Split' },
      { id: 'iou', label: 'IOU' },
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

  window.LedgerQuickAdd = { open: openQuickAddModal };
})();
