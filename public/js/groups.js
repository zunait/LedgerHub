(function () {
  window.LedgerViews = window.LedgerViews || {};
  const {
    el,
    cloneTemplate,
    setFormError,
    formatCents,
    formatSignedCents,
    formatShortDate,
    parseDollarsToCents,
    getCurrencySymbol,
    getTodayDate,
    makeIcon,
    openDialog,
    closeDialog,
    confirmDialog,
    announce,
  } = window.LedgerUtils;

  let currentGroup = null;
  let currentMembers = [];

  function parseAmount(raw, allowZero = false) {
    try {
      const cents = parseDollarsToCents(String(raw ?? '').trim(), { allowZero });
      return Number.isInteger(cents) && (allowZero ? cents >= 0 : cents > 0) ? cents : null;
    } catch {
      return null;
    }
  }

  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.readOnly = true;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  function openNewGroupModal(ctx) {
    const form = cloneTemplate('new-group-tpl');
    const errorBox = form.querySelector('.alert-error');
    const nameInput = form.querySelector('#new-group-name');
    const submitBtn = form.querySelector('.modal-submit');
    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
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
        if (res.group) ctx.state.selectedGroupId = res.group.id;
        closeDialog();
        announce(`Created group "${name}"`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Failed to create group.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create Group';
      }
    });

    openDialog('New Group', form);
    nameInput.focus();
  }

  function openJoinGroupModal(ctx) {
    const form = cloneTemplate('join-group-tpl');
    const errorBox = form.querySelector('.alert-error');
    const codeInput = form.querySelector('#join-group-code');
    const submitBtn = form.querySelector('.modal-submit');
    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const code = codeInput.value.trim().toUpperCase();
      if (!code) {
        setFormError(errorBox, 'Please enter an invite code.');
        codeInput.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Joining...';
      try {
        const res = await window.LedgerApi.joinGroup({ invite_code: code });
        if (res.group) ctx.state.selectedGroupId = res.group.id;
        closeDialog();
        announce(`Joined "${res.group ? res.group.name : 'group'}"`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not join group.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Join Group';
      }
    });

    openDialog('Join by Code', form);
    codeInput.focus();
  }

  function openAddMemberModal(ctx) {
    if (!currentGroup) return;
    const form = cloneTemplate('add-member-tpl');
    const errorBox = form.querySelector('.alert-error');
    const emailInput = form.querySelector('#add-member-email');
    const submitBtn = form.querySelector('.modal-submit');
    form.querySelector('#add-member-hint').textContent = `Or share invite code ${currentGroup.invite_code}.`;
    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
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
        const res = await window.LedgerApi.addGroupMemberByEmail(currentGroup.id, email);
        closeDialog();
        announce(`Added ${res.member?.name || email} to ${currentGroup.name}`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not add friend.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Add Friend';
      }
    });

    openDialog(`Add Member - ${currentGroup.name}`, form);
    emailInput.focus();
  }

  function openSplitModal(ctx, adjustmentFor = null) {
    if (!currentGroup) return;
    const form = cloneTemplate('split-bill-tpl');
    const errorBox = form.querySelector('.alert-error');
    const descInput = form.querySelector('#split-description');
    const totalInput = form.querySelector('#split-total');
    const dateInput = form.querySelector('#split-date');
    const paidBySelect = form.querySelector('#split-paid-by');
    const equalBtn = form.querySelector('#split-equal-btn');
    const customBtn = form.querySelector('#split-custom-btn');
    const equalPanel = form.querySelector('#split-equal-panel');
    const customPanel = form.querySelector('#split-custom-panel');
    const equalPreview = form.querySelector('#split-equal-preview');
    const customBanner = form.querySelector('#split-custom-banner');
    const submitBtn = form.querySelector('.modal-submit');

    form.querySelector('#split-total-label').textContent = `Total Amount (${getCurrencySymbol()})`;
    descInput.value = adjustmentFor ? `Adjustment: ${adjustmentFor.description}`.slice(0, 120) : '';
    dateInput.value = getTodayDate();

    currentMembers.forEach((m) =>
      paidBySelect.appendChild(el('option', { value: String(m.id), textContent: m.id === ctx.user?.id ? `${m.name} (You)` : m.name }))
    );
    const defaultPayer = currentMembers.find((m) => m.id === ctx.user?.id)?.id || currentMembers[0]?.id;
    if (defaultPayer) paidBySelect.value = String(defaultPayer);

    const participantCheckboxes = currentMembers.map((member) => {
      const cb = el('input', { type: 'checkbox', value: String(member.id), checked: true });
      const label = el('label', { className: 'share-chip split-chip' }, cb, el('span', { textContent: member.id === ctx.user?.id ? `${member.name} (You)` : member.name }));
      return { member, cb, label };
    });
    form.querySelector('#split-participants').replaceChildren(...participantCheckboxes.map((p) => p.label));

    const customRows = currentMembers.map((member) => {
      const id = `custom-share-${member.id}`;
      const input = el('input', { id, type: 'text', className: 'custom-split-input tabular-nums', placeholder: '0.00', inputmode: 'decimal' });
      const row = el(
        'div',
        { className: 'kpi-head', style: 'padding: 8px 0;' },
        el('label', { htmlFor: id, textContent: member.id === ctx.user?.id ? `${member.name} (You)` : member.name }),
        input
      );
      return { member, input, row };
    });
    form.querySelector('#split-custom-rows').replaceChildren(...customRows.map((r) => r.row));

    let splitType = 'equal';
    function updatePreviews() {
      const totalCents = parseAmount(totalInput.value, false);
      const checkedCount = participantCheckboxes.filter((p) => p.cb.checked).length;

      if (checkedCount === 0) {
        equalPreview.textContent = 'Select at least 1 participant.';
        equalPreview.className = 'alert alert-error tabular-nums';
      } else {
        equalPreview.className = 'sub-tile tabular-nums';
        if (totalCents === null) {
          equalPreview.textContent = `${checkedCount} participant${checkedCount === 1 ? '' : 's'} selected`;
        } else {
          const floor = Math.floor(totalCents / checkedCount);
          const rem = totalCents % checkedCount;
          equalPreview.textContent =
            rem === 0 ? `${formatCents(floor)} each (${checkedCount} people)` : `~${formatCents(floor)} each (${rem} pay ${formatCents(floor + 1)})`;
        }
      }

      let assigned = 0;
      let bad = false;
      for (const r of customRows) {
        const v = r.input.value.trim();
        if (!v) continue;
        const c = parseAmount(v, true);
        if (c === null) bad = true;
        else assigned += c;
      }
      if (bad) {
        customBanner.className = 'alert alert-error tabular-nums';
        customBanner.textContent = 'Enter valid non-negative dollar amounts for each member.';
      } else if (totalCents === null) {
        customBanner.className = 'sub-tile tabular-nums';
        customBanner.textContent = 'Enter a total amount above to assign shares.';
      } else {
        const diff = totalCents - assigned;
        customBanner.className = `alert ${diff === 0 ? 'alert-success' : 'alert-error'} tabular-nums`;
        customBanner.textContent = diff < 0 ? `${formatCents(Math.abs(diff))} over total` : `${formatCents(diff)} left to assign`;
      }
    }

    function setMode(next) {
      splitType = next;
      const isEqual = next === 'equal';
      equalBtn.classList.toggle('active', isEqual);
      customBtn.classList.toggle('active', !isEqual);
      equalBtn.setAttribute('aria-pressed', String(isEqual));
      customBtn.setAttribute('aria-pressed', String(!isEqual));
      equalPanel.classList.toggle('hidden', !isEqual);
      customPanel.classList.toggle('hidden', isEqual);
      updatePreviews();
    }

    equalBtn.addEventListener('click', () => setMode('equal'));
    customBtn.addEventListener('click', () => setMode('custom'));
    totalInput.addEventListener('input', updatePreviews);
    participantCheckboxes.forEach((p) => p.cb.addEventListener('change', updatePreviews));
    customRows.forEach((r) => r.input.addEventListener('input', updatePreviews));
    updatePreviews();

    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');

      const description = descInput.value.trim();
      if (!description) return setFormError(errorBox, 'Description is required.');
      const totalCents = parseAmount(totalInput.value, false);
      if (totalCents === null) return setFormError(errorBox, `Enter a valid total amount greater than ${formatCents(0)}.`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) return setFormError(errorBox, 'Please choose a valid date.');
      const paidBy = Number(paidBySelect.value);
      if (!Number.isInteger(paidBy) || paidBy <= 0) return setFormError(errorBox, 'Select who paid for this expense.');

      const payload = {
        description,
        total_cents: totalCents,
        split_type: splitType,
        expense_date: dateInput.value,
        paid_by: paidBy,
        ...(adjustmentFor ? { adjustment_for_id: adjustmentFor.id } : {}),
      };

      if (splitType === 'equal') {
        const ids = participantCheckboxes.filter((p) => p.cb.checked).map((p) => p.member.id);
        if (ids.length === 0) return setFormError(errorBox, 'Select at least one participant for the equal split.');
        payload.participant_ids = ids;
      } else {
        const splits = [];
        let sum = 0;
        for (const r of customRows) {
          const raw = r.input.value.trim();
          const shareCents = raw === '' ? 0 : parseAmount(raw, true);
          if (shareCents === null) return setFormError(errorBox, `Enter a valid amount for ${r.member.name}.`);
          sum += shareCents;
          splits.push({ user_id: r.member.id, share_cents: shareCents });
        }
        if (sum !== totalCents) return setFormError(errorBox, `Custom shares must add up exactly to ${formatCents(totalCents)}.`);
        payload.splits = splits;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.createSharedExpense(currentGroup.id, payload);
        closeDialog();
        announce('Shared expense added', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save shared bill.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save & Request Approval';
      }
    });

    openDialog(adjustmentFor ? `Adjustment Bill - ${currentGroup.name}` : `Add & Split Bill - ${currentGroup.name}`, form);
    descInput.focus();
  }

  async function loadGroupsPage(ctx) {
    const { groups = [] } = await window.LedgerApi.getGroups();

    // Update top picker (pills for <= 4, dropdown for > 4)
    const pillRow = document.getElementById('groups-pill-row');
    const dropdown = document.getElementById('group-selector-dropdown');
    pillRow.classList.toggle('hidden', groups.length === 0 || groups.length > 4);
    dropdown.classList.toggle('hidden', groups.length <= 4);

    if (groups.length === 0) {
      ctx.state.selectedGroupId = null;
      currentGroup = null;
      currentMembers = [];
      document.getElementById('groups-empty').classList.remove('hidden');
      document.getElementById('groups-workspace').classList.add('hidden');
      return;
    }

    document.getElementById('groups-empty').classList.add('hidden');
    document.getElementById('groups-workspace').classList.remove('hidden');

    let selectedId = ctx.state.selectedGroupId;
    if (!groups.some((g) => g.id === selectedId)) {
      selectedId = groups[0].id;
      ctx.state.selectedGroupId = selectedId;
    }

    if (groups.length <= 4) {
      pillRow.replaceChildren(
        ...groups.map((g) => {
          const isSelected = g.id === selectedId;
          return el('button', {
            type: 'button',
            className: isSelected ? 'pill-btn active' : 'pill-btn',
            'aria-pressed': String(isSelected),
            textContent: g.name,
            onClick: () => {
              if (g.id === selectedId) return;
              ctx.state.selectedGroupId = g.id;
              ctx.refreshAll();
            },
          });
        })
      );
    } else {
      dropdown.replaceChildren(
        ...groups.map((g) => el('option', { value: String(g.id), textContent: `${g.name} (${g.memberCount} ${g.memberCount === 1 ? 'member' : 'members'})` }))
      );
      dropdown.value = String(selectedId);
    }

    const [detail, settlements] = await Promise.all([
      window.LedgerApi.getGroupDetail(selectedId),
      window.LedgerApi.getGroupSettlements(selectedId),
    ]);

    currentGroup = detail.group;
    currentMembers = detail.members || [];
    const expenses = detail.expenses || [];
    const transfers = settlements.simplifiedTransfers || [];
    const history = settlements.history || [];
    const balances = settlements.balances || [];

    // 1. Who Pays Whom Card
    document.getElementById('transfers-settled-banner').classList.toggle('hidden', transfers.length > 0);
    const transfersList = document.getElementById('transfers-list');
    transfersList.classList.toggle('hidden', transfers.length === 0);
    transfersList.replaceChildren(
      ...transfers.map((tr) => {
        const fromLabel = tr.fromUserId === ctx.user?.id ? `${tr.fromName} (You)` : tr.fromName;
        const toLabel = tr.toUserId === ctx.user?.id ? `${tr.toName} (You)` : tr.toName;
        const settleBtn = el('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: 'Mark Paid' });
        settleBtn.addEventListener('click', async () => {
          settleBtn.disabled = true;
          settleBtn.textContent = 'Recording...';
          try {
            await window.LedgerApi.createSettlement({
              group_id: currentGroup.id,
              payer_id: tr.fromUserId,
              receiver_id: tr.toUserId,
              amount_cents: tr.amountCents,
              note: 'Settled via LedgerHub',
            });
            announce(`Marked paid: ${tr.fromName} to ${tr.toName} (${formatCents(tr.amountCents)})`, 'success');
            await ctx.refreshAll();
          } catch (err) {
            announce(err.message || 'Failed to record payment.', 'error');
            settleBtn.disabled = false;
            settleBtn.textContent = 'Mark Paid';
          }
        });

        return el(
          'div',
          { className: 'sub-tile', style: 'padding: 12px 14px; border: 1px solid var(--border-subtle); flex-wrap: wrap;' },
          el(
            'div',
            { className: 'row-actions', style: 'gap: 6px; font-weight: 600;' },
            el('span', { textContent: fromLabel }),
            el('span', { className: 'muted', style: 'font-weight: 400;', textContent: 'pays' }),
            el('span', { textContent: toLabel }),
            el('span', { className: 'tabular-nums', style: 'font-family: var(--font-headline); color: var(--accent-primary); font-weight: 700;', textContent: formatCents(tr.amountCents) })
          ),
          settleBtn
        );
      })
    );

    document.getElementById('settlement-history-summary').textContent = `Settlement History (${history.length})`;
    document.getElementById('settlement-history-empty').classList.toggle('hidden', history.length > 0);
    const historyList = document.getElementById('settlement-history-list');
    historyList.classList.toggle('hidden', history.length === 0);
    historyList.replaceChildren(
      ...history.map((item) =>
        el(
          'div',
          { className: 'sub-tile' },
          el(
            'div',
            {},
            el('p', { style: 'margin: 0; font-weight: 500;', textContent: `${item.payer_name} paid ${item.receiver_name}` }),
            el('p', { className: 'muted tabular-nums', style: 'margin: 2px 0 0 0; font-size: 0.75rem;', textContent: item.note ? `${item.note} · ${formatShortDate(item.settled_at, true)}` : formatShortDate(item.settled_at, true) })
          ),
          el('span', { className: 'tabular-nums', style: 'font-weight: 600;', textContent: formatCents(item.amount_cents) })
        )
      )
    );

    // 2. Members Summary Card
    const isOwner = currentGroup.my_role === 'owner' || currentGroup.created_by === ctx.user?.id;
    document.getElementById('group-summary-name').textContent = currentGroup.name;
    document.getElementById('group-summary-count').textContent = `${currentMembers.length} ${currentMembers.length === 1 ? 'member' : 'members'}`;
    document.getElementById('invite-code-btn').dataset.code = currentGroup.invite_code;
    document.getElementById('invite-code-text').textContent = currentGroup.invite_code;
    document.getElementById('rotate-code-btn').classList.toggle('hidden', !isOwner);

    const balanceByUser = new Map(balances.map((b) => [b.userId, b.netCents]));
    document.getElementById('members-list').replaceChildren(
      ...currentMembers.map((member) => {
        const net = balanceByUser.get(member.id) ?? 0;
        const isSelf = member.id === ctx.user?.id;
        const memberIsOwner = member.role === 'owner' || member.id === currentGroup.created_by;

        const controls = [];
        if (isOwner && !isSelf) {
          const makeOwnerBtn = el('button', { type: 'button', className: 'chip-btn', textContent: 'Make Owner' });
          makeOwnerBtn.addEventListener('click', async () => {
            makeOwnerBtn.disabled = true;
            try {
              await window.LedgerApi.transferGroupOwnership(currentGroup.id, member.id);
              announce(`Transferred ownership to ${member.name}`, 'success');
              await ctx.refreshAll();
            } catch (err) {
              announce(err.message || 'Could not transfer ownership.', 'error');
              makeOwnerBtn.disabled = false;
            }
          });
          controls.push(makeOwnerBtn);

          if (net === 0) {
            const removeBtn = el('button', { type: 'button', className: 'chip-btn text-negative', textContent: 'Remove' });
            removeBtn.addEventListener('click', async () => {
              removeBtn.disabled = true;
              try {
                await window.LedgerApi.removeGroupMember(currentGroup.id, member.id);
                announce(`Removed ${member.name}`, 'info');
                await ctx.refreshAll();
              } catch (err) {
                announce(err.message || 'Could not remove member.', 'error');
                removeBtn.disabled = false;
              }
            });
            controls.push(removeBtn);
          }
        }

        return el(
          'div',
          { className: 'kpi-head', style: 'padding: 10px 0;' },
          el(
            'div',
            { className: 'row-actions', style: 'gap: 8px;' },
            el('span', { style: isSelf ? 'font-weight: 600;' : '', textContent: isSelf ? `${member.name} (You)` : member.name }),
            memberIsOwner ? el('span', { className: 'badge badge-neutral', style: 'font-size: 0.6875rem;', textContent: 'Owner' }) : null,
            ...controls
          ),
          el('span', { className: `tabular-nums ${net > 0 ? 'text-positive' : net < 0 ? 'text-negative' : 'text-muted'}`, style: 'font-weight: 600;', textContent: formatSignedCents(net) })
        );
      })
    );

    // 3. Shared Bills List
    const myPendingCount = expenses.filter(
      (exp) => exp.status !== 'rejected' && (exp.splits || []).some((s) => s.user_id === ctx.user?.id && s.confirm_status === 'pending')
    ).length;
    const approveAllBtn = document.getElementById('approve-all-btn');
    approveAllBtn.classList.toggle('hidden', myPendingCount === 0);
    approveAllBtn.textContent = `Approve All (${myPendingCount})`;

    document.getElementById('bills-empty').classList.toggle('hidden', expenses.length > 0);
    const billsList = document.getElementById('bills-list');
    billsList.classList.toggle('hidden', expenses.length === 0);

    billsList.replaceChildren(
      ...expenses.map((expense) => {
        const card = cloneTemplate('shared-bill-tpl');
        const payerBase = expense.paid_by === ctx.user?.id ? 'You' : expense.paid_by_name;
        const payerLabel = expense.paid_by_former ? `${payerBase} (Former member)` : payerBase;

        card.querySelector('.bill-desc').textContent = expense.description;
        const statusTag = card.querySelector('.bill-status');
        statusTag.className = `badge ${expense.status === 'confirmed' ? 'badge-confirmed' : expense.status === 'rejected' ? 'badge-rejected' : 'badge-pending'}`;
        statusTag.textContent = expense.status === 'confirmed' ? 'Approved' : expense.status === 'rejected' ? 'Disputed' : 'Needs approval';
        card.querySelector('.bill-locked').classList.toggle('hidden', !expense.is_locked);
        card.querySelector('.bill-adj').classList.toggle('hidden', !expense.adjustment_for_id);
        card.querySelector('.bill-meta').textContent = `Paid by ${payerLabel} on ${formatShortDate(expense.expense_date, true)} · ${expense.split_type === 'custom' ? 'Custom split' : 'Equal split'}`;
        card.querySelector('.bill-total').textContent = formatCents(expense.total_cents);

        card.querySelector('.bill-chips').replaceChildren(
          ...(expense.splits || []).map((split) => {
            const base = split.user_id === ctx.user?.id ? `${split.name} (You)` : split.name;
            const nameLabel = split.is_former_member ? `${base} (Former member)` : base;
            const cls = split.confirm_status === 'confirmed' ? 'text-positive' : split.confirm_status === 'rejected' ? 'text-negative' : 'text-warning';
            const label = split.confirm_status === 'confirmed' ? 'Approved' : split.confirm_status === 'rejected' ? 'Disputed' : 'Waiting';
            return el('span', { className: 'share-chip tabular-nums' }, `${nameLabel}: ${formatCents(split.share_cents)} · `, el('span', { className: cls, style: 'font-weight: 600;', textContent: label }));
          })
        );

        const mySplit = (expense.splits || []).find((s) => s.user_id === ctx.user?.id);
        const actionsBox = card.querySelector('.bill-actions');
        if (mySplit) {
          const confirmShare = async (status, btns) => {
            btns.forEach((b) => { b.disabled = true; });
            try {
              await window.LedgerApi.confirmSharedExpense(currentGroup.id, expense.id, status);
              announce(status === 'confirmed' ? 'Share approved' : 'Bill disputed', status === 'confirmed' ? 'success' : 'info');
              await ctx.refreshAll();
            } catch (err) {
              announce(err.message || 'Could not update approval.', 'error');
              await ctx.refreshAll();
            }
          };

          if (expense.status === 'confirmed') {
            const jumpBtn = el('button', { type: 'button', className: 'btn btn-soft btn-sm', textContent: 'View Who Pays Whom' });
            jumpBtn.addEventListener('click', () => document.getElementById('who-pays-whom-card').scrollIntoView({ behavior: 'smooth' }));
            let extraBtn;
            if (expense.is_locked) {
              extraBtn = el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: '+ Adjustment', onClick: () => openSplitModal(ctx, expense) });
            } else {
              extraBtn = el('button', { type: 'button', className: 'btn btn-ghost btn-sm text-negative', textContent: 'Dispute' });
              extraBtn.addEventListener('click', () => confirmShare('rejected', [jumpBtn, extraBtn]));
            }
            actionsBox.replaceChildren(
              el('span', { className: 'text-positive', style: 'font-size: 0.75rem; font-weight: 600;', textContent: expense.is_locked ? 'Settled & locked' : 'Included in group balance' }),
              jumpBtn,
              extraBtn
            );
          } else {
            const pendingCount = (expense.splits || []).filter((s) => s.confirm_status === 'pending').length;
            const approveBtn = el('button', { type: 'button', className: 'btn btn-primary btn-sm', disabled: mySplit.confirm_status === 'confirmed', textContent: mySplit.confirm_status === 'confirmed' ? 'You Approved' : 'Approve My Share' });
            const disputeBtn = el('button', { type: 'button', className: `btn btn-secondary btn-sm ${mySplit.confirm_status === 'rejected' ? '' : 'text-negative'}`, disabled: mySplit.confirm_status === 'rejected', textContent: mySplit.confirm_status === 'rejected' ? 'Disputed' : 'Dispute' });
            approveBtn.addEventListener('click', () => confirmShare('confirmed', [approveBtn, disputeBtn]));
            disputeBtn.addEventListener('click', () => confirmShare('rejected', [approveBtn, disputeBtn]));

            const canDelete = expense.status !== 'confirmed' && (expense.paid_by === ctx.user?.id || currentGroup.created_by === ctx.user?.id);
            const delBtn = canDelete
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-danger-ghost btn-sm',
                  textContent: 'Delete',
                  onClick: () => {
                    confirmDialog({
                      title: 'Delete Shared Bill?',
                      message: `Delete "${expense.description}" (${formatCents(expense.total_cents)}) from ${currentGroup.name}?`,
                      confirmLabel: 'Delete Bill',
                      onConfirm: async () => {
                        await window.LedgerApi.deleteSharedExpense(currentGroup.id, expense.id);
                        announce('Shared bill deleted.', 'info');
                        await ctx.refreshAll();
                      },
                    });
                  },
                })
              : null;

            actionsBox.replaceChildren(
              mySplit.confirm_status === 'confirmed' && pendingCount > 0
                ? el('span', { className: 'muted', style: 'font-size: 0.75rem;', textContent: `Waiting for ${pendingCount} ${pendingCount === 1 ? 'member' : 'members'}` })
                : null,
              approveBtn,
              disputeBtn,
              delBtn
            );
          }
        }
        return card;
      })
    );
  }

  function mount(panel, ctx) {
    panel.querySelector('#new-group-btn').addEventListener('click', () => openNewGroupModal(ctx));
    panel.querySelector('#empty-new-group-btn').addEventListener('click', () => openNewGroupModal(ctx));
    panel.querySelector('#join-group-btn').addEventListener('click', () => openJoinGroupModal(ctx));
    panel.querySelector('#empty-join-group-btn').addEventListener('click', () => openJoinGroupModal(ctx));
    panel.querySelector('#add-friend-btn').addEventListener('click', () => openAddMemberModal(ctx));
    panel.querySelector('#add-bill-btn').addEventListener('click', () => openSplitModal(ctx));
    panel.querySelector('#empty-add-bill-btn').addEventListener('click', () => openSplitModal(ctx));

    panel.querySelector('#group-selector-dropdown').addEventListener('change', (e) => {
      ctx.state.selectedGroupId = Number(e.target.value);
      ctx.refreshAll();
    });

    panel.querySelector('#invite-code-btn').addEventListener('click', async (e) => {
      const code = e.currentTarget.dataset.code || '';
      if (!code) return;
      try {
        await copyText(code);
        announce(`Copied invite code ${code}`, 'info');
      } catch {
        announce(`Invite code: ${code}`, 'info');
      }
    });

    panel.querySelector('#rotate-code-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!currentGroup) return;
      btn.disabled = true;
      try {
        const res = await window.LedgerApi.rotateGroupInviteCode(currentGroup.id);
        announce(`New invite code: ${res.invite_code}`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not rotate code.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    panel.querySelector('#leave-group-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!currentGroup) return;
      btn.disabled = true;
      btn.textContent = 'Leaving...';
      try {
        await window.LedgerApi.leaveGroup(currentGroup.id);
        ctx.state.selectedGroupId = null;
        announce(`Left "${currentGroup.name}"`, 'info');
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not leave group.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Leave Group';
      }
    });

    panel.querySelector('#approve-all-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!currentGroup) return;
      btn.disabled = true;
      btn.textContent = 'Approving...';
      try {
        const res = await window.LedgerApi.approveAllGroupExpenses(currentGroup.id);
        announce(`Approved ${res.approvedCount || 0} pending splits`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not approve bills.', 'error');
        btn.disabled = false;
      }
    });
  }

  window.LedgerViews.groups = { mount, refresh: loadGroupsPage };
})();
