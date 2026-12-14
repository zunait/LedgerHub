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
    waveOverlay,
    openDialog,
    closeDialog,
    confirmDialog,
    announce,
  } = window.LedgerUtils;

  let currentGroup = null;
  let currentMembers = [];
  let currentBalances = [];
  let currentHistory = [];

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
        if (res.group) {
          ctx.state.selectedGroupId = res.group.id;
          ctx.state.groupsViewMode = 'detail';
        }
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
        if (res.group) {
          ctx.state.selectedGroupId = res.group.id;
          ctx.state.groupsViewMode = 'detail';
        }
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

    openDialog(`Add Friend to ${currentGroup.name}`, form);
  }

  function openGroupLoanModal(ctx) {
    if (!currentGroup) return;
    const otherMembers = currentMembers.filter((m) => m.id !== ctx.user?.id);
    if (otherMembers.length === 0) {
      announce('Add at least one friend to this group first.', 'info');
      return openAddMemberModal(ctx);
    }

    const form = cloneTemplate('group-loan-tpl');
    const errorBox = form.querySelector('.alert-error');
    const borrowBtn = form.querySelector('#gloan-borrow-btn');
    const lendBtn = form.querySelector('#gloan-lend-btn');
    const friendLabel = form.querySelector('#gloan-friend-label');
    const friendSelect = form.querySelector('#gloan-friend');
    const amtInput = form.querySelector('#gloan-amount');
    const noteInput = form.querySelector('#gloan-note');
    const submitBtn = form.querySelector('.modal-submit');

    let mode = 'borrow';
    form.querySelector('#gloan-amt-label').textContent = `Amount (${getCurrencySymbol()})`;
    friendSelect.replaceChildren(
      ...otherMembers.map((m) => el('option', { value: String(m.id), textContent: m.name }))
    );

    const setMode = (next) => {
      mode = next;
      const isBorrow = next === 'borrow';
      borrowBtn.classList.toggle('active', isBorrow);
      lendBtn.classList.toggle('active', !isBorrow);
      borrowBtn.setAttribute('aria-pressed', String(isBorrow));
      lendBtn.setAttribute('aria-pressed', String(!isBorrow));
      friendLabel.textContent = isBorrow ? 'Borrow From' : 'Lent To';
    };
    borrowBtn.addEventListener('click', () => setMode('borrow'));
    lendBtn.addEventListener('click', () => setMode('lend'));
    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const cents = parseAmount(amtInput.value, false);
      if (!cents) {
        setFormError(errorBox, `Enter a valid amount greater than ${formatCents(0)}.`);
        amtInput.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating...';
      try {
        const res = await window.LedgerApi.createGroupLoan(currentGroup.id, {
          friend_id: Number(friendSelect.value),
          mode,
          amount_cents: cents,
          note: noteInput.value.trim(),
        });
        closeDialog();
        announce('QR loan request created.', 'success');
        await ctx.refreshAll();
        if (res?.loanRequest) openQrLoanModal(res.loanRequest, ctx);
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not create loan request.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create QR Request';
      }
    });

    openDialog('Friend Loan (QR Proof)', form);
  }

  function openQrLoanModal(loanReq, ctx) {
    const isPending = loanReq.status === 'pending';
    const isApproved = loanReq.status === 'approved';
    const isApprover = Number(loanReq.approver_id) === ctx.user?.id;
    const isRequester = Number(loanReq.requested_by) === ctx.user?.id;
    const qrUrl = `${window.location.origin}/?loan_token=${encodeURIComponent(loanReq.qr_token)}#groups`;

    const badgeCls = isApproved ? 'badge-confirmed' : isPending ? 'badge-pending' : 'badge-rejected';
    const badgeText = isApproved ? 'QR Verified' : isPending ? 'Pending QR' : 'Declined';

    const summaryCard = el(
      'div',
      { className: 'sub-tile', style: 'padding: 14px; align-items: center;' },
      el(
        'div',
        { className: 'form-stack', style: 'gap: 4px;' },
        el('div', { className: 'row-actions', style: 'gap: 8px;' }, el('strong', { textContent: `${loanReq.lender_name} -> ${loanReq.borrower_name}` }), el('span', { className: `badge ${badgeCls}`, textContent: badgeText })),
        el('span', { className: 'muted', style: 'font-size: 0.8125rem;', textContent: isApproved && loanReq.approved_at ? `Verified by ${loanReq.approver_name} · ${formatShortDate(loanReq.approved_at, true)}` : `Waiting for ${loanReq.approver_name} to scan & confirm` })
      ),
      el('strong', { className: 'tabular-nums', style: 'font-size: 1.2rem; font-weight: 800;', textContent: formatCents(loanReq.amount_cents) })
    );

    const noteBox = el(
      'div',
      { className: 'loan-detail-note' },
      el('div', { className: 'muted', style: 'font-size: 0.75rem; font-weight: 700; margin-bottom: 4px;', textContent: 'Loan Proof & Note' }),
      el('p', { style: 'margin: 0; font-size: 0.875rem;', className: loanReq.note ? '' : 'muted', textContent: loanReq.note || 'No note added.' })
    );

    const qrSection = isPending && window.LedgerQr?.createQrSvg
      ? el(
          'div',
          { className: 'qr-card-box' },
          window.LedgerQr.createQrSvg(qrUrl, 176),
          el('span', { className: 'muted', style: 'font-size: 0.78rem; text-align: center;', textContent: isApprover ? 'Confirm below to verify and add to Who Pays Whom.' : `Ask ${loanReq.approver_name} to scan this QR code or open Notifications.` }),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            textContent: 'Copy QR Link',
            onClick: async () => {
              try {
                await copyText(qrUrl);
                announce('Copied QR verification link.', 'info');
              } catch {
                announce(qrUrl, 'info');
              }
            },
          })
        )
      : null;

    const actions = el('div', { className: 'modal-actions', style: 'justify-content: flex-end;' });
    if (isPending && isApprover) {
      const declineBtn = el('button', { type: 'button', className: 'btn btn-danger-ghost btn-sm', textContent: 'Decline' });
      const approveBtn = el('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: '✓ Approve Loan' });
      const respond = async (status) => {
        declineBtn.disabled = approveBtn.disabled = true;
        try {
          await window.LedgerApi.respondGroupLoan(loanReq.qr_token, status);
          closeDialog();
          announce(status === 'approved' ? 'Loan verified and added to group balance!' : 'Loan request declined.', status === 'approved' ? 'success' : 'info');
          await ctx.refreshAll();
        } catch (err) {
          announce(err.message || 'Could not update loan request.', 'error');
          declineBtn.disabled = approveBtn.disabled = false;
        }
      };
      approveBtn.addEventListener('click', () => respond('approved'));
      declineBtn.addEventListener('click', () => respond('rejected'));
      actions.append(declineBtn, approveBtn);
    } else if (isPending && isRequester) {
      actions.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-danger-ghost btn-sm',
          textContent: 'Cancel Request',
          onClick: () => {
            confirmDialog({
              title: 'Cancel Loan Request?',
              message: `Cancel the ${formatCents(loanReq.amount_cents)} QR loan request with ${loanReq.approver_name}?`,
              confirmLabel: 'Cancel Request',
              onCancel: () => openQrLoanModal(loanReq, ctx),
              onConfirm: async () => {
                await window.LedgerApi.cancelGroupLoan(loanReq.group_id, loanReq.id);
                announce('Loan request cancelled.', 'info');
                await ctx.refreshAll();
              },
            });
          },
        })
      );
    }

    openDialog('Group Loan (QR Proof)', el('div', { className: 'form-stack' }, summaryCard, noteBox, qrSection, actions.childNodes.length ? actions : null));
  }

  async function openLoanToken(token, ctx) {
    try {
      const res = await window.LedgerApi.getGroupLoanByToken(token);
      const loanRequest = res?.loanRequest;
      if (!loanRequest) return;
      ctx.state.selectedGroupId = loanRequest.group_id;
      ctx.state.groupsViewMode = 'detail';
      await ctx.refreshAll();
      openQrLoanModal(loanRequest, ctx);
    } catch (err) {
      announce(err.message || 'Could not open QR loan request.', 'error');
    }
  }

  function openSplitModal(ctx, adjustmentFor = null) {
    if (!currentGroup) return;
    const isAdjustment = Boolean(adjustmentFor);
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
    dateInput.value = getTodayDate();

    paidBySelect.replaceChildren(
      ...currentMembers.map((m) => el('option', { value: String(m.id), textContent: m.id === ctx.user?.id ? `${m.name} (You)` : m.name }))
    );
    if (ctx.user?.id && currentMembers.some((m) => m.id === ctx.user.id)) paidBySelect.value = String(ctx.user.id);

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
        el('label', { htmlFor: id, style: 'font-weight: 500;', textContent: member.id === ctx.user?.id ? `${member.name} (You)` : member.name }),
        input
      );
      return { member, input, row };
    });
    form.querySelector('#split-custom-rows').replaceChildren(...customRows.map((r) => r.row));

    let splitType = 'equal';
    function updatePreviews() {
      const totalCents = parseAmount(totalInput.value, false);
      if (splitType === 'equal') {
        const chosen = participantCheckboxes.filter((p) => p.cb.checked);
        if (!totalCents || chosen.length === 0) {
          equalPreview.textContent = chosen.length === 0 ? 'Select at least one person.' : 'Enter total amount to preview split.';
          return;
        }
        const base = Math.floor(totalCents / chosen.length);
        const rem = totalCents % chosen.length;
        equalPreview.textContent = `Each pays ${formatCents(base)}${rem > 0 ? ' (+৳0.01 remainder)' : ''} · ${chosen.length} people`;
      } else {
        const sumCents = customRows.reduce((s, r) => s + (parseAmount(r.input.value || '0', true) || 0), 0);
        if (!totalCents) {
          customBanner.textContent = `Custom sum: ${formatCents(sumCents)}`;
          customBanner.className = 'sub-tile tabular-nums';
          return;
        }
        const diff = totalCents - sumCents;
        customBanner.textContent = diff === 0
          ? `Exact match: ${formatCents(sumCents)}`
          : `${formatCents(sumCents)} of ${formatCents(totalCents)} (${diff > 0 ? `${formatCents(diff)} left` : `${formatCents(Math.abs(diff))} over`})`;
        customBanner.className = `sub-tile tabular-nums ${diff === 0 ? 'text-positive' : 'text-negative'}`;
      }
    }

    if (isAdjustment) {
      descInput.value = `Adjustment: ${adjustmentFor.description}`.slice(0, 120);
      totalInput.value = (Number(adjustmentFor.total_cents) / 100).toFixed(2);
    }

    const setSplitType = (next) => {
      splitType = next;
      const isEq = next === 'equal';
      equalBtn.classList.toggle('active', isEq);
      customBtn.classList.toggle('active', !isEq);
      equalBtn.setAttribute('aria-pressed', String(isEq));
      customBtn.setAttribute('aria-pressed', String(!isEq));
      equalPanel.classList.toggle('hidden', !isEq);
      customPanel.classList.toggle('hidden', isEq);
      updatePreviews();
    };

    equalBtn.addEventListener('click', () => setSplitType('equal'));
    customBtn.addEventListener('click', () => setSplitType('custom'));
    totalInput.addEventListener('input', updatePreviews);
    participantCheckboxes.forEach((p) => p.cb.addEventListener('change', updatePreviews));
    customRows.forEach((r) => r.input.addEventListener('input', updatePreviews));
    updatePreviews();

    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const desc = descInput.value.trim();
      if (!desc) return setFormError(errorBox, 'Bill description is required.');
      const totalCents = parseAmount(totalInput.value, false);
      if (!totalCents) return setFormError(errorBox, `Enter a valid total amount greater than ${formatCents(0)}.`);

      const payload = {
        description: desc,
        total_cents: totalCents,
        expense_date: dateInput.value,
        paid_by: Number(paidBySelect.value),
        split_type: splitType,
        ...(isAdjustment ? { adjustment_for_id: adjustmentFor.id } : {}),
      };

      if (splitType === 'equal') {
        const ids = participantCheckboxes.filter((p) => p.cb.checked).map((p) => p.member.id);
        if (ids.length === 0) return setFormError(errorBox, 'Select at least one participant.');
        payload.participant_ids = ids;
      } else {
        const splits = [];
        for (const r of customRows) {
          const shareCents = parseAmount(r.input.value || '0', true);
          if (shareCents === null) return setFormError(errorBox, `Enter a valid amount for ${r.member.name}.`);
          splits.push({ user_id: r.member.id, share_cents: shareCents });
        }
        if (splits.reduce((s, x) => s + x.share_cents, 0) !== totalCents) {
          return setFormError(errorBox, `Custom shares must equal ${formatCents(totalCents)}.`);
        }
        payload.splits = splits;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.createSharedExpense(currentGroup.id, payload);
        closeDialog();
        announce(`Added shared bill "${desc}"`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save shared bill.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save & Request Approval';
      }
    });

    openDialog(isAdjustment ? `Adjustment · ${currentGroup.name}` : `Add Bill · ${currentGroup.name}`, form);
  }

  function openBillDetailModal(expense, ctx) {
    const payerBase = expense.paid_by === ctx.user?.id ? 'You' : expense.paid_by_name;
    const payerLabel = expense.paid_by_former ? `${payerBase} (Former member)` : payerBase;
    const mySplit = (expense.splits || []).find((s) => s.user_id === ctx.user?.id);
    const waitingCount = (expense.splits || []).filter((s) => s.confirm_status === 'pending').length;
    const statusCls =
      expense.status === 'confirmed'
        ? 'badge-confirmed'
        : expense.status === 'rejected'
          ? 'badge-rejected'
          : mySplit?.confirm_status === 'pending'
            ? 'badge-pending'
            : 'badge-neutral';
    const statusLabel =
      expense.status === 'confirmed'
        ? 'Approved'
        : expense.status === 'rejected'
          ? 'Disputed'
          : !mySplit
            ? 'Not involved'
            : mySplit.confirm_status === 'confirmed'
              ? `Waiting on ${waitingCount} ${waitingCount === 1 ? 'member' : 'members'}`
              : 'Needs your approval';

    const headerCard = el(
      'div',
      { className: 'sub-tile', style: 'padding: 14px; align-items: center;' },
      el(
        'div',
        { className: 'form-stack', style: 'gap: 4px;' },
        el('div', { className: 'row-actions', style: 'gap: 6px;' }, el('span', { className: `badge ${statusCls}`, textContent: statusLabel }), expense.is_locked ? el('span', { className: 'badge badge-neutral', textContent: 'Locked' }) : null),
        el('span', { className: 'muted', style: 'font-size: 0.8125rem;', textContent: `Paid by ${payerLabel} · ${formatShortDate(expense.expense_date, true)}` })
      ),
      el('strong', { className: 'tabular-nums', style: 'font-size: 1.2rem; font-weight: 800;', textContent: formatCents(expense.total_cents) })
    );

    const splitsBox = el(
      'div',
      { className: 'form-stack', style: 'gap: 6px;' },
      el('div', { className: 'muted', style: 'font-size: 0.75rem; font-weight: 700;', textContent: expense.split_type === 'custom' ? 'Custom Splits' : 'Equal Splits' }),
      ...(expense.splits || []).map((s) => {
        const name = s.user_id === ctx.user?.id ? `${s.name} (You)` : s.name;
        const cls = s.confirm_status === 'confirmed' ? 'text-positive' : s.confirm_status === 'rejected' ? 'text-negative' : 'text-warning';
        const st = s.confirm_status === 'confirmed' ? 'Approved' : s.confirm_status === 'rejected' ? 'Disputed' : 'Waiting';
        return el(
          'div',
          { className: 'sub-tile' },
          el('span', { style: 'font-size: 0.8125rem; font-weight: 600;', textContent: name }),
          el('span', { className: 'tabular-nums', style: 'font-size: 0.8125rem;' }, `${formatCents(s.share_cents)} · `, el('span', { className: cls, style: 'font-weight: 700;', textContent: st }))
        );
      })
    );

    const actions = el('div', { className: 'modal-actions', style: 'justify-content: space-between;' });
    const confirmShare = (status) => {
      const isApprove = status === 'confirmed';
      const myAmtText = mySplit ? ` (${formatCents(mySplit.share_cents)})` : '';
      confirmDialog({
        title: isApprove ? 'Approve Your Share?' : 'Dispute Shared Bill?',
        message: isApprove
          ? `Approve your share${myAmtText} of "${expense.description}" paid by ${payerLabel}?`
          : `Dispute "${expense.description}" (${formatCents(expense.total_cents)})? This rejects the bill from group balances.`,
        confirmLabel: isApprove ? 'Approve Share' : 'Dispute Bill',
        confirmBusyLabel: isApprove ? 'Approving...' : 'Disputing...',
        confirmClass: isApprove ? 'btn btn-primary' : 'btn btn-danger-ghost',
        onCancel: () => openBillDetailModal(expense, ctx),
        onConfirm: async () => {
          const res = await window.LedgerApi.confirmSharedExpense(currentGroup.id, expense.id, status);
          const msg =
            status === 'rejected'
              ? 'Bill disputed'
              : res?.expense?.status === 'confirmed'
                ? 'Bill approved & added to group balance!'
                : 'Your share approved! Waiting for other members.';
          announce(msg, status === 'confirmed' ? 'success' : 'info');
          await ctx.refreshAll();
        },
      });
    };

    const leftActions = el('div', { className: 'row-actions' });
    const canDelete = expense.status !== 'confirmed' && (expense.paid_by === ctx.user?.id || currentGroup.created_by === ctx.user?.id);
    if (canDelete) {
      leftActions.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-danger-ghost btn-sm',
          textContent: 'Delete',
          onClick: () => {
            confirmDialog({
              title: 'Delete Shared Bill?',
              message: `Delete "${expense.description}" (${formatCents(expense.total_cents)}) from ${currentGroup.name}?`,
              confirmLabel: 'Delete Bill',
              onCancel: () => openBillDetailModal(expense, ctx),
              onConfirm: async () => {
                await window.LedgerApi.deleteSharedExpense(currentGroup.id, expense.id);
                announce('Shared bill deleted.', 'info');
                await ctx.refreshAll();
              },
            });
          },
        })
      );
    }

    const rightActions = el('div', { className: 'row-actions' });
    if (!mySplit) {
      rightActions.appendChild(el('span', { className: 'muted', style: 'font-size: 0.78rem;', textContent: 'You are not in this split' }));
    } else if (mySplit) {
      if (expense.status === 'confirmed') {
        if (expense.is_locked) {
          rightActions.appendChild(el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: '+ Adjustment', onClick: () => openSplitModal(ctx, expense) }));
        } else {
          rightActions.appendChild(el('button', { type: 'button', className: 'btn btn-danger-ghost btn-sm', textContent: 'Dispute', onClick: () => confirmShare('rejected') }));
        }
      } else {
        if (mySplit.confirm_status !== 'rejected') {
          rightActions.appendChild(el('button', { type: 'button', className: 'btn btn-secondary btn-sm text-negative', textContent: 'Dispute', onClick: () => confirmShare('rejected') }));
        }
        if (mySplit.confirm_status !== 'confirmed') {
          rightActions.appendChild(el('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: 'Approve My Share', onClick: () => confirmShare('confirmed') }));
        }
      }
    }

    actions.append(leftActions, rightActions);
    openDialog(expense.description, el('div', { className: 'form-stack' }, headerCard, splitsBox, actions));
  }

  function openMembersSettingsModal(ctx) {
    if (!currentGroup) return;
    const isOwner = currentGroup.my_role === 'owner' || currentGroup.created_by === ctx.user?.id;
    const balanceByUser = new Map(currentBalances.map((b) => [b.userId, b.netCents]));

    const inviteRow = el(
      'div',
      { className: 'sub-tile', style: 'flex-wrap: wrap; gap: 8px;' },
      el('div', {}, el('div', { className: 'muted', style: 'font-size: 0.72rem;', textContent: 'Invite Code' }), el('strong', { style: 'font-family: var(--font-mono); letter-spacing: 0.06em;', textContent: currentGroup.invite_code })),
      el(
        'div',
        { className: 'row-actions', style: 'gap: 6px;' },
        el('button', {
          type: 'button',
          className: 'chip-btn main',
          textContent: 'Copy',
          onClick: async () => {
            await copyText(currentGroup.invite_code).catch(() => {});
            announce(`Copied invite code ${currentGroup.invite_code}`, 'info');
          },
        }),
        isOwner
          ? el('button', {
              type: 'button',
              className: 'chip-btn',
              textContent: 'Rotate Code',
              onClick: async () => {
                try {
                  const res = await window.LedgerApi.rotateInviteCode(currentGroup.id);
                  announce(`New invite code: ${res.invite_code}`, 'success');
                  closeDialog();
                  await ctx.refreshAll();
                } catch (err) {
                  announce(err.message || 'Could not rotate code.', 'error');
                }
              },
            })
          : null
      )
    );

    const membersBox = el(
      'div',
      { className: 'form-stack', style: 'gap: 6px;' },
      el('div', { className: 'field-head' }, el('strong', { style: 'font-size: 0.875rem;', textContent: `Members (${currentMembers.length})` }), el('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: '+ Add Friend', onClick: () => openAddMemberModal(ctx) })),
      ...currentMembers.map((member) => {
        const net = balanceByUser.get(member.id) ?? 0;
        const isSelf = member.id === ctx.user?.id;
        const memberIsOwner = member.role === 'owner' || member.id === currentGroup.created_by;
        const controls = [];
        if (isOwner && !isSelf) {
          controls.push(
            el('button', {
              type: 'button',
              className: 'chip-btn',
              textContent: 'Make Owner',
              onClick: async () => {
                try {
                  await window.LedgerApi.transferGroupOwnership(currentGroup.id, member.id);
                  announce(`Transferred ownership to ${member.name}`, 'success');
                  closeDialog();
                  await ctx.refreshAll();
                } catch (err) {
                  announce(err.message || 'Could not transfer ownership.', 'error');
                }
              },
            })
          );
          if (net === 0) {
            controls.push(
              el('button', {
                type: 'button',
                className: 'chip-btn danger',
                textContent: 'Remove',
                onClick: async () => {
                  try {
                    await window.LedgerApi.removeGroupMember(currentGroup.id, member.id);
                    announce(`Removed ${member.name}`, 'info');
                    closeDialog();
                    await ctx.refreshAll();
                  } catch (err) {
                    announce(err.message || 'Could not remove member.', 'error');
                  }
                },
              })
            );
          }
        }
        return el(
          'div',
          { className: 'sub-tile', style: 'flex-wrap: wrap; gap: 8px;' },
          el('div', { className: 'row-actions', style: 'gap: 6px;' }, el('span', { style: isSelf ? 'font-weight: 700;' : '', textContent: isSelf ? `${member.name} (You)` : member.name }), memberIsOwner ? el('span', { className: 'badge badge-neutral', style: 'font-size: 0.68rem;', textContent: 'Owner' }) : null, ...controls),
          el('span', { className: `tabular-nums ${net > 0 ? 'text-positive' : net < 0 ? 'text-negative' : 'muted'}`, style: 'font-weight: 700;', textContent: formatSignedCents(net) })
        );
      })
    );

    const historyDrawer = el(
      'details',
      { className: 'drawer-section' },
      el('summary', { className: 'drawer-summary', textContent: `Settlement History (${currentHistory.length})` }),
      currentHistory.length === 0
        ? el('p', { className: 'muted', style: 'margin: 8px 0 0 0; font-size: 0.8125rem;', textContent: 'No settlements recorded yet.' })
        : el(
            'div',
            { className: 'form-stack', style: 'gap: 6px; margin-top: 8px;' },
            ...currentHistory.map((item) =>
              el(
                'div',
                { className: 'sub-tile' },
                el('div', {}, el('div', { style: 'font-size: 0.8125rem; font-weight: 600;', textContent: `${item.payer_name} paid ${item.receiver_name}` }), el('div', { className: 'muted tabular-nums', style: 'font-size: 0.72rem;', textContent: formatShortDate(item.settled_at, true) })),
                el('span', { className: 'tabular-nums', style: 'font-weight: 700;', textContent: formatCents(item.amount_cents) })
              )
            )
          )
    );

    const leaveBtn = el('button', {
      type: 'button',
      className: 'btn btn-danger-ghost btn-sm',
      textContent: 'Leave Group',
      onClick: () => {
        confirmDialog({
          title: 'Leave Group?',
          message: `Leave "${currentGroup.name}"? Your balance must be settled first.`,
          confirmLabel: 'Leave Group',
          onCancel: () => openMembersSettingsModal(ctx),
          onConfirm: async () => {
            await window.LedgerApi.leaveGroup(currentGroup.id);
            ctx.state.selectedGroupId = null;
            ctx.state.groupsViewMode = 'list';
            announce(`Left "${currentGroup.name}"`, 'info');
            await ctx.refreshAll();
          },
        });
      },
    });

    openDialog(`${currentGroup.name} · Members`, el('div', { className: 'form-stack' }, inviteRow, membersBox, historyDrawer, el('div', { className: 'modal-actions', style: 'justify-content: flex-start;' }, leaveBtn)));
  }

  async function loadGroupsPage(ctx) {
    const { groups = [] } = await window.LedgerApi.getGroups();
    const listSec = document.getElementById('groups-list-section');
    const detailSec = document.getElementById('groups-detail-section');

    const hasValidGroup = Boolean(ctx.state.selectedGroupId && groups.some((g) => g.id === ctx.state.selectedGroupId));
    if (!hasValidGroup) {
      ctx.state.selectedGroupId = groups[0] ? groups[0].id : null;
      ctx.state.groupsViewMode = 'list';
    }

    const inDetail = ctx.state.groupsViewMode === 'detail' && hasValidGroup;
    ctx.syncUrlHash?.({ replace: true });
    listSec.classList.toggle('hidden', inDetail);
    detailSec.classList.toggle('hidden', !inDetail);

    if (!inDetail) {
      currentGroup = null;
      document.getElementById('groups-empty').classList.toggle('hidden', groups.length > 0);
      const tray = document.getElementById('groups-directory-tray');
      tray.classList.toggle('hidden', groups.length === 0);
      if (groups.length > 0) {
        document.getElementById('groups-directory-list').replaceChildren(
          ...groups.map((g) => {
            const card = cloneTemplate('group-dir-card-tpl');
            const net = Number(g.netCents || 0);
            card.prepend(waveOverlay('rgba(67, 56, 202, 0.05)'));
            card.querySelector('.g-dir-name').textContent = g.name;
            card.querySelector('.g-dir-members').textContent = `${g.memberCount} ${g.memberCount === 1 ? 'member' : 'members'}`;
            const pendBadge = card.querySelector('.g-dir-pending');
            if (Number(g.pendingCount || 0) > 0) {
              pendBadge.classList.remove('hidden');
              pendBadge.textContent = `${g.pendingCount} pending`;
            }
            const netEl = card.querySelector('.g-dir-net');
            const pendCount = Number(g.pendingCount || 0);
            netEl.textContent = net === 0 ? (pendCount > 0 ? 'Pending' : 'Settled') : formatSignedCents(net);
            netEl.className = `row-amount tabular-nums loan-amt g-dir-net ${net > 0 ? 'text-positive' : net < 0 ? 'text-negative' : 'muted'}`;
            card.addEventListener('click', () => {
              ctx.state.selectedGroupId = g.id;
              ctx.state.groupsViewMode = 'detail';
              ctx.syncUrlHash?.({ replace: false });
              ctx.refreshAll();
            });
            return card;
          })
        );
      }
      return;
    }

    const selectedId = ctx.state.selectedGroupId;
    const [detail, settlements] = await Promise.all([
      window.LedgerApi.getGroupDetail(selectedId),
      window.LedgerApi.getGroupSettlements(selectedId),
    ]);

    currentGroup = detail.group;
    currentMembers = detail.members || [];
    currentBalances = settlements.balances || [];
    currentHistory = settlements.history || [];
    const expenses = detail.expenses || [];
    const loanRequests = detail.loanRequests || [];
    const transfers = settlements.simplifiedTransfers || [];

    // Hero Card
    document.getElementById('group-summary-name').textContent = currentGroup.name;
    document.getElementById('group-summary-count').textContent = `${currentMembers.length} ${currentMembers.length === 1 ? 'member' : 'members'}`;
    document.getElementById('group-members-btn').textContent = `Members (${currentMembers.length}) · Settings`;
    document.getElementById('invite-code-btn').dataset.code = currentGroup.invite_code;
    document.getElementById('invite-code-text').textContent = currentGroup.invite_code;

    const myBal = currentBalances.find((b) => b.userId === ctx.user?.id);
    const myNet = Number(myBal?.netCents || 0);
    const pendingTotalCents =
      expenses.filter((e) => e.status === 'pending').reduce((s, e) => s + Number(e.total_cents || 0), 0) +
      loanRequests.filter((l) => l.status === 'pending').reduce((s, l) => s + Number(l.amount_cents || 0), 0);
    const confirmedTotalCents =
      expenses.filter((e) => e.status === 'confirmed').reduce((s, e) => s + Number(e.total_cents || 0), 0) +
      loanRequests.filter((l) => l.status === 'approved').reduce((s, l) => s + Number(l.amount_cents || 0), 0);

    document.getElementById('group-my-net-val').textContent = myNet === 0 ? formatCents(0) : formatSignedCents(myNet);
    const pendingSuffix = pendingTotalCents > 0 ? ` · ${formatCents(pendingTotalCents)} pending approval` : '';
    document.getElementById('group-my-net-sub').textContent =
      myNet > 0
        ? `Your net balance · Owed to you${pendingSuffix}`
        : myNet < 0
          ? `Your net balance · You owe${pendingSuffix}`
          : pendingTotalCents > 0
            ? `Your net balance · ${formatCents(pendingTotalCents)} awaiting approval (not counted yet)`
            : confirmedTotalCents > 0
              ? `Your net balance · Settled (${formatCents(confirmedTotalCents)} approved bills)`
              : 'Your net balance · All settled in this group';

    // Who Pays Whom
    document.getElementById('transfers-settled-banner').classList.toggle('hidden', transfers.length > 0);
    const transfersList = document.getElementById('transfers-list');
    transfersList.classList.toggle('hidden', transfers.length === 0);
    transfersList.replaceChildren(
      ...transfers.map((tr) => {
        const fromLabel = tr.fromUserId === ctx.user?.id ? `${tr.fromName} (You)` : tr.fromName;
        const toLabel = tr.toUserId === ctx.user?.id ? `${tr.toName} (You)` : tr.toName;
        const isReceiver = tr.toUserId === ctx.user?.id;
        const isPayer = tr.fromUserId === ctx.user?.id;

        const rightControl = isReceiver
          ? el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              textContent: 'Mark Received',
              onClick: () => {
                confirmDialog({
                  title: 'Confirm Payment Received?',
                  message: `Confirm that ${tr.fromName} paid you ${formatCents(tr.amountCents)}?`,
                  confirmLabel: 'Mark Received',
                  confirmBusyLabel: 'Recording...',
                  confirmClass: 'btn btn-primary',
                  onConfirm: async () => {
                    await window.LedgerApi.createSettlement({
                      group_id: currentGroup.id,
                      payer_id: tr.fromUserId,
                      receiver_id: tr.toUserId,
                      amount_cents: tr.amountCents,
                      note: 'Confirmed received via LedgerHub',
                    });
                    announce(`Confirmed ${tr.fromName} paid you ${formatCents(tr.amountCents)}`, 'success');
                    await ctx.refreshAll();
                  },
                });
              },
            })
          : el('span', {
              className: 'badge badge-neutral',
              textContent: isPayer ? `Awaiting ${tr.toName} to confirm` : `Pending (${tr.toName} confirms)`,
            });

        return el(
          'div',
          { className: 'sub-tile', style: 'padding: 12px 14px; border: 1px solid var(--border-subtle); flex-wrap: wrap;' },
          el('div', { className: 'row-actions', style: 'gap: 6px; font-weight: 600;' }, el('span', { textContent: fromLabel }), el('span', { className: 'muted', style: 'font-weight: 400;', textContent: 'pays' }), el('span', { textContent: toLabel }), el('span', { className: 'tabular-nums', style: 'color: var(--accent-primary); font-weight: 700;', textContent: formatCents(tr.amountCents) })),
          rightControl
        );
      })
    );

    // Compact Bills & QR Group Loans List
    const myPendingCount = expenses.filter(
      (exp) => exp.status !== 'rejected' && (exp.splits || []).some((s) => s.user_id === ctx.user?.id && s.confirm_status === 'pending')
    ).length;
    const approveAllBtn = document.getElementById('approve-all-btn');
    approveAllBtn.classList.toggle('hidden', myPendingCount === 0);
    approveAllBtn.textContent = `Approve All (${myPendingCount})`;

    const hasItems = expenses.length > 0 || loanRequests.length > 0;
    document.getElementById('bills-empty').classList.toggle('hidden', hasItems);
    const billsList = document.getElementById('bills-list');
    billsList.classList.toggle('hidden', !hasItems);

    const loanCards = loanRequests.map((lr) => {
      const card = cloneTemplate('group-item-card-tpl');
      const isPending = lr.status === 'pending';
      const isApproved = lr.status === 'approved';
      card.prepend(waveOverlay(isApproved ? 'rgba(13, 148, 136, 0.055)' : 'rgba(217, 119, 6, 0.055)'));
      card.querySelector('.g-item-sq').className = `squircle loan-squircle g-item-sq ${isApproved ? 'sq-mint' : isPending ? 'sq-amber' : 'sq-rose'}`;
      card.querySelector('.g-item-icon').textContent = 'qr_code_2';
      card.querySelector('.g-item-title').textContent = `${lr.lender_name} -> ${lr.borrower_name}`;
      const badge = card.querySelector('.g-item-badge');
      badge.className = `badge ${isApproved ? 'badge-confirmed' : isPending ? 'badge-pending' : 'badge-rejected'}`;
      badge.textContent = isApproved ? 'QR Verified' : isPending ? 'Pending QR' : 'Declined';
      card.querySelector('.g-item-sub').textContent = lr.note ? lr.note : 'Group Loan';
      card.querySelector('.g-item-amt').textContent = formatCents(lr.amount_cents);
      card.addEventListener('click', () => openQrLoanModal(lr, ctx));
      return card;
    });

    const billCards = expenses.map((expense) => {
      const card = cloneTemplate('group-item-card-tpl');
      const isConfirmed = expense.status === 'confirmed';
      const isRejected = expense.status === 'rejected';
      const mySplit = (expense.splits || []).find((s) => s.user_id === ctx.user?.id);
      const waitingCount = (expense.splits || []).filter((s) => s.confirm_status === 'pending').length;
      const payerLabel = expense.paid_by === ctx.user?.id ? 'You' : expense.paid_by_name;
      card.prepend(waveOverlay(isConfirmed ? 'rgba(13, 148, 136, 0.055)' : 'rgba(67, 56, 202, 0.05)'));
      card.querySelector('.g-item-sq').className = `squircle loan-squircle g-item-sq ${isConfirmed ? 'sq-mint' : isRejected ? 'sq-rose' : 'sq-indigo'}`;
      card.querySelector('.g-item-icon').textContent = 'receipt_long';
      card.querySelector('.g-item-title').textContent = expense.description;
      const badge = card.querySelector('.g-item-badge');
      if (isConfirmed) {
        badge.className = 'badge badge-confirmed g-item-badge';
        badge.textContent = 'Approved';
      } else if (isRejected) {
        badge.className = 'badge badge-rejected g-item-badge';
        badge.textContent = 'Disputed';
      } else if (!mySplit) {
        badge.className = 'badge badge-neutral g-item-badge';
        badge.textContent = 'Not involved';
      } else if (mySplit.confirm_status === 'confirmed') {
        badge.className = 'badge badge-neutral g-item-badge';
        badge.textContent = `Waiting (${waitingCount})`;
      } else {
        badge.className = 'badge badge-pending g-item-badge';
        badge.textContent = 'Needs your approval';
      }
      card.querySelector('.g-item-sub').textContent = `${payerLabel} · ${formatShortDate(expense.expense_date)}`;
      card.querySelector('.g-item-amt').textContent = formatCents(expense.total_cents);
      card.addEventListener('click', () => openBillDetailModal(expense, ctx));
      return card;
    });

    billsList.replaceChildren(...loanCards, ...billCards);
  }

  function mount(panel, ctx) {
    panel.querySelector('#new-group-btn')?.addEventListener('click', () => openNewGroupModal(ctx));
    panel.querySelector('#empty-new-group-btn')?.addEventListener('click', () => openNewGroupModal(ctx));
    panel.querySelector('#join-group-btn')?.addEventListener('click', () => openJoinGroupModal(ctx));
    panel.querySelector('#empty-join-group-btn')?.addEventListener('click', () => openJoinGroupModal(ctx));
    panel.querySelector('#groups-back-btn').addEventListener('click', () => {
      ctx.state.groupsViewMode = 'list';
      ctx.syncUrlHash?.({ replace: false });
      ctx.refreshAll();
    });
    panel.querySelector('#group-members-btn').addEventListener('click', () => openMembersSettingsModal(ctx));
    panel.querySelector('#add-bill-btn').addEventListener('click', () => openSplitModal(ctx));
    panel.querySelector('#empty-add-bill-btn').addEventListener('click', () => openSplitModal(ctx));
    panel.querySelector('#add-group-loan-btn').addEventListener('click', () => openGroupLoanModal(ctx));
    panel.querySelector('#empty-add-loan-btn').addEventListener('click', () => openGroupLoanModal(ctx));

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

    panel.querySelector('#approve-all-btn').addEventListener('click', () => {
      if (!currentGroup) return;
      const pendingCount = (document.getElementById('approve-all-btn')?.textContent || '').match(/\d+/)?.[0] || 'all';
      confirmDialog({
        title: 'Approve All Pending Bills?',
        message: `Confirm approving ${pendingCount} pending shared bill(s) in ${currentGroup.name}?`,
        confirmLabel: 'Approve All',
        confirmBusyLabel: 'Approving...',
        confirmClass: 'btn btn-primary',
        onConfirm: async () => {
          const res = await window.LedgerApi.approveAllGroupExpenses(currentGroup.id);
          announce(`Approved ${res.approvedCount || 0} pending splits`, 'success');
          await ctx.refreshAll();
        },
      });
    });
  }

  async function openBillById(groupId, expenseId, ctx) {
    try {
      const detail = await window.LedgerApi.getGroupDetail(groupId);
      currentGroup = detail.group;
      currentMembers = detail.members || [];
      const expense = (detail.expenses || []).find((e) => Number(e.id) === Number(expenseId));
      if (!expense) {
        return announce('Shared bill could not be found.', 'error');
      }
      openBillDetailModal(expense, ctx);
    } catch (err) {
      announce(err?.message || 'Could not load bill details.', 'error');
    }
  }

  window.LedgerViews.groups = { mount, refresh: loadGroupsPage, openLoanToken, openBillById };
})();
