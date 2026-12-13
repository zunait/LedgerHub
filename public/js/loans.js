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

  let allLoans = [];
  let activeFilter = 'all';

  function getStatus(loan) {
    return loan.effective_status || loan.status || 'pending';
  }

  function renderLoanRows(ctx) {
    const query = (document.getElementById('loans-search-input').value || '').trim().toLowerCase();

    const counts = {
      all: allLoans.length,
      active: allLoans.filter((l) => ['pending', 'overdue'].includes(getStatus(l))).length,
      overdue: allLoans.filter((l) => getStatus(l) === 'overdue').length,
      repaid: allLoans.filter((l) => getStatus(l) === 'repaid').length,
    };

    document.querySelectorAll('[data-loan-filter]').forEach((btn) => {
      const f = btn.dataset.loanFilter;
      const isSelected = f === activeFilter;
      const labels = { all: 'All', active: 'Active', overdue: 'Overdue', repaid: 'Repaid' };
      btn.textContent = `${labels[f]} (${counts[f]})`;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-pressed', String(isSelected));
    });

    const filtered = allLoans.filter((l) => {
      const s = getStatus(l);
      if (activeFilter === 'active' && s !== 'pending' && s !== 'overdue') return false;
      if (activeFilter === 'overdue' && s !== 'overdue') return false;
      if (activeFilter === 'repaid' && s !== 'repaid') return false;
      if (query) {
        const hay = `${l.counterparty_name || ''} ${l.note || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    document.getElementById('loans-empty').classList.toggle('hidden', allLoans.length > 0);
    document.getElementById('loans-search-input').classList.toggle('hidden', allLoans.length === 0);
    document.getElementById('loans-filtered-empty').classList.toggle('hidden', allLoans.length === 0 || filtered.length > 0);
    document.getElementById('loans-filtered-empty-text').textContent = `No ${activeFilter} loans right now.`;

    const listEl = document.getElementById('loans-list');
    listEl.classList.toggle('hidden', filtered.length === 0);

    listEl.replaceChildren(
      ...filtered.map((loan) => {
        const row = cloneTemplate('loan-row-tpl');
        const status = getStatus(loan);
        const isRepaid = status === 'repaid';
        const isLent = loan.direction === 'lent';
        const remainingCents = Number(loan.remaining_cents ?? loan.amount_cents);
        const repaidCents = Number(loan.repaid_cents || 0);

        const waveTint = status === 'overdue'
          ? 'rgba(190, 18, 60, 0.05)'
          : isRepaid
            ? 'rgba(67, 56, 202, 0.045)'
            : isLent
              ? 'rgba(11, 79, 70, 0.05)'
              : 'rgba(180, 83, 9, 0.05)';
        row.prepend(waveOverlay(waveTint));

        const sq = row.querySelector('.loan-squircle');
        if (sq) {
          sq.className = `squircle loan-squircle ${status === 'overdue' ? 'sq-rose' : isRepaid ? 'sq-indigo' : isLent ? 'sq-mint' : 'sq-amber'}`;
        }
        row.querySelector('.loan-dir-icon').textContent = isLent ? 'arrow_upward' : 'arrow_downward';
        row.querySelector('.loan-title').textContent = isLent ? `Lent to ${loan.counterparty_name}` : `Borrowed from ${loan.counterparty_name}`;

        const badge = row.querySelector('.loan-badge');
        badge.className = `badge ${status === 'overdue' ? 'badge-overdue' : isRepaid ? 'badge-confirmed' : 'badge-pending'}`;
        badge.textContent = status === 'overdue' ? 'Overdue' : isRepaid ? 'Repaid' : 'Pending';

        const dueLabel = isRepaid && loan.repaid_at ? `Repaid ${formatShortDate(loan.repaid_at)}` : `Due ${formatShortDate(loan.due_date)}`;
        const partialInfo = !isRepaid && repaidCents > 0 ? ` · ${formatCents(repaidCents)} paid` : '';
        row.querySelector('.loan-detail').textContent = `${dueLabel}${partialInfo}`;

        const amtEl = row.querySelector('.loan-amt');
        amtEl.className = `row-amount tabular-nums loan-amt ${isRepaid ? 'muted' : isLent ? 'text-positive' : 'text-negative'}`;
        amtEl.textContent = isRepaid ? formatCents(loan.amount_cents) : formatCents(remainingCents);

        row.addEventListener('click', () => openLoanDetailModal(loan, ctx));
        return row;
      })
    );
  }

  async function openLoanDetailModal(loan, ctx) {
    const status = getStatus(loan);
    const isRepaid = status === 'repaid';
    const isLent = loan.direction === 'lent';
    const remainingCents = Number(loan.remaining_cents ?? loan.amount_cents);
    const repaidCents = Number(loan.repaid_cents || 0);
    const title = isLent ? `Lent to ${loan.counterparty_name}` : `Borrowed from ${loan.counterparty_name}`;
    const dueLabel = isRepaid && loan.repaid_at ? `Repaid ${formatShortDate(loan.repaid_at, true)}` : `Due ${formatShortDate(loan.due_date, true)}`;

    const statusBadge = el('span', {
      className: `badge ${status === 'overdue' ? 'badge-overdue' : isRepaid ? 'badge-confirmed' : 'badge-pending'}`,
      textContent: status === 'overdue' ? 'Overdue' : isRepaid ? 'Repaid' : 'Pending',
    });

    const summaryCard = el(
      'div',
      { className: 'sub-tile', style: 'padding: 14px; align-items: center;' },
      el(
        'div',
        { className: 'form-stack', style: 'gap: 4px;' },
        el('div', { className: 'row-actions', style: 'gap: 8px;' }, el('strong', { textContent: isLent ? 'Money Lent' : 'Money Borrowed' }), statusBadge),
        el('span', { className: 'muted tabular-nums', style: 'font-size: 0.8125rem;', textContent: dueLabel }),
        repaidCents > 0 && !isRepaid
          ? el('span', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: `${formatCents(repaidCents)} paid of ${formatCents(loan.amount_cents)}` })
          : null
      ),
      el('strong', {
        className: `tabular-nums ${isRepaid ? 'muted' : isLent ? 'text-positive' : 'text-negative'}`,
        style: 'font-size: 1.25rem; font-weight: 800;',
        textContent: isRepaid ? formatCents(loan.amount_cents) : formatCents(remainingCents),
      })
    );

    const noteBox = el(
      'div',
      { className: 'loan-detail-note' },
      el('div', { className: 'muted', style: 'font-size: 0.75rem; font-weight: 700; margin-bottom: 4px;', textContent: 'Description / Note' }),
      el('p', { style: 'margin: 0; font-size: 0.875rem; line-height: 1.45;', className: loan.note ? '' : 'muted', textContent: loan.note || 'No description added.' })
    );

    const paymentsBox = el('div', { className: 'form-stack', style: 'gap: 6px;' });

    const actionsRow = el('div', { className: 'modal-actions', style: 'justify-content: space-between;' });
    const leftBtns = el(
      'div',
      { className: 'row-actions' },
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: 'Edit',
        onClick: () => openLoanModal(ctx, loan),
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-danger-ghost btn-sm',
        textContent: 'Remove',
        onClick: () => {
          confirmDialog({
            title: 'Remove Loan?',
            message: `Remove "${loan.counterparty_name}" (${formatCents(loan.amount_cents)}) from your loans list?`,
            confirmLabel: 'Remove Loan',
            confirmBusyLabel: 'Removing...',
            onCancel: () => openLoanDetailModal(loan, ctx),
            onConfirm: async () => {
              await window.LedgerApi.deleteLoan(loan.id);
              announce('Loan removed', 'info');
              await ctx.refreshAll();
            },
          });
        },
      })
    );
    actionsRow.appendChild(leftBtns);

    if (!isRepaid) {
      actionsRow.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          textContent: repaidCents > 0 ? 'Add payment' : 'Mark repaid',
          onClick: () => openPaymentModal(loan, ctx),
        })
      );
    }

    const modalBody = el('div', { className: 'form-stack' }, summaryCard, noteBox, paymentsBox, actionsRow);
    openDialog(title, modalBody);

    if (repaidCents > 0 || isRepaid) {
      try {
        const res = await window.LedgerApi.getLoanRepayments(loan.id);
        const reps = res?.repayments || [];
        if (reps.length > 0) {
          paymentsBox.replaceChildren(
            el('div', { className: 'muted', style: 'font-size: 0.75rem; font-weight: 700;', textContent: `Payments (${reps.length})` }),
            ...reps.map((r) =>
              el(
                'div',
                { className: 'sub-tile' },
                el('span', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: `${formatShortDate(r.repaid_at, true)}${r.note ? ` · ${r.note}` : ''}` }),
                el('span', { className: 'tabular-nums text-positive', style: 'font-weight: 700; font-size: 0.8125rem;', textContent: formatCents(r.amount_cents) })
              )
            )
          );
        }
      } catch {
        // Ignore non-critical repayment history load failures inside detail dialog
      }
    }
  }

  function openLoanModal(ctx, existingLoan = null) {
    const isEdit = Boolean(existingLoan);
    const form = cloneTemplate('loan-form-tpl');
    const errorBox = form.querySelector('.alert-error');
    const lentLbl = form.querySelector('#loan-dir-lent-lbl');
    const borrowedLbl = form.querySelector('#loan-dir-borrowed-lbl');
    const lentRadio = lentLbl.querySelector('input');
    const borrowedRadio = borrowedLbl.querySelector('input');
    const friendInput = form.querySelector('#loan-friend-name');
    const amtInput = form.querySelector('#loan-amount');
    const dueInput = form.querySelector('#loan-due-date');
    const noteInput = form.querySelector('#loan-note');
    const submitBtn = form.querySelector('.modal-submit');

    form.querySelector('#loan-amt-label').textContent = `Amount (${getCurrencySymbol()})`;

    function syncRadios() {
      lentLbl.classList.toggle('active', lentRadio.checked);
      borrowedLbl.classList.toggle('active', borrowedRadio.checked);
    }
    lentRadio.addEventListener('change', syncRadios);
    borrowedRadio.addEventListener('change', syncRadios);

    if (isEdit) {
      borrowedRadio.checked = existingLoan.direction === 'borrowed';
      lentRadio.checked = !borrowedRadio.checked;
      syncRadios();
      friendInput.value = existingLoan.counterparty_name;
      amtInput.value = (Number(existingLoan.amount_cents) / 100).toFixed(2);
      dueInput.value = existingLoan.due_date;
      noteInput.value = existingLoan.note || '';
      submitBtn.textContent = 'Update Loan';
    } else {
      dueInput.value = getTodayDate();
    }

    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const friend = friendInput.value.trim();
      if (!friend) return setFormError(errorBox, "Friend's name is required.");
      const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
      if (!Number.isInteger(cents) || cents <= 0) return setFormError(errorBox, `Enter a valid amount greater than ${formatCents(0)}.`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dueInput.value)) return setFormError(errorBox, 'Please choose a valid due date.');

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        const payload = {
          direction: borrowedRadio.checked ? 'borrowed' : 'lent',
          counterparty_name: friend,
          amount_cents: cents,
          due_date: dueInput.value,
          note: noteInput.value.trim(),
        };
        if (isEdit) await window.LedgerApi.updateLoan(existingLoan.id, payload);
        else await window.LedgerApi.createLoan(payload);
        closeDialog();
        announce(isEdit ? 'Loan updated' : 'Loan logged', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save loan.');
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Update Loan' : 'Save Loan';
      }
    });

    openDialog(isEdit ? 'Edit Loan' : 'Log Loan', form);
  }

  function buildPaymentFormDom() {
    if (document.getElementById('loan-payment-tpl')) {
      return cloneTemplate('loan-payment-tpl');
    }
    return el(
      'form',
      { className: 'form-stack', noValidate: true },
      el('div', { className: 'alert alert-error hidden', role: 'alert' }),
      el('p', { className: 'muted tabular-nums', id: 'loan-pay-remaining', style: 'margin: 0; font-size: 0.8125rem;' }),
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: 'loan-pay-amount', id: 'loan-pay-amt-label', textContent: 'Payment Amount' }),
        el('input', { id: 'loan-pay-amount', type: 'text', className: 'tabular-nums', placeholder: '0.00', required: true, inputMode: 'decimal' })
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: 'loan-pay-note', textContent: 'Note (Optional)' }),
        el('input', { id: 'loan-pay-note', type: 'text', placeholder: 'Optional note (e.g. Partial cash)', maxLength: 140 })
      ),
      el(
        'div',
        { className: 'modal-actions' },
        el('button', { type: 'button', className: 'btn btn-secondary modal-cancel', textContent: 'Cancel' }),
        el('button', { type: 'submit', className: 'btn btn-primary modal-submit', textContent: 'Record Payment' })
      ),
      el('div', { id: 'loan-pay-history', className: 'drawer-section' }, el('p', { className: 'muted', style: 'margin: 0; font-size: 0.75rem;', textContent: 'Loading payment history...' }))
    );
  }

  async function openPaymentModal(loan, ctx) {
    const remainingCents = Number(loan.remaining_cents ?? loan.amount_cents);
    const form = buildPaymentFormDom();
    const errorBox = form.querySelector('.alert-error');
    const amtInput = form.querySelector('#loan-pay-amount');
    const noteInput = form.querySelector('#loan-pay-note');
    const submitBtn = form.querySelector('.modal-submit');
    const historyBox = form.querySelector('#loan-pay-history');

    form.querySelector('#loan-pay-remaining').textContent = `Remaining balance: ${formatCents(remainingCents)} of ${formatCents(loan.amount_cents)}`;
    form.querySelector('#loan-pay-amt-label').textContent = `Payment Amount (${getCurrencySymbol()})`;
    amtInput.value = (remainingCents / 100).toFixed(2);
    form.querySelector('.modal-cancel').addEventListener('click', () => closeDialog());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const payCents = parseDollarsToCents(amtInput.value, { allowZero: false });
      if (!Number.isInteger(payCents) || payCents <= 0) return setFormError(errorBox, 'Enter a valid amount greater than 0.');
      if (payCents > remainingCents) return setFormError(errorBox, `Amount cannot exceed ${formatCents(remainingCents)} remaining.`);

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        await window.LedgerApi.repayLoan(loan.id, { amount_cents: payCents, note: noteInput.value.trim() });
        closeDialog();
        announce(payCents >= remainingCents ? 'Loan fully repaid' : 'Partial payment recorded', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not record payment.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Record Payment';
      }
    });

    openDialog(`Payment - ${loan.counterparty_name}`, form);

    try {
      const res = await window.LedgerApi.getLoanRepayments(loan.id);
      const reps = res?.repayments || [];
      if (reps.length === 0) {
        historyBox.replaceChildren(el('p', { className: 'muted', style: 'margin: 0; font-size: 0.75rem;', textContent: 'No partial payments recorded yet.' }));
      } else {
        historyBox.replaceChildren(
          el('p', { style: 'margin: 0 0 6px 0; font-size: 0.75rem; font-weight: 700;', textContent: `Previous Payments (${reps.length})` }),
          ...reps.map((r) =>
            el('div', { className: 'sub-tile' },
              el('span', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: `${formatShortDate(r.repaid_at, true)}${r.note ? ` · ${r.note}` : ''}` }),
              el('span', { className: 'tabular-nums text-positive', style: 'font-weight: 700; font-size: 0.8125rem;', textContent: formatCents(r.amount_cents) })
            )
          )
        );
      }
    } catch {
      historyBox.replaceChildren();
    }
  }

  async function loadLoansPage(ctx) {
    const { loans = [], summary = {} } = await window.LedgerApi.getLoans();
    allLoans = loans;

    const activeCount = summary.activeCount || 0;
    const overdueCount = summary.overdueCount || 0;
    const lentCents = summary.totalLentPendingCents || 0;
    const borrowedCents = summary.totalBorrowedPendingCents || 0;
    const netCents = lentCents - borrowedCents;

    document.getElementById('loans-active-kpi').textContent = String(activeCount);
    const overKpi = document.getElementById('loans-overdue-kpi');
    overKpi.textContent = String(overdueCount);
    overKpi.className = `kpi tabular-nums ${overdueCount > 0 ? 'text-negative' : ''}`.trim();
    document.getElementById('loans-overdue-sub').textContent = overdueCount > 0 ? 'Past due date' : 'All on schedule';

    const netKpi = document.getElementById('loans-net-kpi');
    netKpi.textContent = formatSignedCents(netCents);
    netKpi.className = `kpi tabular-nums ${netCents > 0 ? 'text-positive' : netCents < 0 ? 'text-negative' : ''}`.trim();

    const lentSub = document.getElementById('loans-lent-sub');
    lentSub.textContent = formatCents(lentCents);
    lentSub.className = `sub-tile-val tabular-nums ${lentCents > 0 ? 'text-positive' : ''}`.trim();

    const borSub = document.getElementById('loans-borrowed-sub');
    borSub.textContent = formatCents(borrowedCents);
    borSub.className = `sub-tile-val tabular-nums ${borrowedCents > 0 ? 'text-negative' : ''}`.trim();

    renderLoanRows(ctx);
  }

  function mount(panel, ctx) {
    panel.querySelector('#log-loan-btn').addEventListener('click', () => openLoanModal(ctx));
    panel.querySelector('#empty-log-loan-btn').addEventListener('click', () => openLoanModal(ctx));
    panel.querySelector('#loans-search-input').addEventListener('input', () => renderLoanRows(ctx));
    panel.querySelectorAll('[data-loan-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeFilter = btn.dataset.loanFilter;
        renderLoanRows(ctx);
      });
    });
  }

  window.LedgerViews.loans = { mount, refresh: loadLoansPage, openPaymentModal, openLoanDetailModal };
})();
