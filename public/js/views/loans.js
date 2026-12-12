(function () {
  window.LedgerViews = window.LedgerViews || {};

  const h = (...args) => window.LedgerUtils.el(...args);
  const makeIcon = (...args) => window.LedgerUtils.makeIcon(...args);
  const formatShortDate = (raw) => window.LedgerUtils.formatShortDate(raw, true);

  async function triggerRefresh(containerEl, ctx) {
    if (ctx && typeof ctx.refreshAll === 'function') {
      await ctx.refreshAll();
    } else {
      await render(containerEl, ctx);
    }
  }

  function getLoanStatus(loan) {
    return loan.effective_status || loan.status || 'pending';
  }

  function getStatusBadge(status) {
    if (status === 'overdue') {
      return h('span', { className: 'badge badge-overdue' }, 'Overdue');
    }
    if (status === 'repaid') {
      return h('span', { className: 'badge badge-confirmed' }, 'Repaid');
    }
    return h('span', { className: 'badge badge-pending' }, 'Pending');
  }

  function openLogLoanDialog(containerEl, ctx, existingLoan = null) {
    window.LedgerLoansModals?.openLogLoanDialog?.(containerEl, ctx, existingLoan);
  }

  function renderSummaryGrid(summary) {
    const { formatCents, formatSignedCents } = window.LedgerUtils;
    const activeCount = summary?.activeCount || 0;
    const overdueCount = summary?.overdueCount || 0;
    const lentCents = summary?.totalLentPendingCents || 0;
    const borrowedCents = summary?.totalBorrowedPendingCents || 0;
    const netCents = lentCents - borrowedCents;

    let netClass = 'kpi tabular-nums';
    if (netCents > 0) netClass = 'kpi tabular-nums text-positive';
    else if (netCents < 0) netClass = 'kpi tabular-nums text-negative';

    return h(
      'div',
      { className: 'kpi-grid-3' },
      h(
        'article',
        { className: 'card card-textured kpi-card' },
        window.LedgerUtils.waveOverlay('rgba(11, 79, 70, 0.05)'),
        h(
          'div',
          { className: 'kpi-card-top' },
          h('h3', { className: 'kpi-title' }, 'Active Loans'),
          h('p', { className: 'kpi tabular-nums' }, String(activeCount)),
          h('p', { className: 'muted', style: { margin: '0', fontSize: '0.75rem' } }, 'Pending or overdue')
        )
      ),
      h(
        'article',
        { className: 'card card-textured kpi-card' },
        window.LedgerUtils.waveOverlay('rgba(190, 18, 60, 0.045)'),
        h(
          'div',
          { className: 'kpi-card-top' },
          h('h3', { className: 'kpi-title' }, 'Overdue'),
          h(
            'p',
            {
              className: `kpi tabular-nums ${overdueCount > 0 ? 'text-negative' : ''}`.trim(),
            },
            String(overdueCount)
          ),
          h(
            'p',
            { className: 'muted', style: { margin: '0', fontSize: '0.75rem' } },
            overdueCount > 0 ? 'Past due date' : 'All on schedule'
          )
        )
      ),
      h(
        'article',
        { className: 'card card-textured kpi-card' },
        window.LedgerUtils.waveOverlay('rgba(180, 83, 9, 0.045)'),
        h(
          'div',
          { className: 'kpi-card-top' },
          h('h3', { className: 'kpi-title' }, 'Net Position'),
          h('p', { className: netClass }, formatSignedCents(netCents))
        ),
        h(
          'div',
          { className: 'sub-tile-grid' },
          h(
            'div',
            { className: 'sub-tile-stack' },
            h('p', { className: 'sub-tile-label' }, 'Lent'),
            h('p', { className: `sub-tile-val tabular-nums ${lentCents > 0 ? 'text-positive' : ''}`.trim() }, formatCents(lentCents))
          ),
          h(
            'div',
            { className: 'sub-tile-stack' },
            h('p', { className: 'sub-tile-label' }, 'Borrowed'),
            h('p', { className: `sub-tile-val tabular-nums ${borrowedCents > 0 ? 'text-negative' : ''}`.trim() }, formatCents(borrowedCents))
          )
        )
      )
    );
  }

  function openLoanPaymentDialog(loan, containerEl, ctx) {
    return window.LedgerLoansModals?.openLoanPaymentDialog?.(loan, containerEl, ctx);
  }

  function renderLoanRow(loan, containerEl, ctx) {
    const { formatCents, announce } = window.LedgerUtils;
    const status = getLoanStatus(loan);
    const isRepaid = status === 'repaid';
    const isLent = loan.direction === 'lent';
    const remainingCents = Number(
      loan.remaining_cents !== undefined ? loan.remaining_cents : loan.amount_cents
    );
    const repaidCents = Number(loan.repaid_cents || 0);

    const titleText = isLent
      ? `Lent to ${loan.counterparty_name}`
      : `Borrowed from ${loan.counterparty_name}`;

    const amountClass = isRepaid
      ? 'tabular-nums muted'
      : isLent
        ? 'tabular-nums text-positive'
        : 'tabular-nums text-negative';

    const dueLabel =
      isRepaid && loan.repaid_at
        ? `Repaid ${formatShortDate(loan.repaid_at)}`
        : `Due ${formatShortDate(loan.due_date)}`;
    const partialInfo = !isRepaid && repaidCents > 0 ? ` · ${formatCents(repaidCents)} paid` : '';
    const detailLine = `${dueLabel}${partialInfo}${loan.note ? ` · ${loan.note}` : ''}`;

    const iconTile = h(
      'span',
      { className: 'icon-tile' },
      makeIcon(isLent ? 'arrow_upward' : 'arrow_downward')
    );

    const removeBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-danger-ghost btn-sm',
      },
      'Remove'
    );
    removeBtn.addEventListener('click', async () => {
      removeBtn.disabled = true;
      removeBtn.textContent = 'Removing...';
      try {
        await window.LedgerApi.deleteLoan(loan.id);
        announce('Loan removed', 'info');
        await triggerRefresh(containerEl, ctx);
      } catch (err) {
        announce(err.message || 'Could not remove loan.', 'error');
        removeBtn.disabled = false;
        removeBtn.textContent = 'Remove';
      }
    });

    const actionButtons = [];
    if (!isRepaid) {
      const repayBtn = h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-sm',
        },
        repaidCents > 0 ? 'Add payment' : 'Mark repaid'
      );
      repayBtn.addEventListener('click', () => openLoanPaymentDialog(loan, containerEl, ctx));
      actionButtons.push(repayBtn);
    }
    const editLoanBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        on: { click: () => openLogLoanDialog(containerEl, ctx, loan) },
      },
      'Edit'
    );
    actionButtons.push(editLoanBtn);
    actionButtons.push(removeBtn);

    return h(
      'article',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '14px',
          flexWrap: 'wrap',
          padding: '14px 0',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            minWidth: '0',
            flex: '1 1 240px',
          },
        },
        iconTile,
        h(
          'div',
          { style: { minWidth: '0' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('h4', { style: { margin: '0', fontSize: '0.9375rem', fontWeight: '600' } }, titleText),
            getStatusBadge(status)
          ),
          h(
            'p',
            { className: 'muted tabular-nums', style: { margin: '3px 0 0 0', fontSize: '0.75rem' } },
            detailLine
          )
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          },
        },
        h(
          'span',
          {
            className: amountClass,
            style: { fontFamily: 'var(--font-headline)', fontSize: '1rem', fontWeight: '600' },
          },
          isRepaid ? formatCents(loan.amount_cents) : formatCents(remainingCents)
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          ...actionButtons
        )
      )
    );
  }

  function renderViewContent(containerEl, ctx, loans, summary) {
    const activeFilter = ctx?.state?.loanFilter || 'all';
    const searchQuery = (ctx?.state?.loanQuery || '').trim().toLowerCase();

    const counts = {
      all: loans.length,
      active: loans.filter((l) => {
        const s = getLoanStatus(l);
        return s === 'pending' || s === 'overdue';
      }).length,
      overdue: loans.filter((l) => getLoanStatus(l) === 'overdue').length,
      repaid: loans.filter((l) => getLoanStatus(l) === 'repaid').length,
    };

    const filteredLoans = loans.filter((loan) => {
      const s = getLoanStatus(loan);
      if (activeFilter === 'active' && s !== 'pending' && s !== 'overdue') return false;
      if (activeFilter === 'overdue' && s !== 'overdue') return false;
      if (activeFilter === 'repaid' && s !== 'repaid') return false;
      if (searchQuery) {
        const hay = `${loan.counterparty_name || ''} ${loan.note || ''}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });

    const header = h(
      'div',
      { className: 'dashboard-header' },
      h(
        'div',
        {},
        h('h2', { className: 'page-title' }, 'Informal Loans'),
        h(
          'p',
          { className: 'muted', style: { margin: '2px 0 0 0' } },
          'Track money lent to or borrowed from friends with due dates.'
        )
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          on: { click: () => openLogLoanDialog(containerEl, ctx) },
        },
        makeIcon('add'),
        h('span', {}, 'Log Loan')
      )
    );

    const filterDefs = [
      { id: 'all', label: `All (${counts.all})` },
      { id: 'active', label: `Active (${counts.active})` },
      { id: 'overdue', label: `Overdue (${counts.overdue})` },
      { id: 'repaid', label: `Repaid (${counts.repaid})` },
    ];

    const searchBox = h('input', {
      id: 'loans-search-input',
      type: 'search',
      value: ctx?.state?.loanQuery || '',
      placeholder: 'Search friend or note...',
      attrs: { 'aria-label': 'Search loans' },
      style: { maxWidth: '240px', minHeight: '36px', padding: '6px 12px' },
      on: {
        input: (e) => {
          if (ctx && ctx.state) ctx.state.loanQuery = e.target.value;
          const pos = e.target.selectionStart;
          renderViewContent(containerEl, ctx, loans, summary);
          const next = document.getElementById('loans-search-input');
          if (next) {
            next.focus();
            if (typeof pos === 'number') next.setSelectionRange(pos, pos);
          }
        },
      },
    });

    const filterBar = h(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
      h(
        'div',
        { className: 'pill-row' },
        ...filterDefs.map((f) => {
          const isSelected = activeFilter === f.id;
          return h(
            'button',
            {
              type: 'button',
              className: isSelected ? 'pill-btn active' : 'pill-btn',
              attrs: { 'aria-pressed': String(isSelected) },
              on: {
                click: () => {
                  if (ctx && ctx.state) ctx.state.loanFilter = f.id;
                  renderViewContent(containerEl, ctx, loans, summary);
                },
              },
            },
            f.label
          );
        })
      ),
      loans.length > 0 ? searchBox : null
    );

    let listBody;
    if (loans.length === 0) {
      listBody = h(
        'div',
        { className: 'empty-state' },
        h('h3', { className: 'section-title', style: { marginBottom: '6px' } }, 'No informal loans yet'),
        h(
          'p',
          { className: 'muted', style: { margin: '0 0 18px 0' } },
          'Log money you lent to or borrowed from friends to keep due dates top of mind.'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            on: { click: () => openLogLoanDialog(containerEl, ctx) },
          },
          makeIcon('add'),
          h('span', {}, 'Log Loan')
        )
      );
    } else if (filteredLoans.length === 0) {
      listBody = h(
        'div',
        { className: 'empty-state' },
        h('p', { className: 'muted', style: { margin: '0' } }, `No ${activeFilter} loans right now.`)
      );
    } else {
      listBody = h(
        'div',
        { className: 'ledger-divide' },
        ...filteredLoans.map((loan) => renderLoanRow(loan, containerEl, ctx))
      );
    }

    const listCard = h(
      'section',
      {
        className: 'card card-textured',
        style: { display: 'flex', flexDirection: 'column', gap: '14px' },
      },
      window.LedgerUtils.waveOverlay('rgba(49, 46, 129, 0.04)'),
      filterBar,
      listBody
    );

    const stack = h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '24px' } },
      header,
      renderSummaryGrid(summary),
      listCard
    );

    containerEl.replaceChildren(stack);
  }

  async function render(containerEl, ctx) {
    if (!containerEl) return;
    if (containerEl.childElementCount === 0) {
      containerEl.replaceChildren(
        h('div', { className: 'card muted' }, 'Loading loans...')
      );
    }

    try {
      const { loans = [], summary = {} } = await window.LedgerApi.getLoans();
      renderViewContent(containerEl, ctx, loans, summary);
    } catch (err) {
      containerEl.replaceChildren(
        h(
          'div',
          { className: 'card' },
          h(
            'div',
            { className: 'alert alert-error', attrs: { role: 'alert' } },
            err.message || 'Unable to load loans.'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              style: { marginTop: '12px' },
              on: { click: () => render(containerEl, ctx) },
            },
            'Retry'
          )
        )
      );
    }
  }

  window.LedgerViews.loans = { render };
})();
