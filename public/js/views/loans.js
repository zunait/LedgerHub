(function () {
  window.LedgerViews = window.LedgerViews || {};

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
      { className: 'segmented tab-row', style: { marginBottom: '2px' } },
      lentLabel,
      borrowedLabel
    );

    const friendInput = h('input', {
      id: 'loan-friend-name',
      name: 'counterparty_name',
      type: 'text',
      placeholder: 'e.g. Alex',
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
      placeholder: 'Optional note (e.g. Concert ticket)',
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
            marginTop: '6px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog('Log Informal Loan', form);
  }

  function renderSummaryBar(summary) {
    const { formatCents, formatSignedCents } = window.LedgerUtils;
    const activeCount = summary?.activeCount || 0;
    const overdueCount = summary?.overdueCount || 0;
    const lentCents = summary?.totalLentPendingCents || 0;
    const borrowedCents = summary?.totalBorrowedPendingCents || 0;
    const netCents = lentCents - borrowedCents;

    let netColor = 'var(--text-primary)';
    let netHint = 'Even';
    if (netCents > 0) {
      netColor = 'var(--positive)';
      netHint = 'Net owed to you';
    } else if (netCents < 0) {
      netColor = 'var(--negative)';
      netHint = 'Net you owe';
    }

    return h(
      'div',
      { className: 'grid-cards', style: { marginBottom: '20px' } },
      h(
        'article',
        { className: 'card' },
        h('span', { className: 'muted', style: { fontSize: '0.875rem', fontWeight: '500' } }, 'Active Loans'),
        h('p', { className: 'kpi tabular-nums', style: { margin: '6px 0 4px 0' } }, String(activeCount)),
        h('span', { className: 'kpi-sub' }, 'Pending or overdue')
      ),
      h(
        'article',
        { className: 'card' },
        h('span', { className: 'muted', style: { fontSize: '0.875rem', fontWeight: '500' } }, 'Overdue'),
        h(
          'p',
          {
            className: 'kpi tabular-nums',
            style: {
              margin: '6px 0 4px 0',
              color: overdueCount > 0 ? 'var(--negative)' : 'var(--text-primary)',
            },
          },
          String(overdueCount)
        ),
        h(
          'span',
          { className: 'kpi-sub' },
          overdueCount > 0 ? 'Past due date' : 'All on schedule'
        )
      ),
      h(
        'article',
        { className: 'card' },
        h(
          'span',
          { className: 'muted', style: { fontSize: '0.875rem', fontWeight: '500' } },
          'Net Lent / Borrowed'
        ),
        h(
          'p',
          {
            className: 'kpi tabular-nums',
            style: { margin: '6px 0 4px 0', color: netColor },
          },
          formatSignedCents(netCents)
        ),
        h(
          'span',
          { className: 'kpi-sub tabular-nums' },
          `${netHint} · Lent ${formatCents(lentCents)} / Borrowed ${formatCents(borrowedCents)}`
        )
      )
    );
  }

  function renderLoanCard(loan, containerEl, ctx) {
    const { formatCents, announce } = window.LedgerUtils;
    const status = getLoanStatus(loan);
    const isRepaid = status === 'repaid';
    const isLent = loan.direction === 'lent';

    const titleText = isLent
      ? `You lent ${loan.counterparty_name}`
      : `You borrowed from ${loan.counterparty_name}`;

    const amountColor = isRepaid
      ? 'var(--text-muted)'
      : isLent
        ? 'var(--positive)'
        : 'var(--negative)';

    const deleteBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        style: { color: 'var(--negative)' },
      },
      'Delete'
    );
    deleteBtn.addEventListener('click', async () => {
      deleteBtn.disabled = true;
      deleteBtn.textContent = 'Deleting...';
      try {
        await window.LedgerApi.deleteLoan(loan.id);
        announce('Loan deleted', 'info');
        await triggerRefresh(containerEl, ctx);
      } catch (err) {
        announce(err.message || 'Could not delete loan.', 'error');
        deleteBtn.disabled = false;
        deleteBtn.textContent = 'Delete';
      }
    });

    const actionButtons = [];
    if (!isRepaid) {
      const repayBtn = h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
        },
        'Mark Repaid'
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
          repayBtn.textContent = 'Mark Repaid';
        }
      });
      actionButtons.push(repayBtn);
    }
    actionButtons.push(deleteBtn);

    return h(
      'article',
      { className: 'card loan-card' },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          { style: { minWidth: '0', flex: '1 1 220px' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('h3', { style: { margin: '0', fontSize: '1.0625rem' } }, titleText),
            getStatusBadge(status)
          ),
          h(
            'p',
            { className: 'muted tabular-nums', style: { margin: '6px 0 0 0', fontSize: '0.875rem' } },
            isRepaid && loan.repaid_at
              ? `Due ${loan.due_date} · Repaid ${String(loan.repaid_at).slice(0, 10)}`
              : `Due ${loan.due_date}`
          ),
          loan.note
            ? h(
                'p',
                { style: { margin: '6px 0 0 0', fontSize: '0.875rem', color: 'var(--text-secondary)' } },
                loan.note
              )
            : null
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: '10px',
            },
          },
          h(
            'span',
            {
              className: 'tabular-nums',
              style: { fontSize: '1.25rem', fontWeight: '700', color: amountColor },
            },
            formatCents(loan.amount_cents)
          ),
          h(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            ...actionButtons
          )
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
      {
        className: 'dashboard-header',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
          marginBottom: '20px',
        },
      },
      h(
        'div',
        {},
        h('h2', { style: { margin: '0 0 4px 0' } }, 'Informal Loans'),
        h(
          'p',
          { className: 'muted', style: { margin: '0' } },
          'Track money you lent or borrowed with clear due dates.'
        )
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          on: { click: () => openLogLoanDialog(containerEl, ctx) },
        },
        '+ Log Loan'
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
      {
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          marginBottom: '16px',
        },
      },
      ...filterDefs.map((f) => {
        const isSelected = activeFilter === f.id;
        return h(
          'button',
          {
            type: 'button',
            className: isSelected ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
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
        {
          className: 'card empty-state',
          style: { textAlign: 'center', padding: '40px 24px', maxWidth: '540px', margin: '12px auto' },
        },
        h('h3', { style: { marginBottom: '8px' } }, 'No informal loans yet'),
        h(
          'p',
          { className: 'muted', style: { marginBottom: '18px' } },
          'Log money you lent to or borrowed from friends to keep due dates top of mind.'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            on: { click: () => openLogLoanDialog(containerEl, ctx) },
          },
          '+ Log Loan'
        )
      );
    } else if (filteredLoans.length === 0) {
      listBody = h(
        'div',
        { className: 'card empty-state', style: { textAlign: 'center', padding: '28px 20px' } },
        h(
          'p',
          { className: 'muted', style: { margin: '0' } },
          `No ${activeFilter} loans right now.`
        )
      );
    } else {
      listBody = h(
        'div',
        { className: 'form-stack', style: { gap: '14px' } },
        ...filteredLoans.map((loan) => renderLoanCard(loan, containerEl, ctx))
      );
    }

    containerEl.replaceChildren(
      header,
      renderSummaryBar(summary),
      filterBar,
      listBody
    );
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
