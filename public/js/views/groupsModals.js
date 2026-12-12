(function () {
  function parseAmountInput(raw, allowZero = false) {
    try {
      const cents = window.LedgerUtils.parseDollarsToCents(String(raw ?? '').trim(), { allowZero });
      if (Number.isInteger(cents) && (allowZero ? cents >= 0 : cents > 0)) {
        return cents;
      }
      return null;
    } catch {
      return null;
    }
  }

  function styleSelectLikeInput(selectEl) {
    Object.assign(selectEl.style, {
      minHeight: '44px',
      padding: '10px 14px',
      border: '1px solid var(--border-subtle)',
      borderRadius: 'var(--radius-default)',
      font: 'inherit',
      fontSize: 'max(1rem, 1em)',
      color: 'var(--text-primary)',
      backgroundColor: 'var(--bg-card)',
      width: '100%',
    });
    return selectEl;
  }

  async function triggerRefresh(containerEl, ctx) {
    if (ctx && typeof ctx.refreshAll === 'function') {
      await ctx.refreshAll();
    } else {
      await window.LedgerViews.groups.render(containerEl, ctx);
    }
  }

  function openNewGroupDialog(containerEl, ctx) {
    const { el, makeField, setFormError, openDialog, closeDialog, announce } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const nameInput = el('input', {
      id: 'new-group-name',
      name: 'name',
      type: 'text',
      placeholder: 'e.g. Apartment 4B',
      required: true,
      maxLength: 80,
      autocomplete: 'off',
    });
    const submitBtn = el('button', { className: 'btn btn-primary', type: 'submit', textContent: 'Create Group' });
    const cancelBtn = el('button', {
      className: 'btn btn-secondary',
      type: 'button',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });

    const form = el(
      'form',
      {
        className: 'form-stack',
        onSubmit: async (event) => {
          event.preventDefault();
          setFormError(errorBox, '');
          const name = nameInput.value.trim();
          if (!name) {
            setFormError(errorBox, 'Please enter a group name.');
            nameInput.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = 'Creating...';
          try {
            const res = await window.LedgerApi.createGroup({ name });
            if (ctx && ctx.state && res.group) {
              ctx.state.selectedGroupId = res.group.id;
            }
            closeDialog();
            announce(`Created group "${name}"`, 'success');
            await triggerRefresh(containerEl, ctx);
          } catch (err) {
            setFormError(errorBox, err.message || 'Failed to create group.');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Create Group';
          }
        },
      },
      errorBox,
      makeField('Group Name', nameInput),
      el('div', { className: 'modal-actions' }, cancelBtn, submitBtn)
    );

    openDialog('New Group', form);
    nameInput.focus();
  }

  function openJoinGroupDialog(containerEl, ctx) {
    const { el, makeField, setFormError, openDialog, closeDialog, announce } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const codeInput = el('input', {
      id: 'join-group-code',
      name: 'invite_code',
      type: 'text',
      placeholder: 'e.g. UGYZXY0G',
      required: true,
      maxLength: 16,
      autocomplete: 'off',
      style: {
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        fontFamily: 'var(--font-mono)',
      },
    });
    const submitBtn = el('button', { className: 'btn btn-primary', type: 'submit', textContent: 'Join Group' });
    const cancelBtn = el('button', {
      className: 'btn btn-secondary',
      type: 'button',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });

    const form = el(
      'form',
      {
        className: 'form-stack',
        onSubmit: async (event) => {
          event.preventDefault();
          setFormError(errorBox, '');
          const inviteCode = codeInput.value.trim().toUpperCase();
          if (!inviteCode) {
            setFormError(errorBox, 'Please enter an invite code.');
            codeInput.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = 'Joining...';
          try {
            const res = await window.LedgerApi.joinGroup({ invite_code: inviteCode });
            if (ctx && ctx.state && res.group) {
              ctx.state.selectedGroupId = res.group.id;
            }
            closeDialog();
            announce(`Joined "${res.group ? res.group.name : 'group'}"`, 'success');
            await triggerRefresh(containerEl, ctx);
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not join group.');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Join Group';
          }
        },
      },
      errorBox,
      makeField('Invite Code', codeInput),
      el('div', { className: 'modal-actions' }, cancelBtn, submitBtn)
    );

    openDialog('Join by Code', form);
    codeInput.focus();
  }

  function openSplitExpenseDialog(group, members, containerEl, ctx, options = {}) {
    const adjustmentFor = options && options.adjustmentFor ? options.adjustmentFor : null;
    const {
      el,
      makeField,
      setFormError,
      formatCents,
      getCurrencySymbol,
      getTodayDate,
      openDialog,
      closeDialog,
      announce,
    } = window.LedgerUtils;

    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const descInput = el('input', {
      id: 'split-description',
      name: 'description',
      type: 'text',
      value: adjustmentFor ? `Adjustment: ${adjustmentFor.description}`.slice(0, 120) : '',
      placeholder: 'e.g. December Internet Bill',
      required: true,
      maxLength: 120,
    });
    const totalInput = el('input', {
      id: 'split-total',
      name: 'total',
      type: 'text',
      className: 'tabular-nums',
      placeholder: '0.00',
      required: true,
      inputmode: 'decimal',
    });
    const dateInput = el('input', {
      id: 'split-date',
      name: 'expense_date',
      type: 'date',
      value: getTodayDate(),
      required: true,
    });

    const paidBySelect = styleSelectLikeInput(
      el(
        'select',
        { id: 'split-paid-by', name: 'paid_by' },
        ...members.map((m) =>
          el('option', { value: String(m.id), textContent: m.id === ctx?.user?.id ? `${m.name} (You)` : m.name })
        )
      )
    );
    const defaultPayer = members.find((m) => m.id === ctx?.user?.id)?.id || members[0]?.id;
    if (defaultPayer !== undefined) {
      paidBySelect.value = String(defaultPayer);
    }

    let splitType = 'equal';
    const equalBtn = el('button', {
      type: 'button',
      className: 'tab-btn active',
      'aria-pressed': 'true',
      textContent: 'Equal Split',
    });
    const customBtn = el('button', {
      type: 'button',
      className: 'tab-btn',
      'aria-pressed': 'false',
      textContent: 'Custom Amounts',
    });
    const segmentedRow = el('div', { className: 'segmented tab-row' }, equalBtn, customBtn);

    const equalPreview = el('div', {
      className: 'tabular-nums',
      style: {
        padding: '10px 12px',
        borderRadius: 'var(--radius-default)',
        backgroundColor: 'var(--bg-muted)',
        color: 'var(--text-secondary)',
        fontSize: '0.875rem',
        fontWeight: '600',
      },
    });

    const participantCheckboxes = members.map((member) => {
      const cb = el('input', {
        type: 'checkbox',
        value: String(member.id),
        checked: true,
        style: { width: '18px', height: '18px', accentColor: 'var(--accent-primary)' },
      });
      const label = el(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '8px 12px',
            borderRadius: 'var(--radius-default)',
            border: '1px solid var(--border-subtle)',
            cursor: 'pointer',
            backgroundColor: 'var(--bg-card)',
          },
        },
        cb,
        el('span', { textContent: member.id === ctx?.user?.id ? `${member.name} (You)` : member.name })
      );
      return { member, cb, label };
    });

    const equalPanel = el(
      'div',
      { className: 'form-stack', style: { gap: '10px' } },
      el(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '8px',
          },
        },
        ...participantCheckboxes.map((p) => p.label)
      ),
      equalPreview
    );

    const customRemainingBanner = el('div', {
      className: 'tabular-nums',
      style: {
        padding: '10px 12px',
        borderRadius: 'var(--radius-default)',
        fontSize: '0.875rem',
        fontWeight: '600',
      },
    });

    const customRows = members.map((member) => {
      const inputId = `custom-share-${member.id}`;
      const amountInput = el('input', {
        id: inputId,
        type: 'text',
        className: 'tabular-nums',
        placeholder: '0.00',
        inputmode: 'decimal',
        style: {
          minHeight: '40px',
          padding: '8px 10px',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-default)',
          font: 'inherit',
          width: '120px',
          textAlign: 'right',
        },
      });
      const row = el(
        'div',
        { className: 'row-between', style: { padding: '8px 0' } },
        el('label', {
          htmlFor: inputId,
          style: { fontWeight: '500', color: 'var(--text-primary)' },
          textContent: member.id === ctx?.user?.id ? `${member.name} (You)` : member.name,
        }),
        amountInput
      );
      return { member, amountInput, row };
    });

    const customPanel = el(
      'div',
      { className: 'form-stack hidden', style: { gap: '10px' } },
      el('div', { className: 'ledger-divide' }, ...customRows.map((r) => r.row)),
      customRemainingBanner
    );

    function updateEqualPreview() {
      const totalCents = parseAmountInput(totalInput.value, false);
      const checkedCount = participantCheckboxes.filter((p) => p.cb.checked).length;

      if (checkedCount === 0) {
        equalPreview.textContent = 'Select at least 1 participant.';
        equalPreview.style.backgroundColor = 'var(--negative-bg)';
        equalPreview.style.color = 'var(--on-negative-bg)';
        return;
      }

      equalPreview.style.backgroundColor = 'var(--bg-muted)';
      equalPreview.style.color = 'var(--text-secondary)';

      if (totalCents === null) {
        equalPreview.textContent = `${checkedCount} participant${checkedCount === 1 ? '' : 's'} selected`;
        return;
      }

      const floor = Math.floor(totalCents / checkedCount);
      const remainder = totalCents % checkedCount;
      equalPreview.textContent =
        remainder === 0
          ? `${formatCents(floor)} each (${checkedCount} people)`
          : `~${formatCents(floor)} each (${remainder} pay ${formatCents(floor + 1)})`;
    }

    function updateCustomPreview() {
      const totalCents = parseAmountInput(totalInput.value, false);
      let assignedSum = 0;
      let hasInvalid = false;

      for (const r of customRows) {
        const raw = r.amountInput.value.trim();
        if (raw === '') continue;
        const cents = parseAmountInput(raw, true);
        if (cents === null) hasInvalid = true;
        else assignedSum += cents;
      }

      if (hasInvalid) {
        customRemainingBanner.textContent = 'Enter valid non-negative dollar amounts for each member.';
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--on-negative-bg)';
        return;
      }

      if (totalCents === null) {
        customRemainingBanner.textContent = 'Enter a total amount above to assign shares.';
        customRemainingBanner.style.backgroundColor = 'var(--bg-muted)';
        customRemainingBanner.style.color = 'var(--text-secondary)';
        return;
      }

      const diff = totalCents - assignedSum;
      if (diff === 0) {
        customRemainingBanner.textContent = `${formatCents(0)} left to assign`;
        customRemainingBanner.style.backgroundColor = 'var(--positive-bg)';
        customRemainingBanner.style.color = 'var(--on-positive-bg)';
      } else if (diff > 0) {
        customRemainingBanner.textContent = `${formatCents(diff)} left to assign`;
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--on-negative-bg)';
      } else {
        customRemainingBanner.textContent = `${formatCents(Math.abs(diff))} over total`;
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--on-negative-bg)';
      }
    }

    function setSplitMode(nextMode) {
      splitType = nextMode;
      const isEqual = nextMode === 'equal';
      equalBtn.classList.toggle('active', isEqual);
      customBtn.classList.toggle('active', !isEqual);
      equalBtn.setAttribute('aria-pressed', String(isEqual));
      customBtn.setAttribute('aria-pressed', String(!isEqual));
      equalPanel.classList.toggle('hidden', !isEqual);
      customPanel.classList.toggle('hidden', isEqual);
      updateEqualPreview();
      updateCustomPreview();
    }

    equalBtn.addEventListener('click', () => setSplitMode('equal'));
    customBtn.addEventListener('click', () => setSplitMode('custom'));
    totalInput.addEventListener('input', () => {
      updateEqualPreview();
      updateCustomPreview();
    });
    for (const p of participantCheckboxes) p.cb.addEventListener('change', updateEqualPreview);
    for (const r of customRows) r.amountInput.addEventListener('input', updateCustomPreview);

    updateEqualPreview();
    updateCustomPreview();

    const submitBtn = el('button', { className: 'btn btn-primary', type: 'submit', textContent: 'Save & Request Approval' });
    const cancelBtn = el('button', {
      className: 'btn btn-secondary',
      type: 'button',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });

    const form = el(
      'form',
      {
        className: 'form-stack',
        onSubmit: async (event) => {
          event.preventDefault();
          setFormError(errorBox, '');

          const description = descInput.value.trim();
          if (!description) {
            setFormError(errorBox, 'Description is required.');
            descInput.focus();
            return;
          }

          const totalCents = parseAmountInput(totalInput.value, false);
          if (totalCents === null) {
            setFormError(errorBox, `Enter a valid total amount greater than ${formatCents(0)}.`);
            totalInput.focus();
            return;
          }

          const expenseDate = dateInput.value;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
            setFormError(errorBox, 'Please choose a valid date.');
            dateInput.focus();
            return;
          }

          const paidBy = Number(paidBySelect.value);
          if (!Number.isInteger(paidBy) || paidBy <= 0) {
            setFormError(errorBox, 'Select who paid for this expense.');
            return;
          }

          const payload = {
            description,
            total_cents: totalCents,
            split_type: splitType,
            expense_date: expenseDate,
            paid_by: paidBy,
            ...(adjustmentFor ? { adjustment_for_id: adjustmentFor.id } : {}),
          };

          if (splitType === 'equal') {
            const participantIds = participantCheckboxes.filter((p) => p.cb.checked).map((p) => p.member.id);
            if (participantIds.length === 0) {
              setFormError(errorBox, 'Select at least one participant for the equal split.');
              return;
            }
            payload.participant_ids = participantIds;
          } else {
            const splits = [];
            let sumCents = 0;
            for (const r of customRows) {
              const raw = r.amountInput.value.trim();
              const shareCents = raw === '' ? 0 : parseAmountInput(raw, true);
              if (shareCents === null) {
                setFormError(errorBox, `Enter a valid amount for ${r.member.name} (or leave blank for ${formatCents(0)}).`);
                r.amountInput.focus();
                return;
              }
              sumCents += shareCents;
              splits.push({ user_id: r.member.id, share_cents: shareCents });
            }
            if (sumCents !== totalCents) {
              setFormError(errorBox, `Custom shares must add up exactly to ${formatCents(totalCents)}.`);
              return;
            }
            payload.splits = splits;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.createSharedExpense(group.id, payload);
            closeDialog();
            announce('Shared expense added', 'success');
            await triggerRefresh(containerEl, ctx);
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not save shared bill.');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Save & Request Approval';
          }
        },
      },
      errorBox,
      makeField('Description', descInput),
      el(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '12px',
          },
        },
        makeField(`Total Amount (${getCurrencySymbol()})`, totalInput),
        makeField('Date', dateInput)
      ),
      makeField('Paid By', paidBySelect),
      el('div', { className: 'field' }, el('label', { textContent: 'Split Method' }), segmentedRow),
      equalPanel,
      customPanel,
      el('div', { className: 'modal-actions' }, cancelBtn, submitBtn)
    );

    openDialog(
      adjustmentFor ? `Adjustment Bill — ${group.name}` : `Add & Split Bill — ${group.name}`,
      form
    );
    descInput.focus();
  }

  function openAddMemberDialog(group, containerEl, ctx) {
    const { el, makeField, setFormError, openDialog, closeDialog, announce } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const emailInput = el('input', {
      id: 'add-member-email',
      name: 'email',
      type: 'email',
      placeholder: 'friend@university.edu',
      required: true,
      inputmode: 'email',
    });
    const submitBtn = el('button', { className: 'btn btn-primary', type: 'submit', textContent: 'Add Friend' });
    const cancelBtn = el('button', {
      className: 'btn btn-secondary',
      type: 'button',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });

    const form = el(
      'form',
      {
        className: 'form-stack',
        onSubmit: async (event) => {
          event.preventDefault();
          setFormError(errorBox, '');
          const email = emailInput.value.trim();
          if (!email) {
            setFormError(errorBox, "Please enter your friend's email.");
            emailInput.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = 'Adding...';
          try {
            const res = await window.LedgerApi.addGroupMemberByEmail(group.id, email);
            closeDialog();
            announce(`Added ${res.member?.name || email} to ${group.name}`, 'success');
            await triggerRefresh(containerEl, ctx);
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not add friend.');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Add Friend';
          }
        },
      },
      errorBox,
      makeField('Registered Account Email', emailInput, `Or share invite code ${group.invite_code}.`),
      el('div', { className: 'modal-actions' }, cancelBtn, submitBtn)
    );

    openDialog(`Add Member — ${group.name}`, form);
    emailInput.focus();
  }

  window.LedgerGroupsModals = {
    openNewGroupDialog,
    openJoinGroupDialog,
    openSplitExpenseDialog,
    openAddMemberDialog,
  };
})();
