(function () {
  window.LedgerViews = window.LedgerViews || {};
  const {
    el,
    cloneTemplate,
    setFormError,
    formatCents,
    formatOpticalCents,
    parseDollarsToCents,
    getCurrencySymbol,
    makeCategoryIcon,
    waveOverlay,
    updatePendingBadge,
    openDialog,
    closeDialog,
    confirmDialog,
    announce,
  } = window.LedgerUtils;

  function formatMonthLabel(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return monthStr || '';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, 1))
    );
  }

  function formatShortMonth(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return '';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, 1))
    );
  }

  function formatDateLabel(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return dateStr || '';
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, day))
    );
  }

  function getRemainingDays(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return 30;
    const [year, month] = monthStr.split('-').map(Number);
    const now = new Date();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const curMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    return monthStr === curMonth ? Math.max(1, daysInMonth - now.getUTCDate() + 1) : daysInMonth;
  }

  function openBudgetModal(budget, month, ctx) {
    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const form = cloneTemplate('home-budget-tpl');
    const errorBox = form.querySelector('.alert-error');
    const label = form.querySelector('label[for="home-budget-limit"]');
    const input = form.querySelector('#home-budget-limit');
    const submitBtn = form.querySelector('button[type="submit"]');

    label.textContent = `${formatMonthLabel(month)} Limit (${getCurrencySymbol()})`;
    input.value = hasLimit ? (Number(budget.limit_cents) / 100).toFixed(2) : '';

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const cents = parseDollarsToCents(input.value, { allowZero: true });
      if (!Number.isInteger(cents) || cents < 0) {
        setFormError(errorBox, 'Enter a valid non-negative budget amount.');
        input.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.setBudget({ month, limit_cents: cents });
        closeDialog();
        announce('Monthly budget updated.', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not update budget.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Monthly Budget';
      }
    });

    openDialog(hasLimit ? 'Edit Monthly Budget' : 'Set Monthly Budget', form);
  }

  function openGoalFormModal(ctx, existingGoal = null) {
    const isEdit = Boolean(existingGoal);
    const form = cloneTemplate('goal-form-tpl');
    const errorBox = form.querySelector('.alert-error');
    const titleInput = form.querySelector('#new-goal-title');
    const targetInput = form.querySelector('#new-goal-target');
    const submitBtn = form.querySelector('.modal-submit');

    form.querySelector('#goal-target-label').textContent = `Target Amount (${getCurrencySymbol()})`;
    if (isEdit) {
      titleInput.value = existingGoal.title;
      targetInput.value = (Number(existingGoal.target_cents) / 100).toFixed(2);
      submitBtn.textContent = 'Update Goal';
    }

    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const title = titleInput.value.trim();
      if (!title) return setFormError(errorBox, 'Please enter a goal name.');
      const targetCents = parseDollarsToCents(targetInput.value, { allowZero: false });
      if (!Number.isInteger(targetCents) || targetCents <= 0) {
        return setFormError(errorBox, 'Enter a valid target amount greater than 0.');
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        if (isEdit) await window.LedgerApi.updateGoal(existingGoal.id, { title, target_cents: targetCents });
        else await window.LedgerApi.createGoal({ title, target_cents: targetCents });
        closeDialog();
        announce(isEdit ? `Goal "${title}" updated` : `Goal "${title}" created`, 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save goal.');
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Update Goal' : 'Create Goal';
      }
    });

    openDialog(isEdit ? 'Edit Savings Goal' : 'New Savings Goal', form);
  }

  function openGoalManageModal(goal, goalContributions, month, ctx) {
    const pctNum = Math.min(100, Math.max(0, Number(goal.percent || 0)));
    const deposits = (goalContributions || []).filter((d) => Number(d.goal_id) === Number(goal.id));

    const summaryCard = el(
      'div',
      { className: 'sub-tile', style: 'padding: 14px; flex-direction: column; align-items: stretch; gap: 10px;' },
      el(
        'div',
        { className: 'kpi-head' },
        el('strong', { style: 'font-size: 1rem;', textContent: goal.title }),
        el('span', { className: `badge ${goal.achieved ? 'badge-confirmed' : 'badge-neutral'} tabular-nums`, textContent: goal.achieved ? 'Achieved!' : `${pctNum}%` })
      ),
      el('div', { className: 'muted tabular-nums', style: 'font-size: 0.875rem;', textContent: `${formatCents(goal.saved_cents)} saved of ${formatCents(goal.target_cents)}` }),
      el('div', { className: 'progress-track' }, el('div', { className: 'progress-fill', style: { width: `${pctNum}%` } }))
    );

    const actionRow = el(
      'div',
      { className: 'modal-actions', style: 'justify-content: space-between;' },
      el(
        'div',
        { className: 'row-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Edit',
          onClick: () => openGoalFormModal(ctx, goal),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger-ghost btn-sm',
          textContent: 'Delete',
          onClick: () => {
            confirmDialog({
              title: 'Delete Savings Goal?',
              message: `Delete "${goal.title}" and its saved progress (${formatCents(goal.saved_cents)})?`,
              confirmLabel: 'Delete Goal',
              confirmBusyLabel: 'Deleting...',
              onCancel: () => openGoalManageModal(goal, goalContributions, month, ctx),
              onConfirm: async () => {
                await window.LedgerApi.deleteGoal(goal.id);
                announce(`Deleted goal "${goal.title}"`, 'info');
                await ctx.refreshAll();
              },
            });
          },
        })
      ),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        textContent: '+ Save',
        onClick: () => window.LedgerQuickAdd?.open('goal', ctx, goal.id),
      })
    );

    const depSection =
      deposits.length > 0
        ? el(
            'div',
            { className: 'drawer-section' },
            el('div', { style: 'font-size: 0.78rem; font-weight: 700; color: var(--ink-sub);', textContent: `Deposits in ${month}` }),
            ...deposits.map((dep) =>
              el(
                'div',
                { className: 'sub-tile' },
                el(
                  'div',
                  {},
                  el('div', { style: 'font-size: 0.8125rem; font-weight: 600;', textContent: dep.note || 'Goal deposit' }),
                  el('div', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: dep.contributed_date })
                ),
                el(
                  'div',
                  { className: 'row-actions' },
                  el('span', { className: 'tabular-nums text-positive', style: 'font-weight: 700;', textContent: `+${formatCents(dep.amount_cents)}` }),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-danger-ghost btn-sm',
                    textContent: 'Undo',
                    onClick: () => {
                      confirmDialog({
                        title: 'Undo Deposit?',
                        message: `Undo the ${formatCents(dep.amount_cents)} deposit for "${goal.title}"?`,
                        confirmLabel: 'Undo Deposit',
                        confirmBusyLabel: 'Undoing...',
                        onCancel: () => openGoalManageModal(goal, goalContributions, month, ctx),
                        onConfirm: async () => {
                          await window.LedgerApi.deleteGoalContribution(dep.id);
                          announce('Deposit undone.', 'info');
                          await ctx.refreshAll();
                        },
                      });
                    },
                  })
                )
              )
            )
          )
        : el('p', { className: 'muted', style: 'margin: 0; font-size: 0.8125rem;', textContent: `No deposits recorded in ${month} yet.` });

    openDialog('Manage Savings Goal', el('div', { className: 'form-stack' }, summaryCard, actionRow, depSection));
  }

  let latestBudget = {};
  let latestPrimaryGoalId = null;

  async function loadOverview(ctx) {
    const api = window.LedgerApi;
    const month = ctx.state.selectedMonth;

    const [budget, summary, settlementsSummary, loansData, expensesData, goalsData, pendingData, pendingSettleData, notifData] =
      await Promise.all([
        api.getBudget(month),
        api.getExpenseSummary(month),
        api.getSettlementsSummary(),
        api.getLoans(),
        api.getExpenses(month),
        api.getGoals(month),
        api.getPendingGroupApprovals(),
        api.getPendingSettlements(),
        api.getNotifications(month).catch(() => null),
      ]);

    latestBudget = budget;
    const expenses = Array.isArray(expensesData?.expenses) ? expensesData.expenses : [];
    const goals = Array.isArray(goalsData?.goals) ? goalsData.goals : [];
    const goalContributions = Array.isArray(goalsData?.recentContributions) ? goalsData.recentContributions : [];
    const loans = Array.isArray(loansData?.loans) ? loansData.loans : [];
    const pendingApprovals = Array.isArray(pendingData?.pendingApprovals) ? pendingData.pendingApprovals : [];
    const pendingTransfers = Array.isArray(pendingSettleData?.pendingTransfers) ? pendingSettleData.pendingTransfers : [];

    // 1. Update Hero Card
    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
    const limitCents = hasLimit ? Number(budget.limit_cents) : 0;
    const spentCents = Number(budget.spent_cents || 0);
    const savedCents = Number(goalsData?.savedThisMonthCents || 0);
    const allocatedCents = spentCents + savedCents;
    const safeLeftCents = hasLimit ? limitCents - allocatedCents : 0;
    const pct = hasLimit && limitCents > 0 ? Math.round((allocatedCents / limitCents) * 100) : hasLimit && allocatedCents > 0 ? 100 : 0;
    const daysLeft = getRemainingDays(month);
    const dailySafe = hasLimit ? Math.max(0, Math.round(safeLeftCents / daysLeft)) : 0;

    document.getElementById('hero-month-tag').textContent = `${formatShortMonth(month) || 'Monthly'} Budget`;
    const safeTag = document.getElementById('hero-safe-tag');
    safeTag.textContent = !hasLimit ? 'No limit set' : safeLeftCents >= 0 ? `${formatCents(dailySafe)}/day safe` : `Over by ${formatCents(Math.abs(safeLeftCents))}`;
    safeTag.className = !hasLimit ? 'safe-daily-tag tabular-nums' : safeLeftCents < 0 ? 'safe-daily-tag over tabular-nums' : pct >= 80 ? 'safe-daily-tag warn tabular-nums' : 'safe-daily-tag tabular-nums';

    document.getElementById('hero-figure').replaceChildren(formatOpticalCents(hasLimit ? safeLeftCents : spentCents));
    document.getElementById('hero-sub').textContent = hasLimit
      ? savedCents > 0
        ? `${formatCents(spentCents)} spent · ${formatCents(savedCents)} saved of ${formatCents(limitCents)} (${pct}%)`
        : `${formatCents(spentCents)} spent of ${formatCents(limitCents)} (${pct}% used)`
      : 'Set a monthly budget to unlock safe daily spend limits';

    const heroTrack = document.getElementById('hero-track');
    const heroFill = document.getElementById('hero-fill');
    heroTrack.classList.toggle('hidden', !hasLimit);
    heroFill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    heroFill.className = `hero-fill ${pct >= 100 ? 'over' : pct >= 80 ? 'warn' : ''}`.trim();
    document.getElementById('hero-budget-btn').textContent = hasLimit ? 'Edit Budget' : 'Set Budget';

    // 2. Update 2x2 Summary Bento
    const groupList = Array.isArray(settlementsSummary?.groups) ? settlementsSummary.groups : [];
    const groupNetCents = groupList.length
      ? groupList.reduce((sum, g) => sum + Number(g.netCents || 0), 0)
      : Number(settlementsSummary?.totalNetCents || 0);
    const gTag = document.getElementById('stat-groups-tag');
    gTag.textContent = `${groupList.length} ${groupList.length === 1 ? 'group' : 'groups'}`;
    gTag.className = `tag ${groupNetCents < 0 ? 't-red' : 't-mint'}`;
    document.getElementById('stat-groups-val').replaceChildren(formatOpticalCents(groupNetCents, { signed: groupNetCents !== 0 }));
    document.getElementById('stat-groups-sub').textContent =
      groupList.length === 0 ? 'No groups yet' : groupNetCents > 0 ? 'Owed to you' : groupNetCents < 0 ? 'You owe' : 'All settled';

    const loanSum = loansData?.summary || {};
    const netLoans = Number(loanSum.totalLentPendingCents || 0) - Number(loanSum.totalBorrowedPendingCents || 0);
    const overdueLoans = Number(loanSum.overdueCount || 0);
    const activeLoans = Number(loanSum.activeCount || 0);
    const lTag = document.getElementById('stat-loans-tag');
    lTag.textContent = overdueLoans > 0 ? `${overdueLoans} overdue` : `${activeLoans} active`;
    lTag.className = `tag ${overdueLoans > 0 ? 't-red' : 't-mint'}`;
    document.getElementById('stat-loans-val').replaceChildren(formatOpticalCents(netLoans, { signed: netLoans !== 0 }));
    document.getElementById('stat-loans-sub').textContent = activeLoans === 0 ? 'No pending loans' : 'Net lent & borrowed';

    const goalCount = goals.length;
    const totalGoalSavedCents = goals.reduce((sum, g) => sum + Number(g.saved_cents || 0), 0);
    const totalGoalTargetCents = goals.reduce((sum, g) => sum + Number(g.target_cents || 0), 0);
    const overallGoalPct = totalGoalTargetCents > 0 ? Math.min(100, Math.round((totalGoalSavedCents / totalGoalTargetCents) * 100)) : 0;
    const allGoalsAchieved = goalCount > 0 && goals.every((g) => Boolean(g.achieved));

    latestPrimaryGoalId = goals[0] ? goals[0].id : null;
    document.getElementById('stat-goal-label').textContent =
      goalCount === 0 ? 'Savings Goal' : goalCount === 1 ? goals[0].title : `All Goals (${goalCount})`;
    const goalTag = document.getElementById('stat-goal-tag');
    goalTag.textContent =
      goalCount === 0 ? 'New' : allGoalsAchieved ? 'Achieved!' : `${goalCount === 1 ? goals[0].percent : overallGoalPct}%`;
    goalTag.className = `tag ${allGoalsAchieved ? 't-mint' : 't-indigo'}`;
    document.getElementById('stat-goal-val').replaceChildren(formatOpticalCents(totalGoalSavedCents));
    document.getElementById('stat-goal-sub').textContent =
      goalCount === 0 ? 'Tap to set a goal' : `Target ${formatCents(totalGoalTargetCents)}`;

    const paceLabel = !hasLimit ? 'Not set' : pct >= 100 ? 'Over limit' : pct >= 80 ? 'Near limit' : 'On track';
    const pTag = document.getElementById('stat-pace-tag');
    pTag.textContent = hasLimit ? `${pct}%` : 'Unset';
    pTag.className = `tag ${!hasLimit || pct >= 80 ? (pct >= 100 ? 't-red' : 't-amber') : 't-mint'}`;
    document.getElementById('stat-pace-val').textContent = paceLabel;
    document.getElementById('stat-pace-sub').textContent = `${daysLeft} days left in ${formatShortMonth(month) || 'month'}`;

    // 3. Needs Your Action cards
    const pendingNodes = [];
    const buildPendingCard = (dotCls, waveColor, titleText, metaText, buttons) => {
      const card = cloneTemplate('pending-card-tpl');
      card.prepend(waveOverlay(waveColor));
      card.querySelector('.p-dot').className = `p-dot ${dotCls}`;
      card.querySelector('.p-title').textContent = titleText;
      card.querySelector('.p-meta').textContent = metaText;
      card.querySelector('.p-actions').replaceChildren(...buttons);
      pendingNodes.push(card);
    };

    pendingApprovals.forEach((item) => {
      const detailsBtn = el('button', {
        type: 'button',
        className: 'chip-btn',
        textContent: 'Details',
        onClick: () => window.LedgerViews.groups?.openBillById?.(item.groupId, item.expenseId, ctx),
      });
      const approveBtn = el('button', { type: 'button', className: 'chip-btn main', textContent: '✓ Approve' });
      const disputeBtn = el('button', { type: 'button', className: 'chip-btn danger', textContent: '✕ Dispute' });
      const confirmAction = (status) => {
        const isApprove = status === 'confirmed';
        confirmDialog({
          title: isApprove ? 'Approve Your Share?' : 'Dispute Shared Bill?',
          message: isApprove
            ? `Approve your ${formatCents(item.share_cents)} share of "${item.description}" paid by ${item.paid_by_name} in ${item.groupName}?`
            : `Dispute "${item.description}" (${formatCents(item.total_cents)}) in ${item.groupName}? This rejects the bill from group balances.`,
          confirmLabel: isApprove ? 'Approve Share' : 'Dispute Bill',
          confirmBusyLabel: isApprove ? 'Approving...' : 'Disputing...',
          confirmClass: isApprove ? 'btn btn-primary' : 'btn btn-danger-ghost',
          onConfirm: async () => {
            const res = await api.confirmSharedExpense(item.groupId, item.expenseId, status);
            const msg =
              status === 'rejected'
                ? 'Bill disputed.'
                : res?.expense?.status === 'confirmed'
                  ? 'Bill fully approved & added to group balance!'
                  : 'Your share approved! Waiting for other members.';
            announce(msg, status === 'confirmed' ? 'success' : 'info');
            await ctx.refreshAll();
          },
        });
      };
      approveBtn.addEventListener('click', () => confirmAction('confirmed'));
      disputeBtn.addEventListener('click', () => confirmAction('rejected'));
      buildPendingCard(
        'teal',
        'rgba(13, 148, 136, 0.055)',
        `${item.description} (${formatCents(item.total_cents)})`,
        `${item.groupName} · ${item.paid_by_name} paid · Your share ${formatCents(item.share_cents)}`,
        [detailsBtn, approveBtn, disputeBtn]
      );
    });

    pendingTransfers.forEach((tr) => {
      const detailsBtn = el('button', {
        type: 'button',
        className: 'chip-btn',
        textContent: 'Details',
        onClick: () => {
          ctx.state.selectedGroupId = tr.groupId;
          ctx.state.groupsViewMode = 'detail';
          ctx.navigate('groups');
        },
      });
      const actionBtns = [detailsBtn];
      if (!tr.iAmPayer) {
        const markBtn = el('button', { type: 'button', className: 'chip-btn main', textContent: '✓ Mark Received' });
        markBtn.addEventListener('click', () => {
          confirmDialog({
            title: 'Confirm Payment Received?',
            message: `Confirm ${tr.fromName} paid you ${formatCents(tr.amountCents)} in ${tr.groupName}?`,
            confirmLabel: 'Mark Received',
            confirmBusyLabel: 'Recording...',
            confirmClass: 'btn btn-primary',
            onConfirm: async () => {
              await api.createSettlement({
                group_id: tr.groupId,
                payer_id: tr.fromUserId,
                receiver_id: tr.toUserId,
                amount_cents: tr.amountCents,
                note: 'Confirmed received from Home',
              });
              announce('Group payment settled.', 'success');
              await ctx.refreshAll();
            },
          });
        });
        actionBtns.push(markBtn);
      }
      buildPendingCard(
        tr.iAmPayer ? 'red' : 'teal',
        tr.iAmPayer ? 'rgba(220, 38, 38, 0.05)' : 'rgba(13, 148, 136, 0.055)',
        tr.iAmPayer ? `You owe ${tr.toName} ${formatCents(tr.amountCents)}` : `${tr.fromName} owes you ${formatCents(tr.amountCents)}`,
        tr.iAmPayer ? `${tr.groupName} · Pay ${tr.toName} (${tr.toName} confirms receipt)` : `${tr.groupName} · Approved bill balance`,
        actionBtns
      );
    });

    const activeLoansList = loans.filter((l) => ['pending', 'overdue'].includes(l.effective_status || l.status));
    activeLoansList.slice(0, 4).forEach((loan) => {
      const isOverdue = (loan.effective_status || loan.status) === 'overdue';
      const isLent = loan.direction === 'lent';
      const detailsBtn = el('button', {
        type: 'button',
        className: 'chip-btn',
        textContent: 'Details',
        onClick: () => window.LedgerViews.loans?.openLoanDetailModal?.(loan, ctx),
      });
      const repayBtn = el('button', { type: 'button', className: 'chip-btn main', textContent: isLent ? '✓ Mark Paid' : '✓ Mark Repaid' });
      repayBtn.addEventListener('click', () => {
        if (window.LedgerViews.loans?.openPaymentModal) {
          window.LedgerViews.loans.openPaymentModal(loan, ctx);
        }
      });
      buildPendingCard(
        isOverdue ? 'red' : 'amber',
        isOverdue ? 'rgba(220, 38, 38, 0.05)' : 'rgba(217, 119, 6, 0.055)',
        isLent ? `${loan.counterparty_name} owes you ${formatCents(loan.remaining_cents ?? loan.amount_cents)}` : `Borrowed from ${loan.counterparty_name} · ${formatCents(loan.remaining_cents ?? loan.amount_cents)}`,
        `${isOverdue ? 'Overdue since' : 'Due'} ${formatDateLabel(loan.due_date)}${loan.note ? ` · ${loan.note}` : ''}`,
        [detailsBtn, repayBtn]
      );
    });

    updatePendingBadge(notifData ? Number(notifData.count || 0) : pendingNodes.length);
    const pendingSection = document.getElementById('needs-action-section');
    pendingSection.classList.toggle('hidden', pendingNodes.length === 0);
    document.getElementById('pending-count').textContent = `${pendingNodes.length} waiting`;
    document.getElementById('pending-list').replaceChildren(...pendingNodes);

    // 4. Lower Left: Upcoming & Goals
    const upcomingNodes = [];
    activeLoansList.slice(0, 2).forEach((loan) => {
      const isOverdue = (loan.effective_status || loan.status) === 'overdue';
      const isLent = loan.direction === 'lent';
      const card = cloneTemplate('item-card-tpl');
      card.classList.add('clickable-card');
      card.addEventListener('click', () => ctx.navigate('loans'));
      card.prepend(waveOverlay(isOverdue ? 'rgba(190, 18, 60, 0.05)' : 'rgba(180, 83, 9, 0.05)'));
      const sq = card.querySelector('.squircle');
      sq.className = `squircle ${isOverdue ? 'sq-rose' : 'sq-amber'}`;
      sq.appendChild(window.LedgerUtils.makeIcon('schedule'));
      card.querySelector('.item-title').textContent = isLent ? `${loan.counterparty_name} Loan` : `Loan from ${loan.counterparty_name}`;
      card.querySelector('.item-sub').textContent = `${loan.note || (isLent ? 'Lent' : 'Borrowed')} · Due ${formatDateLabel(loan.due_date)}`;
      card.querySelector('.item-tags').replaceChildren(
        el('span', { className: `tag ${isOverdue ? 't-red' : 't-amber'}`, textContent: isOverdue ? 'Overdue' : 'Pending' }),
        el('span', { className: 'tag t-indigo tabular-nums', textContent: formatCents(loan.remaining_cents ?? loan.amount_cents) })
      );
      upcomingNodes.push(card);
    });

    goals.forEach((g) => {
      const pctNum = Math.min(100, Math.max(0, Number(g.percent || 0)));
      const saveBtn = el('button', {
        type: 'button',
        className: 'goal-cta-pill',
        textContent: '+ Save',
        onClick: (e) => {
          e.stopPropagation();
          window.LedgerQuickAdd?.open('goal', ctx, g.id);
        },
      });
      const goalCard = el(
        'div',
        {
          role: 'button',
          tabIndex: 0,
          className: 'goal-cta-card clickable-card',
          onClick: () => openGoalManageModal(g, goalContributions, month, ctx),
          onKeyDown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openGoalManageModal(g, goalContributions, month, ctx);
            }
          },
        },
        waveOverlay('rgba(225, 29, 72, 0.06)'),
        el('span', { className: 'squircle sq-rose' }, window.LedgerUtils.makeIcon('savings')),
        el(
          'div',
          { className: 'item-body' },
          el(
            'div',
            { className: 'goal-cta-head' },
            el('span', { className: 'goal-cta-title', textContent: g.title }),
            el('span', { className: `tag ${g.achieved ? 't-mint' : 't-rose'} tabular-nums`, textContent: g.achieved ? 'Achieved!' : `${pctNum}%` })
          ),
          el('div', { className: 'goal-cta-sub tabular-nums', textContent: `${formatCents(g.saved_cents)} / ${formatCents(g.target_cents)}` }),
          el(
            'div',
            { className: 'goal-card-track' },
            el('div', { className: 'goal-card-fill', style: { width: `${pctNum}%` } })
          )
        ),
        saveBtn
      );
      upcomingNodes.push(goalCard);
    });

    const upcomingTray = document.getElementById('upcoming-tray');
    const isEmptyUpcoming = upcomingNodes.length === 0;
    if (upcomingTray) upcomingTray.classList.toggle('section-tray', !isEmptyUpcoming);

    if (isEmptyUpcoming) {
      const ctaCard = el(
        'button',
        {
          type: 'button',
          className: 'goal-empty-cta clickable-card',
          onClick: () => window.LedgerQuickAdd?.open('goal', ctx),
        },
        waveOverlay('rgba(255, 255, 255, 0.14)'),
        el('span', { className: 'frosted-badge' }, window.LedgerUtils.makeIcon('savings')),
        el(
          'div',
          { className: 'item-body' },
          el('div', { className: 'goal-empty-title', textContent: 'Start a Savings Goal' }),
          el('div', { className: 'goal-empty-sub', textContent: 'Set a target & save monthly' })
        ),
        el('span', { className: 'goal-empty-pill', textContent: '+ Set Goal' })
      );
      upcomingNodes.push(ctaCard);
    }
    document.getElementById('upcoming-list').replaceChildren(...upcomingNodes);

    // 5. Lower Right: Spending Mix + Recent Activity
    document.getElementById('recent-spent-pill').textContent = `Spent ${formatCents(spentCents)}`;
    const recentNodes = [];
    const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
    const totalSummaryCents = Number(summary?.total_cents || 0);
    if (byCategory.length > 0 && totalSummaryCents > 0) {
      const mixBar = el('div', { className: 'mix-bar' });
      const mixLeg = el('div', { className: 'mix-legend' });
      byCategory.slice(0, 4).forEach((cat) => {
        const meta = window.LedgerUtils.getCategoryMeta(cat.category);
        const segPct = Math.max(2, Math.round((cat.total_cents / totalSummaryCents) * 100));
        mixBar.appendChild(el('div', { style: { width: `${segPct}%`, background: meta.color } }));
        mixLeg.appendChild(el('span', { className: 'leg-item' }, el('span', { className: 'leg-dot', style: { background: meta.color } }), `${cat.category} ${segPct}%`));
      });
      recentNodes.push(el('div', { className: 'mix-card' }, waveOverlay('rgba(11, 79, 70, 0.045)'), el('div', { className: 'item-title', textContent: 'Spending Mix' }), mixBar, mixLeg));
    }

    const feed = [
      ...expenses.map((e) => ({
        kind: 'expense',
        date: e.expense_date,
        id: e.id,
        category: e.category,
        title: e.note?.trim() || e.category,
        sub: `${e.category} · ${formatDateLabel(e.expense_date)}`,
        tag: e.category,
        cents: e.amount_cents,
        meta: window.LedgerUtils.getCategoryMeta(e.category),
      })),
      ...goalContributions.map((gc) => ({
        kind: 'goal',
        date: gc.contributed_date,
        id: gc.id + 1000000,
        title: gc.goal_title || 'Savings Goal',
        sub: `${gc.note?.trim() || 'Set aside from budget'} · ${formatDateLabel(gc.contributed_date)}`,
        tag: 'Goal Saved',
        cents: gc.amount_cents,
        meta: { sq: 'sq-mint', tag: 't-mint', wave: 'rgba(11, 79, 70, 0.055)' },
      })),
    ]
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id)
      .slice(0, 6);

    if (feed.length === 0) {
      const card = cloneTemplate('item-card-tpl');
      card.prepend(waveOverlay('rgba(11, 79, 70, 0.045)'));
      card.querySelector('.item-title').textContent = 'No spending logged yet';
      card.querySelector('.item-sub').textContent = 'Tap "+ Add Expense" above to record your first entry.';
      recentNodes.push(card);
    } else {
      feed.forEach((item) => {
        const isGoal = item.kind === 'goal';
        const card = cloneTemplate('item-card-tpl');
        card.prepend(waveOverlay(item.meta.wave));
        const sq = card.querySelector('.squircle');
        sq.className = `squircle ${item.meta.sq}`;
        sq.appendChild(isGoal ? window.LedgerUtils.makeIcon('savings') : makeCategoryIcon(item.category, 19));
        card.querySelector('.item-title').textContent = item.title;
        card.querySelector('.item-sub').textContent = item.sub;
        card.querySelector('.item-tags').replaceChildren(el('span', { className: `tag ${item.meta.tag}`, textContent: item.tag }));
        const amtEl = card.querySelector('.item-amt');
        if (isGoal) amtEl.classList.add('text-positive');
        amtEl.replaceChildren(formatOpticalCents(isGoal ? item.cents : -item.cents, { signed: isGoal }));
        recentNodes.push(card);
      });
    }
    document.getElementById('recent-list').replaceChildren(...recentNodes);
  }

  function mount(panel, ctx) {
    panel.querySelectorAll('.allowance-card').forEach((card) => {
      if (!card.querySelector('.tile-wave')) card.prepend(waveOverlay('rgba(255, 255, 255, 0.11)'));
    });
    panel.querySelectorAll('.summary-bento .bento-stat').forEach((card) => {
      if (!card.querySelector('.tile-wave')) card.prepend(waveOverlay('rgba(255, 255, 255, 0.14)'));
    });

    panel.querySelector('#hero-add-btn').addEventListener('click', () => window.LedgerQuickAdd?.open('expense', ctx));
    panel.querySelector('#hero-budget-btn').addEventListener('click', () => openBudgetModal(latestBudget, ctx.state.selectedMonth, ctx));
    panel.querySelector('#stat-goal-card').addEventListener('click', () => window.LedgerQuickAdd?.open('goal', ctx, latestPrimaryGoalId));
    panel.querySelector('#home-new-goal-btn').addEventListener('click', () => openGoalFormModal(ctx));

    panel.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.navigate(btn.dataset.nav));
    });
  }

  window.LedgerViews.overview = { mount, refresh: loadOverview };
})();
