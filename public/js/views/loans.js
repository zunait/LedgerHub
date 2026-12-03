(function () {
  window.LedgerViews = window.LedgerViews || {};

  const SHORT_MONTHS = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];

  function h(tag, opts = {}, ...children) {
    const { className, attrs, style, on, text, ...domProps } = opts || {};
    const initProps = {};
    if (className) initProps.className = className;
    const safeChildren = children
      .flat()
      .filter((c) => c !== null && c !== undefined && c !== false);
    const node = window.LedgerUtils.el(tag, initProps, ...safeChildren);
    if (className && node.className !== className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null && v !== false) {
          node.setAttribute(k, v === true ? '' : String(v));
        }
      }
    }
    if (style && typeof style === 'object') {
      Object.assign(node.style, style);
    }
    for (const [k, v] of Object.entries(domProps)) {
      if (v !== undefined && v !== null) {
        node[k] = v;
      }
    }
    if (on) {
      for (const [evt, fn] of Object.entries(on)) {
        if (typeof fn === 'function') {
          node.addEventListener(evt, fn);
        }
      }
    }
    return node;
  }

  function makeIcon(name) {
    return h('span', {
      className: 'material-symbols-outlined',
      attrs: { 'aria-hidden': 'true' },
      text: name,
    });
  }

  function parseAmountInput(raw) {
    try {
      const cents = window.LedgerUtils.parseDollarsToCents(String(raw ?? '').trim(), {
        allowZero: false,
      });
      return Number.isInteger(cents) && cents > 0 ? cents : null;
    } catch {
      return null;
    }
  }

  function setInlineError(box, message) {
    if (!message) {
      box.textContent = '';
      box.classList.add('hidden');
      return;
    }
    box.textContent = message;
    box.classList.remove('hidden');
  }

  function formatShortDate(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const match = raw.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return raw;
    const year = Number(match[1]);
    const month = SHORT_MONTHS[Number(match[2]) - 1] || '';
    const day = Number(match[3]);
    return `${month} ${day}, ${year}`;
  }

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

  function openLogLoanDialog(containerEl, ctx) {
    const { getTodayDate, closeDialog, announce } = window.LedgerUtils;
    const errorBox = h('div', {
      className: 'alert alert-error hidden',
      attrs: { role: 'alert' },
    });

    const lentRadio = h('input', {
      type: 'radio',
      name: 'direction',
      value: 'lent',
      checked: true,
      style: { position: 'absolute', opacity: '0', pointerEvents: 'none' },
    });
    const borrowedRadio = h('input', {
      type: 'radio',
      name: 'direction',
      value: 'borrowed',
      style: { position: 'absolute', opacity: '0', pointerEvents: 'none' },
    });

    const lentLabel = h(
      'label',
      {
        className: 'tab-btn active',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
          cursor: 'pointer',
        },
      },
      lentRadio,
      'I Lent'
    );

    const borrowedLabel = h(
      'label',
      {
        className: 'tab-btn',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
          cursor: 'pointer',
        },
      },
      borrowedRadio,
      'I Borrowed'
    );

    function syncDirectionRadios() {
      const isLent = lentRadio.checked;
      lentLabel.classList.toggle('active', isLent);
      borrowedLabel.classList.toggle('active', !isLent);
    }

    lentRadio.addEventListener('change', syncDirectionRadios);
    borrowedRadio.addEventListener('change', syncDirectionRadios);

    const directionToggle = h(
      'div',
      { className: 'segmented tab-row' },
      lentLabel,
      borrowedLabel
    );

    const friendInput = h('input', {
      id: 'loan-friend-name',
      name: 'counterparty_name',
      type: 'text',
      placeholder: 'e.g. Jordan',
      attrs: { required: true, maxlength: 80 },
    });

    const amountInput = h('input', {
      id: 'loan-amount',
      name: 'amount',
      type: 'text',
      className: 'tabular-nums',
      placeholder: '0.00',
      attrs: { required: true, inputmode: 'decimal' },
    });

    const dueDateInput = h('input', {
      id: 'loan-due-date',
      name: 'due_date',
      type: 'date',
      value: getTodayDate(),
      attrs: { required: true },
    });

    const noteInput = h('input', {
      id: 'loan-note',
      name: 'note',
      type: 'text',
      placeholder: 'Optional note (e.g. Coffee & printing)',
      attrs: { maxlength: 160 },
    });

    const submitBtn = h(
      'button',
      { className: 'btn btn-primary', type: 'submit' },
      'Save Loan'
    );
    const cancelBtn = h(
      'button',
      {
        className: 'btn btn-secondary',
        type: 'button',
        on: { click: () => closeDialog() },
      },
      'Cancel'
    );

    const form = h(
      'form',
      {
        className: 'form-stack',
        on: {
          submit: async (event) => {
            event.preventDefault();
            setInlineError(errorBox, '');

            const direction = borrowedRadio.checked ? 'borrowed' : 'lent';
            const counterpartyName = friendInput.value.trim();
            if (!counterpartyName) {
              setInlineError(errorBox, "Friend's name is required.");
              friendInput.focus();
              return;
            }

            const amountCents = parseAmountInput(amountInput.value);
            if (amountCents === null) {
              setInlineError(errorBox, 'Enter a valid amount greater than $0.00.');
              amountInput.focus();
              return;
            }

            const dueDate = dueDateInput.value;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
              setInlineError(errorBox, 'Please choose a valid due date.');
              dueDateInput.focus();
              return;
            }

            const note = noteInput.value.trim();

            submitBtn.disabled = true;
            submitBtn.textContent = 'Saving...';
            try {
              await window.LedgerApi.createLoan({
                direction,
                counterparty_name: counterpartyName,
                amount_cents: amountCents,
                due_date: dueDate,
                note,
              });
              closeDialog();
              announce('Loan logged', 'success');
              await triggerRefresh(containerEl, ctx);
            } catch (err) {
              setInlineError(errorBox, err.message || 'Could not log loan.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Save Loan';
            }
          },
        },
      },
      errorBox,
      h('div', { className: 'field' }, h('label', {}, 'Type'), directionToggle),
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'loan-friend-name' } }, "Friend's Name"),
        friendInput
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '12px',
          },
        },
        h(
          'div',
          { className: 'field' },
          h('label', { attrs: { for: 'loan-amount' } }, 'Amount ($)'),
          amountInput
        ),
        h(
          'div',
          { className: 'field' },
          h('label', { attrs: { for: 'loan-due-date' } }, 'Due Date'),
          dueDateInput
        )
      ),
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'loan-note' } }, 'Note (Optional)'),
        noteInput
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            marginTop: '4px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog('Log Loan', form);
    friendInput.focus();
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
        { className: 'card kpi-card' },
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
        { className: 'card kpi-card' },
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
        { className: 'card kpi-card' },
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

  function renderLoanRow(loan, containerEl, ctx) {
    const { formatCents, announce } = window.LedgerUtils;
    const status = getLoanStatus(loan);
    const isRepaid = status === 'repaid';
    const isLent = loan.direction === 'lent';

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
    const detailLine = loan.note ? `${dueLabel} · ${loan.note}` : dueLabel;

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
        'Mark repaid'
      );
      repayBtn.addEventListener('click', async () => {
        repayBtn.disabled = true;
        repayBtn.textContent = 'Updating...';
        try {
          await window.LedgerApi.repayLoan(loan.id);
          announce('Loan marked as repaid', 'success');
          await triggerRefresh(containerEl, ctx);
        } catch (err) {
          announce(err.message || 'Could not mark loan as repaid.', 'error');
          repayBtn.disabled = false;
          repayBtn.textContent = 'Mark repaid';
        }
      });
      actionButtons.push(repayBtn);
    }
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
          formatCents(loan.amount_cents)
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
      if (activeFilter === 'active') return s === 'pending' || s === 'overdue';
      if (activeFilter === 'overdue') return s === 'overdue';
      if (activeFilter === 'repaid') return s === 'repaid';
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

    const filterBar = h(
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
        className: 'card',
        style: { display: 'flex', flexDirection: 'column', gap: '14px' },
      },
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
    containerEl.replaceChildren(
      h('div', { className: 'card muted' }, 'Loading loans...')
    );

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
