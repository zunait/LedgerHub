(function () {
  function openChangePasswordDialog() {
    const { el, makeField, setFormError, openDialog, closeDialog, announce } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const curInput = el('input', { id: 'pw-current', type: 'password', autocomplete: 'current-password', required: true });
    const nextInput = el('input', { id: 'pw-next', type: 'password', autocomplete: 'new-password', minLength: 8, required: true });
    const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Update Password' });

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      makeField('Current Password', curInput),
      makeField('New Password (min 8 chars)', nextInput),
      submitBtn
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      if (!curInput.value || nextInput.value.length < 8) {
        setFormError(errorBox, 'Enter your current password and a new password of at least 8 characters.');
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Updating...';
      try {
        await window.LedgerApi.changePassword({
          current_password: curInput.value,
          new_password: nextInput.value,
        });
        closeDialog();
        announce('Password updated.', 'success');
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not update password.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Update Password';
      }
    });

    openDialog('Change Password', form);
    curInput.focus();
  }

  function openVerifyEmailDialog(containerEl, ctx) {
    const { el, makeField, setFormError, openDialog, closeDialog, announce } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const statusBox = el('div', { className: 'alert alert-success hidden', role: 'status' });
    const tokenInput = el('input', {
      id: 'verify-email-token',
      type: 'text',
      placeholder: 'Paste verification token',
      required: true,
    });
    const reqBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Send Verification Token',
      onClick: async () => {
        setFormError(errorBox, '');
        statusBox.classList.add('hidden');
        reqBtn.disabled = true;
        try {
          const res = await window.LedgerApi.requestEmailVerification();
          statusBox.textContent = res.message || 'Verification token queued.';
          statusBox.classList.remove('hidden');
        } catch (err) {
          setFormError(errorBox, err.message || 'Could not request token.');
        } finally {
          reqBtn.disabled = false;
        }
      },
    });
    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-block',
      textContent: 'Confirm Email',
    });
    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      statusBox,
      el('div', { style: { display: 'flex' } }, reqBtn),
      makeField('Verification Token', tokenInput),
      submitBtn
    );
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      setFormError(errorBox, '');
      if (!tokenInput.value.trim()) {
        setFormError(errorBox, 'Enter your verification token.');
        return;
      }
      submitBtn.disabled = true;
      try {
        await window.LedgerApi.confirmEmailVerification(tokenInput.value.trim());
        if (ctx?.user) ctx.user.email_verified = true;
        closeDialog();
        announce('Email verified!', 'success');
        await window.LedgerViews.more.render(containerEl, ctx);
      } catch (err) {
        setFormError(errorBox, err.message || 'Invalid or expired token.');
        submitBtn.disabled = false;
      }
    });
    openDialog('Verify Email', form);
  }

  function openSecuritySessionsDialog(sessionsList, auditLogs, containerEl, ctx) {
    const { el, openDialog, closeDialog, announce } = window.LedgerUtils;
    const body = el('div', { className: 'col-stack' });

    const sessSection = el(
      'div',
      { className: 'col-stack-sm' },
      el('strong', { style: { fontSize: '0.875rem' }, textContent: 'Active Sessions' }),
      sessionsList.length === 0
        ? el('p', { className: 'muted', style: { margin: '0', fontSize: '0.8125rem' }, textContent: 'No active sessions recorded.' })
        : el(
            'div',
            { className: 'ledger-divide' },
            ...sessionsList.map((sess) => {
              const revokeBtn = !sess.is_current
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-danger-ghost btn-sm',
                    textContent: 'Revoke',
                    onClick: async () => {
                      revokeBtn.disabled = true;
                      try {
                        await window.LedgerApi.revokeSession(sess.session_ref);
                        announce('Session signed out.', 'info');
                        await window.LedgerViews.more.render(containerEl, ctx);
                        closeDialog();
                      } catch (err) {
                        announce(err.message || 'Could not revoke session.', 'error');
                        revokeBtn.disabled = false;
                      }
                    },
                  })
                : el('span', { className: 'badge badge-confirmed', textContent: 'Current' });

              return el(
                'div',
                { className: 'sub-tile', style: { padding: '10px 0' } },
                el(
                  'div',
                  { style: { minWidth: '0' } },
                  el('strong', { style: { fontSize: '0.8125rem' }, textContent: (sess.user_agent || 'Browser').slice(0, 50) }),
                  el('div', { className: 'muted tabular-nums', style: { fontSize: '0.75rem' }, textContent: `${sess.ip_address} · ${sess.last_seen_at}` })
                ),
                revokeBtn
              );
            })
          )
    );

    const auditSection = el(
      'details',
      { style: { borderTop: '1px solid var(--border-hairline)', paddingTop: '10px' } },
      el('summary', { style: { cursor: 'pointer', fontWeight: '600', fontSize: '0.8125rem', color: 'var(--text-secondary)' }, textContent: `Recent Ledger Audit Trail (${auditLogs.length})` }),
      auditLogs.length === 0
        ? el('p', { className: 'muted', style: { margin: '8px 0 0 0', fontSize: '0.75rem' }, textContent: 'No audit entries yet.' })
        : el(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' } },
            ...auditLogs.map((log) =>
              el(
                'div',
                { className: 'sub-tile', style: { fontSize: '0.75rem', padding: '6px 10px' } },
                el('span', { style: { fontWeight: '600' }, textContent: `${log.action} · ${log.entity_type} #${log.entity_id}` }),
                el('span', { className: 'muted tabular-nums', textContent: log.created_at })
              )
            )
          )
    );

    body.append(sessSection, auditSection);
    openDialog('Security, Sessions & Audit Log', body);
  }

  function openGoalDialog(containerEl, ctx, existingGoal = null) {
    const {
      el,
      makeField,
      setFormError,
      getCurrencySymbol,
      parseDollarsToCents,
      openDialog,
      closeDialog,
      announce,
    } = window.LedgerUtils;
    const isEdit = Boolean(existingGoal);

    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const titleInput = el('input', {
      id: 'new-goal-title',
      type: 'text',
      value: isEdit ? existingGoal.title : '',
      placeholder: 'e.g. Laptop Savings Goal',
      required: true,
      maxLength: 80,
    });
    const targetInput = el('input', {
      id: 'new-goal-target',
      type: 'text',
      className: 'tabular-nums',
      value: isEdit ? (Number(existingGoal.target_cents) / 100).toFixed(2) : '',
      placeholder: '50000.00',
      inputmode: 'decimal',
      required: true,
    });

    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });
    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary',
      textContent: isEdit ? 'Update Goal' : 'Create Goal',
    });

    const actions = el('div', { className: 'modal-actions' }, cancelBtn, submitBtn);

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      makeField('Goal Name', titleInput),
      makeField(`Target Amount (${getCurrencySymbol()})`, targetInput),
      actions
    );

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      setFormError(errorBox, '');

      const title = titleInput.value.trim();
      if (!title) {
        setFormError(errorBox, 'Please enter a goal name.');
        titleInput.focus();
        return;
      }

      const targetCents = parseDollarsToCents(targetInput.value, { allowZero: false });
      if (!Number.isInteger(targetCents) || targetCents <= 0) {
        setFormError(errorBox, 'Enter a valid target amount greater than 0.');
        targetInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving...';
      try {
        if (isEdit) {
          await window.LedgerApi.updateGoal(existingGoal.id, { title, target_cents: targetCents });
        } else {
          await window.LedgerApi.createGoal({ title, target_cents: targetCents });
        }
        closeDialog();
        announce(isEdit ? `Goal "${title}" updated` : `Goal "${title}" created`, 'success');
        if (ctx && typeof ctx.refreshAll === 'function') {
          await ctx.refreshAll();
        } else {
          await window.LedgerViews.more.render(containerEl, ctx);
        }
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not save goal.');
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Update Goal' : 'Create Goal';
      }
    });

    openDialog(isEdit ? 'Edit Savings Goal' : 'New Savings Goal', form);
    titleInput.focus();
  }

  window.LedgerMoreModals = {
    openChangePasswordDialog,
    openVerifyEmailDialog,
    openSecuritySessionsDialog,
    openGoalDialog,
  };
})();
