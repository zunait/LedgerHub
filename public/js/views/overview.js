(function () {
  window.LedgerViews = window.LedgerViews || {};

  let activeRenderToken = 0;

  function svgPath(d, size = 19) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
    return svg;
  }

  function allowanceLineArt() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 200 200');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('allowance-art');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.4');
    for (const d of [
      'M20 145 L62 110 L98 128 L145 70 L185 45',
      'M20 170 H185 M20 130 H185 M20 90 H185 M60 30 V180 M110 30 V180 M160 30 V180',
    ]) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', '145');
    c.setAttribute('cy', '70');
    c.setAttribute('r', '26');
    svg.appendChild(c);
    return svg;
  }

  function formatMonthLabel(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return monthStr || '';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  function formatShortMonth(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return '';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  function formatDateLabel(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return dateStr || '';
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, day)));
  }

  function getRemainingDaysInMonth(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return 30;
    const [year, month] = monthStr.split('-').map(Number);
    const now = new Date();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const curMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    if (monthStr === curMonth) {
      return Math.max(1, daysInMonth - now.getUTCDate() + 1);
    }
    return daysInMonth;
  }

  function openBudgetModal(budget, month, ctx) {
    const { el, getCurrencySymbol, parseDollarsToCents, openDialog, closeDialog, announce } =
      window.LedgerUtils;
    const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;

    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const limitInput = el('input', {
      id: 'home-budget-limit',
      type: 'text',
      inputmode: 'decimal',
      className: 'tabular-nums',
      value: hasLimit ? (Number(budget.limit_cents) / 100).toFixed(2) : '',
      placeholder: '12000.00',
      required: true,
    });

    const saveBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-block',
      textContent: 'Save Monthly Budget',
    });

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      el(
        'div',
        { className: 'field' },
        el('label', {
          htmlFor: 'home-budget-limit',
          textContent: `${formatMonthLabel(month)} Limit (${getCurrencySymbol()})`,
        }),
        limitInput,
        el('span', { className: 'field-hint', textContent: 'Includes 80% warning and 100% over-limit alerts.' })
      ),
      saveBtn
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorBox.classList.add('hidden');
      const cents = parseDollarsToCents(limitInput.value, { allowZero: true });
      if (!Number.isInteger(cents) || cents < 0) {
        errorBox.textContent = 'Enter a valid non-negative budget amount.';
        errorBox.classList.remove('hidden');
        limitInput.focus();
        return;
      }

      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.setBudget({ month, limit_cents: cents });
        closeDialog();
        announce('Monthly budget updated.', 'success');
        if (ctx && typeof ctx.refreshAll === 'function') {
          await ctx.refreshAll();
        }
      } catch (err) {
        errorBox.textContent = err.message || 'Could not update budget.';
        errorBox.classList.remove('hidden');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Monthly Budget';
      }
    });

    openDialog(hasLimit ? 'Edit Monthly Budget' : 'Set Monthly Budget', form);
    limitInput.focus();
  }

  async function render(containerEl, ctx) {
    const token = ++activeRenderToken;
    const {
      el,
      formatCents,
      formatOpticalCents,
      waveOverlay,
      updatePendingBadge,
      getCurrentMonth,
      announce,
    } = window.LedgerUtils;
    const api = window.LedgerApi;
    const month = (ctx && ctx.state && ctx.state.selectedMonth) || getCurrentMonth();

    if (containerEl.childElementCount === 0) {
      containerEl.replaceChildren(
        el('div', { className: 'card muted', textContent: 'Loading overview...' })
      );
    }

    try {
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

      if (token !== activeRenderToken || !containerEl.isConnected) {
        return;
      }

      const expenses = Array.isArray(expensesData?.expenses) ? expensesData.expenses : [];
      const goals = Array.isArray(goalsData?.goals) ? goalsData.goals : [];
      const goalContributions = Array.isArray(goalsData?.recentContributions)
        ? goalsData.recentContributions
        : [];
      const loans = Array.isArray(loansData?.loans) ? loansData.loans : [];
      const pendingApprovals = Array.isArray(pendingData?.pendingApprovals)
        ? pendingData.pendingApprovals
        : [];
      const pendingTransfers = Array.isArray(pendingSettleData?.pendingTransfers)
        ? pendingSettleData.pendingTransfers
        : [];

      const hasLimit = budget.limit_cents !== null && budget.limit_cents !== undefined;
      const budgetLimitCents = hasLimit ? Number(budget.limit_cents) : 0;
      const spentCents = Number(budget.spent_cents || 0);
      const savedThisMonthCents = Number(goalsData?.savedThisMonthCents || 0);
      const allocatedCents = spentCents + savedThisMonthCents;
      const safeLeftCents = hasLimit ? budgetLimitCents - allocatedCents : 0;
      const allocatedPct =
        hasLimit && budgetLimitCents > 0
          ? Math.round((allocatedCents / budgetLimitCents) * 100)
          : hasLimit && allocatedCents > 0
            ? 100
            : 0;
      const daysLeft = getRemainingDaysInMonth(month);
      const safeDailyCents = hasLimit ? Math.max(0, Math.round(safeLeftCents / daysLeft)) : 0;

      // 1. Left Dark Pine Hero Card
      const heroFill = el('div', {
        className: `hero-fill ${allocatedPct >= 100 ? 'over' : allocatedPct >= 80 ? 'warn' : ''}`.trim(),
      });
      heroFill.style.width = `${Math.min(100, Math.max(0, allocatedPct))}%`;

      const addExpBtn = el('button', {
        type: 'button',
        className: 'btn-hero-white',
        textContent: '+ Add Expense',
        onClick: () => window.LedgerQuickAdd?.open('expense', ctx),
      });

      const budgetBtn = el('button', {
        type: 'button',
        className: 'btn-hero-ghost',
        textContent: hasLimit ? 'Edit Budget' : 'Set Budget',
        onClick: () => openBudgetModal(budget, month, ctx),
      });

      const safeTagText = !hasLimit
        ? 'No limit set'
        : safeLeftCents >= 0
          ? `${formatCents(safeDailyCents)}/day safe`
          : `Over by ${formatCents(Math.abs(safeLeftCents))}`;

      const heroSubText = hasLimit
        ? savedThisMonthCents > 0
          ? `${formatCents(spentCents)} spent · ${formatCents(savedThisMonthCents)} saved of ${formatCents(budgetLimitCents)} (${allocatedPct}%)`
          : `${formatCents(spentCents)} spent of ${formatCents(budgetLimitCents)} (${allocatedPct}% used)`
        : 'Set a monthly budget to unlock safe daily spend limits';

      const heroFigureNode = hasLimit
        ? formatOpticalCents(safeLeftCents)
        : formatOpticalCents(spentCents);

      const safeTagCls = !hasLimit
        ? 'safe-daily-tag tabular-nums'
        : safeLeftCents < 0
          ? 'safe-daily-tag over tabular-nums'
          : allocatedPct >= 80
            ? 'safe-daily-tag warn tabular-nums'
            : 'safe-daily-tag tabular-nums';

      const leftHero = el(
        'section',
        { className: 'allowance-card' },
        allowanceLineArt(),
        el(
          'div',
          { className: 'allowance-top' },
          el('span', { className: 'glass-tag', textContent: `${formatShortMonth(month) || 'Monthly'} Budget` }),
          el('span', { className: safeTagCls, textContent: safeTagText })
        ),
        el(
          'div',
          { className: 'hero-balance-block' },
          el('div', { className: 'hero-figure' }, heroFigureNode),
          el('div', { className: 'hero-sub tabular-nums', textContent: heroSubText })
        ),
        el(
          'div',
          { className: 'hero-bottom' },
          hasLimit ? el('div', { className: 'hero-track' }, heroFill) : null,
          el('div', { className: 'hero-btns' }, addExpBtn, budgetBtn)
        )
      );

      // 2. Right 2x2 Summary Bento Cards
      const groupNetCents = Number(settlementsSummary?.totalNetCents || 0);
      const groupList = Array.isArray(settlementsSummary?.groups) ? settlementsSummary.groups : [];
      const groupCard = el(
        'article',
        {
          className: 'bento-stat clickable-card',
          onClick: () => ctx.navigate('groups'),
        },
        window.LedgerUtils.waveOverlay('rgba(11, 79, 70, 0.06)'),
        el(
          'div',
          { className: 'bento-stat-head' },
          el('span', { className: 'bento-stat-label', textContent: 'Groups Net' }),
          el('span', {
            className: `tag ${groupNetCents < 0 ? 't-red' : 't-mint'}`,
            textContent: `${groupList.length} ${groupList.length === 1 ? 'group' : 'groups'}`,
          })
        ),
        el(
          'div',
          {},
          el('div', { className: 'bento-stat-val' }, formatOpticalCents(groupNetCents, { signed: groupNetCents !== 0 })),
          el('div', {
            className: 'bento-stat-sub',
            textContent:
              groupList.length === 0
                ? 'No groups yet'
                : groupNetCents > 0
                  ? 'Owed to you'
                  : groupNetCents < 0
                    ? 'You owe'
                    : 'All settled',
          })
        )
      );

      const loanSummary = loansData?.summary || {};
      const lentPending = Number(loanSummary.totalLentPendingCents || 0);
      const borrowedPending = Number(loanSummary.totalBorrowedPendingCents || 0);
      const netLoansCents = lentPending - borrowedPending;
      const overdueLoans = Number(loanSummary.overdueCount || 0);
      const activeLoans = Number(loanSummary.activeCount || 0);

      const loansCard = el(
        'article',
        {
          className: 'bento-stat clickable-card',
          onClick: () => ctx.navigate('loans'),
        },
        waveOverlay('rgba(190, 18, 60, 0.05)'),
        el(
          'div',
          { className: 'bento-stat-head' },
          el('span', { className: 'bento-stat-label', textContent: 'Friend IOUs' }),
          el('span', {
            className: `tag ${overdueLoans > 0 ? 't-red' : 't-mint'}`,
            textContent: overdueLoans > 0 ? `${overdueLoans} overdue` : `${activeLoans} active`,
          })
        ),
        el(
          'div',
          {},
          el('div', { className: 'bento-stat-val' }, formatOpticalCents(netLoansCents, { signed: netLoansCents !== 0 })),
          el('div', {
            className: 'bento-stat-sub',
            textContent: activeLoans === 0 ? 'No pending loans' : 'Net lent & borrowed',
          })
        )
      );

      const primaryGoal = goals[0] || null;
      const goalsCard = el(
        'article',
        {
          className: 'bento-stat clickable-card',
          onClick: () =>
            primaryGoal
              ? window.LedgerQuickAdd?.open('goal', ctx, primaryGoal.id)
              : window.LedgerQuickAdd?.open('goal', ctx),
        },
        waveOverlay('rgba(49, 46, 129, 0.05)'),
        el(
          'div',
          { className: 'bento-stat-head' },
          el('span', {
            className: 'bento-stat-label',
            textContent: primaryGoal ? primaryGoal.title : 'Savings Goal',
          }),
          el('span', {
            className: `tag ${primaryGoal?.achieved ? 't-mint' : 't-indigo'}`,
            textContent: primaryGoal ? (primaryGoal.achieved ? 'Achieved!' : `${primaryGoal.percent}%`) : 'New',
          })
        ),
        el(
          'div',
          {},
          el('div', { className: 'bento-stat-val' }, formatOpticalCents(primaryGoal ? primaryGoal.saved_cents : 0)),
          el('div', {
            className: 'bento-stat-sub tabular-nums',
            textContent: primaryGoal ? `Target ${formatCents(primaryGoal.target_cents)}` : 'Tap to set a goal',
          })
        )
      );

      const paceLabel = !hasLimit
        ? 'Not set'
        : allocatedPct >= 100
          ? 'Over limit'
          : allocatedPct >= 80
            ? 'Near limit'
            : 'On track';
      const paceTagCls = !hasLimit
        ? 't-amber'
        : allocatedPct >= 100
          ? 't-red'
          : allocatedPct >= 80
            ? 't-amber'
            : 't-mint';

      const paceCard = el(
        'article',
        {
          className: 'bento-stat clickable-card',
          onClick: () => ctx.navigate('personal'),
        },
        waveOverlay('rgba(180, 83, 9, 0.05)'),
        el(
          'div',
          { className: 'bento-stat-head' },
          el('span', { className: 'bento-stat-label', textContent: 'Monthly Pace' }),
          el('span', {
            className: `tag ${paceTagCls}`,
            textContent: hasLimit ? `${allocatedPct}%` : 'Unset',
          })
        ),
        el(
          'div',
          {},
          el('div', { className: 'bento-stat-val', textContent: paceLabel }),
          el('div', {
            className: 'bento-stat-sub',
            textContent: `${daysLeft} days left in ${formatShortMonth(month) || 'month'}`,
          })
        )
      );

      const topBentoRow = el(
        'div',
        { className: 'hero-bento-grid' },
        leftHero,
        el('div', { className: 'summary-bento' }, groupCard, loansCard, goalsCard, paceCard)
      );

      // 3. High-Contrast Jewel-Tone Quick Action Bento
      const qaDefs = [
        { label: 'Add Expense', hint: 'Log daily purchase', cls: 'j-pine', d: 'M12 5v14M5 12h14', mode: 'expense' },
        { label: 'Split Bill', hint: 'Share with group', cls: 'j-indigo', d: 'M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5', mode: 'split' },
        { label: 'Track IOU', hint: 'Lent or borrowed', cls: 'j-amber', d: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', mode: 'iou' },
        { label: 'Save to Goal', hint: 'Set aside funds', cls: 'j-berry', d: 'M3 3v18h18M7 14l4-4 4 3 5-6', mode: 'goal' },
      ];
      const qaBento = el(
        'div',
        { className: 'qa-bento' },
        ...qaDefs.map((q) =>
          el(
            'button',
            {
              type: 'button',
              className: `qa-card ${q.cls}`,
              onClick: () => window.LedgerQuickAdd?.open(q.mode, ctx),
            },
            waveOverlay('rgba(255, 255, 255, 0.14)'),
            el('span', { className: 'frosted-badge' }, svgPath(q.d)),
            el('div', {}, el('div', { className: 'qa-title', textContent: q.label }), el('div', { className: 'qa-hint', textContent: q.hint }))
          )
        )
      );

      // 4. Build Real "Needs Your Action" items (pending group approvals + active overdue/pending loans)
      const pendingCards = [];
      pendingApprovals.forEach((item) => {
        const approveBtn = el('button', { type: 'button', className: 'chip-btn main', textContent: '✓ Approve' });
        const disputeBtn = el('button', { type: 'button', className: 'chip-btn danger', textContent: '✕ Dispute' });

        const act = async (status) => {
          approveBtn.disabled = true;
          disputeBtn.disabled = true;
          try {
            await api.confirmSharedExpense(item.groupId, item.expenseId, status);
            announce(status === 'confirmed' ? 'Bill approved.' : 'Bill disputed.', 'success');
            await ctx.refreshAll();
          } catch (err) {
            announce(err.message || 'Action failed.', 'error');
            approveBtn.disabled = false;
            disputeBtn.disabled = false;
          }
        };

        approveBtn.addEventListener('click', () => act('confirmed'));
        disputeBtn.addEventListener('click', () => act('rejected'));

        pendingCards.push(
          el(
            'article',
            { className: 'pending-card' },
            waveOverlay('rgba(13, 148, 136, 0.055)'),
            el(
              'div',
              { className: 'p-head' },
              el('span', { className: 'p-dot teal' }),
              el(
                'div',
                {},
                el('div', { className: 'p-title', textContent: `${item.description} (${formatCents(item.total_cents)})` }),
                el('div', {
                  className: 'p-meta',
                  textContent: `${item.groupName} · ${item.paid_by_name} paid · Your share ${formatCents(item.share_cents)}`,
                })
              )
            ),
            el('div', { className: 'p-actions' }, approveBtn, disputeBtn)
          )
        );
      });

      pendingTransfers.forEach((tr) => {
        const markBtn = el('button', {
          type: 'button',
          className: 'chip-btn main',
          textContent: '✓ Mark Paid',
        });
        markBtn.addEventListener('click', async () => {
          markBtn.disabled = true;
          try {
            await api.createSettlement({
              group_id: tr.groupId,
              payer_id: tr.fromUserId,
              receiver_id: tr.toUserId,
              amount_cents: tr.amountCents,
              note: 'Settled from Home',
            });
            announce('Group payment settled.', 'success');
            await ctx.refreshAll();
          } catch (err) {
            announce(err.message || 'Could not settle payment.', 'error');
            markBtn.disabled = false;
          }
        });

        pendingCards.push(
          el(
            'article',
            { className: 'pending-card' },
            waveOverlay(tr.iAmPayer ? 'rgba(220, 38, 38, 0.05)' : 'rgba(13, 148, 136, 0.055)'),
            el(
              'div',
              { className: 'p-head' },
              el('span', { className: `p-dot ${tr.iAmPayer ? 'red' : 'teal'}` }),
              el(
                'div',
                {},
                el('div', {
                  className: 'p-title',
                  textContent: tr.iAmPayer
                    ? `You owe ${tr.toName} ${formatCents(tr.amountCents)}`
                    : `${tr.fromName} owes you ${formatCents(tr.amountCents)}`,
                }),
                el('div', {
                  className: 'p-meta',
                  textContent: `${tr.groupName} · Approved bill balance`,
                })
              )
            ),
            el('div', { className: 'p-actions' }, markBtn)
          )
        );
      });

      const activePendingLoans = loans.filter((l) => {
        const st = l.effective_status || l.status;
        return st === 'pending' || st === 'overdue';
      });
      activePendingLoans.slice(0, 4).forEach((loan) => {
        const st = loan.effective_status || loan.status;
        const isOverdue = st === 'overdue';
        const isLent = loan.direction === 'lent';
        const repayBtn = el('button', {
          type: 'button',
          className: 'chip-btn main',
          textContent: isLent ? '✓ Mark Paid' : '✓ Mark Repaid',
        });

        repayBtn.addEventListener('click', async () => {
          repayBtn.disabled = true;
          try {
            await api.repayLoan(loan.id);
            announce('Loan marked as repaid.', 'success');
            await ctx.refreshAll();
          } catch (err) {
            announce(err.message || 'Could not update loan.', 'error');
            repayBtn.disabled = false;
          }
        });

        pendingCards.push(
          el(
            'article',
            { className: 'pending-card' },
            waveOverlay(isOverdue ? 'rgba(220, 38, 38, 0.05)' : 'rgba(217, 119, 6, 0.055)'),
            el(
              'div',
              { className: 'p-head' },
              el('span', { className: `p-dot ${isOverdue ? 'red' : 'amber'}` }),
              el(
                'div',
                {},
                el('div', {
                  className: 'p-title',
                  textContent: isLent
                    ? `${loan.counterparty_name} owes you ${formatCents(loan.remaining_cents ?? loan.amount_cents)}`
                    : `Borrowed from ${loan.counterparty_name} · ${formatCents(loan.remaining_cents ?? loan.amount_cents)}`,
                }),
                el('div', {
                  className: 'p-meta',
                  textContent: `${isOverdue ? 'Overdue since' : 'Due'} ${formatDateLabel(loan.due_date)}${loan.note ? ` · ${loan.note}` : ''}`,
                })
              )
            ),
            el('div', { className: 'p-actions' }, repayBtn)
          )
        );
      });

      updatePendingBadge(notifData ? Number(notifData.count || 0) : pendingCards.length);

      const srHeading = el('h2', { className: 'sr-only', textContent: 'Home Overview' });
      srHeading.setAttribute('tabindex', '-1');
      const nodes = [srHeading, topBentoRow, qaBento];

      if (!hasLimit && expenses.length === 0 && goals.length === 0 && pendingCards.length === 0) {
        nodes.push(
          el(
            'section',
            { className: 'empty-guide' },
            el(
              'div',
              { className: 'sec-head' },
              el(
                'div',
                {},
                el('h2', { className: 'sec-title', textContent: 'Start in 3 simple steps' }),
                el('p', { className: 'sec-sub', textContent: 'Set your monthly limit, log spending, or create a group.' })
              ),
              el('button', {
                type: 'button',
                className: 'chip-btn main',
                textContent: 'Set Monthly Budget',
                onClick: () => openBudgetModal(budget, month, ctx),
              })
            ),
            el(
              'div',
              { className: 'guide-grid' },
              el('div', { className: 'guide-step' }, el('span', { className: 'guide-num', textContent: 'STEP 1' }), el('strong', { textContent: 'Set monthly budget' }), el('span', { className: 'item-sub', textContent: 'Get safe daily spend limits.' })),
              el('div', { className: 'guide-step' }, el('span', { className: 'guide-num', textContent: 'STEP 2' }), el('strong', { textContent: 'Log expenses & goals' }), el('span', { className: 'item-sub', textContent: 'Track purchases and savings.' })),
              el('div', { className: 'guide-step' }, el('span', { className: 'guide-num', textContent: 'STEP 3' }), el('strong', { textContent: 'Split & track IOUs' }), el('span', { className: 'item-sub', textContent: 'Keep roommate balances fair.' }))
            )
          )
        );
      }

      if (pendingCards.length > 0) {
        nodes.push(
          el(
            'section',
            { id: 'needs-action-section' },
            el(
              'div',
              { className: 'sec-head' },
              el(
                'div',
                {},
                el('h2', { className: 'sec-title', textContent: 'Needs Your Action' }),
                el('p', { className: 'sec-sub', textContent: 'Approve shared bills and settle loans' })
              ),
              el('span', { className: 'pill-count tabular-nums', textContent: `${pendingCards.length} waiting` })
            ),
            el('div', { className: 'h-scroll' }, ...pendingCards)
          )
        );
      }

      // 5. Lower Split: Left (Upcoming & Goals) | Right (Spending Mix + Recent Activity)
      const leftStackItems = [];
      activePendingLoans.slice(0, 2).forEach((loan) => {
        const isOverdue = (loan.effective_status || loan.status) === 'overdue';
        const isLent = loan.direction === 'lent';
        leftStackItems.push(
          el(
            'article',
            { className: 'item-card clickable-card', onClick: () => ctx.navigate('loans') },
            waveOverlay(isOverdue ? 'rgba(190, 18, 60, 0.05)' : 'rgba(180, 83, 9, 0.05)'),
            el('span', { className: `squircle ${isOverdue ? 'sq-rose' : 'sq-amber'}` }, svgPath('M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-14v4l3 3')),
            el(
              'div',
              { className: 'item-body' },
              el('div', {
                className: 'item-title',
                textContent: isLent ? `${loan.counterparty_name} Loan` : `Loan from ${loan.counterparty_name}`,
              }),
              el('div', {
                className: 'item-sub',
                textContent: `${loan.note || (isLent ? 'Lent' : 'Borrowed')} · Due ${formatDateLabel(loan.due_date)}`,
              }),
              el(
                'div',
                { className: 'item-tags' },
                el('span', {
                  className: `tag ${isOverdue ? 't-red' : 't-amber'}`,
                  textContent: isOverdue ? 'Overdue' : 'Pending',
                }),
                el('span', {
                  className: 'tag t-indigo tabular-nums',
                  textContent: formatCents(loan.remaining_cents ?? loan.amount_cents),
                })
              )
            )
          )
        );
      });

      goals.slice(0, 2).forEach((goal) => {
        leftStackItems.push(
          el(
            'article',
            {
              className: 'item-card clickable-card',
              onClick: () => window.LedgerQuickAdd?.open('goal', ctx, goal.id),
            },
            waveOverlay('rgba(11, 79, 70, 0.055)'),
            el('span', { className: 'squircle sq-mint' }, svgPath('M12 20V10M18 20V4M6 20v-4')),
            el(
              'div',
              { className: 'item-body' },
              el('div', { className: 'item-title', textContent: goal.title }),
              el('div', {
                className: 'item-sub tabular-nums',
                textContent: `${formatCents(goal.saved_cents)} saved of ${formatCents(goal.target_cents)}`,
              }),
              el(
                'div',
                { className: 'item-tags' },
                el('span', {
                  className: 'tag t-mint tabular-nums',
                  textContent: goal.achieved ? 'Achieved!' : `${goal.percent}% saved`,
                }),
                el('span', { className: 'tag t-indigo', textContent: '+ Save' })
              )
            )
          )
        );
      });

      if (leftStackItems.length === 0) {
        leftStackItems.push(
          el(
            'article',
            {
              className: 'item-card clickable-card',
              onClick: () => window.LedgerQuickAdd?.open('goal', ctx),
            },
            waveOverlay('rgba(11, 79, 70, 0.05)'),
            el('span', { className: 'squircle sq-mint' }, svgPath('M12 20V10M18 20V4M6 20v-4')),
            el(
              'div',
              { className: 'item-body' },
              el('div', { className: 'item-title', textContent: 'Create a Savings Goal' }),
              el('div', { className: 'item-sub', textContent: 'Set aside funds from your monthly budget without counting as spending.' }),
              el('div', { className: 'item-tags' }, el('span', { className: 'tag t-mint', textContent: '+ Add Goal' }))
            )
          )
        );
      }

      const leftCol = el(
        'section',
        {},
        el(
          'div',
          { className: 'sec-head' },
          el('h2', { className: 'sec-title', textContent: 'Upcoming & Goals' }),
          el('button', {
            type: 'button',
            className: 'pill-count',
            textContent: 'Manage',
            onClick: () => ctx.navigate('more'),
          })
        ),
        el('div', { className: 'stack-cards' }, ...leftStackItems)
      );

      // Right Column: Spending Mix + Combined Recent Expenses & Goal Transfers
      const byCategory = Array.isArray(summary?.byCategory) ? summary.byCategory : [];
      const totalSummaryCents = Number(summary?.total_cents || 0);
      const rightStack = [];

      if (byCategory.length > 0 && totalSummaryCents > 0) {
        const mixBar = el('div', { className: 'mix-bar' });
        const mixLeg = el('div', { className: 'mix-legend' });
        byCategory.slice(0, 4).forEach((cat) => {
          const styleMeta = window.LedgerUtils.getCategoryMeta(cat.category);
          const pct = Math.max(2, Math.round((cat.total_cents / totalSummaryCents) * 100));
          const part = el('div', {});
          part.style.width = `${pct}%`;
          part.style.background = styleMeta.color;
          mixBar.appendChild(part);
          const dot = el('span', { className: 'leg-dot' });
          dot.style.background = styleMeta.color;
          mixLeg.appendChild(el('span', { className: 'leg-item' }, dot, `${cat.category} ${pct}%`));
        });
        rightStack.push(
          el(
            'div',
            { className: 'mix-card' },
            waveOverlay('rgba(11, 79, 70, 0.045)'),
            el('div', { className: 'item-title', textContent: 'Spending Mix' }),
            mixBar,
            mixLeg
          )
        );
      }

      const activityFeed = [
        ...expenses.map((exp) => ({
          kind: 'expense',
          date: exp.expense_date,
          id: exp.id,
          category: exp.category,
          title: exp.note?.trim() || exp.category,
          sub: `${exp.category} · ${formatDateLabel(exp.expense_date)}`,
          tag: exp.category,
          cents: exp.amount_cents,
          styleMeta: window.LedgerUtils.getCategoryMeta(exp.category),
        })),
        ...goalContributions.map((gc) => ({
          kind: 'goal',
          date: gc.contributed_date,
          id: gc.id + 1000000,
          title: gc.goal_title || 'Savings Goal',
          sub: `${gc.note?.trim() || 'Set aside from budget'} · ${formatDateLabel(gc.contributed_date)}`,
          tag: 'Goal Saved',
          cents: gc.amount_cents,
          styleMeta: { sq: 'sq-mint', tag: 't-mint', wave: 'rgba(11, 79, 70, 0.055)' },
        })),
      ]
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id)
        .slice(0, 6);

      if (activityFeed.length === 0) {
        rightStack.push(
          el(
            'article',
            { className: 'item-card' },
            waveOverlay('rgba(11, 79, 70, 0.045)'),
            el('div', { className: 'item-body' }, el('div', { className: 'item-title', textContent: 'No spending logged yet' }), el('div', { className: 'item-sub', textContent: 'Tap "+ Add Expense" above to record your first entry.' }))
          )
        );
      } else {
        activityFeed.forEach((item) => {
          const isGoal = item.kind === 'goal';
          rightStack.push(
            el(
              'article',
              { className: 'item-card' },
              waveOverlay(item.styleMeta.wave),
              el(
                'span',
                { className: `squircle ${item.styleMeta.sq}` },
                isGoal
                  ? svgPath('M12 20V10M18 20V4M6 20v-4')
                  : window.LedgerUtils.makeCategoryIcon(item.category, 19)
              ),
              el(
                'div',
                { className: 'item-body' },
                el('div', { className: 'item-title', textContent: item.title }),
                el('div', { className: 'item-sub', textContent: item.sub }),
                el('div', { className: 'item-tags' }, el('span', { className: `tag ${item.styleMeta.tag}`, textContent: item.tag }))
              ),
              el(
                'div',
                { className: `item-amt ${isGoal ? 'text-positive' : ''}`.trim() },
                formatOpticalCents(isGoal ? item.cents : -item.cents, { signed: isGoal })
              )
            )
          );
        });
      }

      const rightCol = el(
        'section',
        {},
        el(
          'div',
          { className: 'sec-head' },
          el('h2', { className: 'sec-title', textContent: 'Recent Activity' }),
          el('button', {
            type: 'button',
            className: 'pill-count tabular-nums',
            textContent: `Spent ${formatCents(spentCents)}`,
            onClick: () => ctx.navigate('personal'),
          })
        ),
        el('div', { className: 'stack-cards' }, ...rightStack)
      );

      nodes.push(el('div', { className: 'desk-split' }, leftCol, rightCol));
      containerEl.replaceChildren(...nodes);
    } catch (err) {
      if (token !== activeRenderToken) return;
      if (err?.status === 401) throw err;

      const retryBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: 'Try again',
        onClick: () => render(containerEl, ctx),
      });
      containerEl.replaceChildren(
        el(
          'div',
          { className: 'card' },
          el('div', { className: 'alert alert-error', textContent: err.message || 'Failed to load dashboard overview.' }),
          retryBtn
        )
      );
    }
  }

  window.LedgerViews.overview = { render };
})();
