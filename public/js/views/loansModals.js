(function () {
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

  async function triggerRefresh(containerEl, ctx) {
    if (ctx && typeof ctx.refreshAll === 'function') {
      await ctx.refreshAll();
    } else {
      await window.LedgerViews.loans.render(containerEl, ctx);
    }
  }

  function openLogLoanDialog(containerEl, ctx, existingLoan = null) {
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
    const isEdit = Boolean(existingLoan);
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    const isInitiallyBorrowed = isEdit && existingLoan.direction === 'borrowed';
    const lentRadio = el('input', {
      type: 'radio',
      name: 'direction',
      value: 'lent',
      checked: !isInitiallyBorrowed,
      style: { position: 'absolute', opacity: '0', pointerEvents: 'none' },
    });
    const borrowedRadio = el('input', {
      type: 'radio',
      name: 'direction',
      value: 'borrowed',
      checked: isInitiallyBorrowed,
      style: { position: 'absolute', opacity: '0', pointerEvents: 'none' },
    });

    const toggleStyle = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      position: 'relative',
      cursor: 'pointer',
    };
    const lentLabel = el('label', { className: isInitiallyBorrowed ? 'tab-btn' : 'tab-btn active', style: toggleStyle }, lentRadio, 'I Lent');
    const borrowedLabel = el('label', { className: isInitiallyBorrowed ? 'tab-btn active' : 'tab-btn', style: toggleStyle }, borrowedRadio, 'I Borrowed');

    function syncDirectionRadios() {
      const isLent = lentRadio.checked;
      lentLabel.classList.toggle('active', isLent);
      borrowedLabel.classList.toggle('active', !isLent);
    }
    lentRadio.addEventListener('change', syncDirectionRadios);
    borrowedRadio.addEventListener('change', syncDirectionRadios);

    const directionToggle = el('div', { className: 'segmented tab-row' }, lentLabel, borrowedLabel);

    const friendInput = el('input', {
      id: 'loan-friend-name',
      name: 'counterparty_name',
      type: 'text',
      value: isEdit ? existingLoan.counterparty_name : '',
      placeholder: 'e.g. Jordan',
      required: true,
      maxLength: 80,
    });
    const amountInput = el('input', {
      id: 'loan-amount',
      name: 'amount',
      type: 'text',
      className: 'tabular-nums',
      value: isEdit ? (Number(existingLoan.amount_cents) / 100).toFixed(2) : '',
      placeholder: '0.00',
      required: true,
      inputmode: 'decimal',
    });
    const dueDateInput = el('input', {
      id: 'loan-due-date',
      name: 'due_date',
      type: 'date',
      value: isEdit ? existingLoan.due_date : getTodayDate(),
      required: true,
    });
    const noteInput = el('input', {
      id: 'loan-note',
      name: 'note',
      type: 'text',
      value: isEdit ? existingLoan.note || '' : '',
      placeholder: 'Optional note (e.g. Coffee & printing)',
      maxLength: 160,
    });

    const submitBtn = el('button', { className: 'btn btn-primary', type: 'submit', textContent: isEdit ? 'Update Loan' : 'Save Loan' });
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

          const direction = borrowedRadio.checked ? 'borrowed' : 'lent';
          const counterpartyName = friendInput.value.trim();
          if (!counterpartyName) {
            setFormError(errorBox, "Friend's name is required.");
            friendInput.focus();
            return;
          }

          const amountCents = parseAmountInput(amountInput.value);
          if (amountCents === null) {
            setFormError(errorBox, `Enter a valid amount greater than ${formatCents(0)}.`);
            amountInput.focus();
            return;
          }

          const dueDate = dueDateInput.value;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
            setFormError(errorBox, 'Please choose a valid due date.');
            dueDateInput.focus();
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Saving...';
          try {
            const payload = {
              direction,
              counterparty_name: counterpartyName,
              amount_cents: amountCents,
              due_date: dueDate,
              note: noteInput.value.trim(),
            };
            if (isEdit) {
              await window.LedgerApi.updateLoan(existingLoan.id, payload);
            } else {
              await window.LedgerApi.createLoan(payload);
            }
            closeDialog();
            announce(isEdit ? 'Loan updated' : 'Loan logged', 'success');
            await triggerRefresh(containerEl, ctx);
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not save loan.');
            submitBtn.disabled = false;
            submitBtn.textContent = isEdit ? 'Update Loan' : 'Save Loan';
          }
        },
      },
      errorBox,
      el('div', { className: 'field' }, el('label', { textContent: 'Type' }), directionToggle),
      makeField("Friend's Name", friendInput),
      el(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '12px',
          },
        },
        makeField(`Amount (${getCurrencySymbol()})`, amountInput),
        makeField('Due Date', dueDateInput)
      ),
      makeField('Note (Optional)', noteInput),
      el('div', { className: 'modal-actions' }, cancelBtn, submitBtn)
    );

    openDialog(isEdit ? 'Edit Loan' : 'Log Loan', form);
    friendInput.focus();
  }

  async function openLoanPaymentDialog(loan, containerEl, ctx) {
    const {
      el,
      makeField,
      setFormError,
      formatCents,
      formatShortDate,
      getCurrencySymbol,
      parseDollarsToCents,
      openDialog,
      closeDialog,
      announce,
    } = window.LedgerUtils;

    const remainingCents = Number(
      loan.remaining_cents !== undefined ? loan.remaining_cents : loan.amount_cents
    );
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const amtInput = el('input', {
      id: 'loan-pay-amount',
      type: 'text',
      className: 'tabular-nums',
      value: (remainingCents / 100).toFixed(2),
      placeholder: '0.00',
      required: true,
      inputmode: 'decimal',
    });
    const noteInput = el('input', {
      id: 'loan-pay-note',
      type: 'text',
      placeholder: 'Optional note (e.g. Partial cash)',
      maxLength: 140,
    });
    const submitBtn = el('button', { className: 'btn btn-primary', type: 'submit', textContent: 'Record Payment' });
    const cancelBtn = el('button', {
      className: 'btn btn-secondary',
      type: 'button',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });

    const historyBox = el(
      'div',
      { style: { borderTop: '1px solid var(--border-hairline)', paddingTop: '10px' } },
      el('p', { className: 'muted', style: { margin: '0', fontSize: '0.75rem' }, textContent: 'Loading payment history...' })
    );

    const form = el(
      'form',
      {
        className: 'form-stack',
        onSubmit: async (event) => {
          event.preventDefault();
          setFormError(errorBox, '');
          const payCents = parseDollarsToCents(amtInput.value.trim(), { allowZero: false });
          if (!Number.isInteger(payCents) || payCents <= 0) {
            setFormError(errorBox, 'Enter a valid amount greater than 0.');
            amtInput.focus();
            return;
          }
          if (payCents > remainingCents) {
            setFormError(errorBox, `Amount cannot exceed ${formatCents(remainingCents)} remaining.`);
            amtInput.focus();
            return;
          }
          submitBtn.disabled = true;
          submitBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.repayLoan(loan.id, {
              amount_cents: payCents,
              note: noteInput.value.trim(),
            });
            closeDialog();
            announce(payCents >= remainingCents ? 'Loan fully repaid' : 'Partial payment recorded', 'success');
            await triggerRefresh(containerEl, ctx);
          } catch (err) {
            setFormError(errorBox, err.message || 'Could not record payment.');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Record Payment';
          }
        },
      },
      errorBox,
      el('p', {
        className: 'muted tabular-nums',
        style: { margin: '0', fontSize: '0.8125rem' },
        textContent: `Remaining balance: ${formatCents(remainingCents)} of ${formatCents(loan.amount_cents)}`,
      }),
      makeField(`Payment Amount (${getCurrencySymbol()})`, amtInput),
      makeField('Note (Optional)', noteInput),
      el('div', { className: 'modal-actions' }, cancelBtn, submitBtn),
      historyBox
    );

    openDialog(`Payment - ${loan.counterparty_name}`, form);
    amtInput.focus();

    try {
      const res = await window.LedgerApi.getLoanRepayments(loan.id);
      const reps = res?.repayments || [];
      if (reps.length === 0) {
        historyBox.replaceChildren(
          el('p', { className: 'muted', style: { margin: '0', fontSize: '0.75rem' }, textContent: 'No partial payments recorded yet.' })
        );
      } else {
        historyBox.replaceChildren(
          el('p', { style: { margin: '0 0 6px 0', fontSize: '0.75rem', fontWeight: '700' }, textContent: `Previous Payments (${reps.length})` }),
          ...reps.map((r) =>
            el(
              'div',
              { className: 'sub-tile', style: { marginTop: '6px' } },
              el('span', { className: 'muted tabular-nums', style: { fontSize: '0.75rem' }, textContent: `${formatShortDate(r.repaid_at, true)}${r.note ? ` · ${r.note}` : ''}` }),
              el('span', { className: 'tabular-nums text-positive', style: { fontWeight: '700', fontSize: '0.8125rem' }, textContent: formatCents(r.amount_cents) })
            )
          )
        );
      }
    } catch {
      historyBox.replaceChildren();
    }
  }

  window.LedgerLoansModals = {
    openLogLoanDialog,
    openLoanPaymentDialog,
  };
})();
