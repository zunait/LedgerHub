(function () {
  async function openNotificationsModal(ctx) {
    const { el, formatCents, announce, openDialog, closeDialog, updatePendingBadge } = window.LedgerUtils;
    const container = el('div', { className: 'form-stack' }, el('p', { className: 'muted', textContent: 'Loading alerts...' }));
    openDialog('Notifications', container);

    try {
      const data = await window.LedgerApi.getNotifications(ctx.state.selectedMonth);
      const items = Array.isArray(data?.notifications) ? data.notifications : [];
      updatePendingBadge(items.length);

      if (items.length === 0) {
        container.replaceChildren(
          el(
            'div',
            { className: 'empty-state', style: { padding: '24px 12px' } },
            el('p', { style: { margin: '0 0 4px 0', fontWeight: '700' }, textContent: 'All caught up!' }),
            el('p', { className: 'muted', style: { margin: '0', fontSize: '13px' }, textContent: 'No budget warnings, overdue loans, or pending actions right now.' })
          )
        );
        return;
      }

      const clearAllBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: 'Dismiss All',
        onClick: async () => {
          clearAllBtn.disabled = true;
          await window.LedgerApi.clearNotifications(items.map((x) => x.key));
          updatePendingBadge(0);
          closeDialog();
          announce('All notifications dismissed.', 'info');
        },
      });

      const rows = items.map((n) => {
        const badgeCls =
          n.severity === 'danger' ? 'badge-rejected' : n.severity === 'warning' ? 'badge-pending' : 'badge-confirmed';

        const actionBtns = [];
        if (n.type === 'recurring') {
          const logBtn = el('button', {
            type: 'button',
            className: 'chip-btn main',
            textContent: 'Log Now',
            onClick: async () => {
              logBtn.disabled = true;
              await window.LedgerApi.logRecurring(n.recurringId, n.month);
              announce(`Logged "${n.title}"`, 'success');
              await openNotificationsModal(ctx);
              await ctx.refreshAll();
            },
          });
          actionBtns.push(logBtn);
        } else {
          actionBtns.push(
            el('button', {
              type: 'button',
              className: 'chip-btn main',
              textContent: 'Open',
              onClick: async () => {
                if (n.groupId) ctx.state.selectedGroupId = n.groupId;
                closeDialog();
                await ctx.navigate(n.view || 'overview');
              },
            })
          );
        }

        const dismissBtn = el('button', {
          type: 'button',
          className: 'chip-btn',
          textContent: 'Dismiss',
          onClick: async () => {
            dismissBtn.disabled = true;
            await window.LedgerApi.dismissNotification(n.key);
            await openNotificationsModal(ctx);
          },
        });
        actionBtns.push(dismissBtn);

        return el(
          'div',
          { className: 'sub-tile', style: { flexDirection: 'column', alignItems: 'stretch', gap: '8px', padding: '12px' } },
          el(
            'div',
            { className: 'row-between' },
            el('strong', { style: { fontSize: '13.5px' }, textContent: n.title }),
            n.amount_cents ? el('span', { className: `badge ${badgeCls} tabular-nums`, textContent: formatCents(n.amount_cents) }) : null
          ),
          el('div', { className: 'muted', style: { fontSize: '12px' }, textContent: n.detail }),
          el('div', { className: 'row-wrap' }, ...actionBtns)
        );
      });

      container.replaceChildren(
        el(
          'div',
          { className: 'row-between' },
          el('span', { className: 'muted', style: { fontSize: '12.5px' }, textContent: `${items.length} active ${items.length === 1 ? 'alert' : 'alerts'}` }),
          clearAllBtn
        ),
        ...rows
      );
    } catch (err) {
      container.replaceChildren(el('div', { className: 'alert alert-error', textContent: err.message || 'Could not load notifications.' }));
    }
  }

  function openForgotPasswordDialog() {
    const { el, makeField, setFormError, announce, openDialog, closeDialog } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const statusBox = el('div', { className: 'alert alert-success hidden', role: 'status' });
    const emailInput = el('input', {
      id: 'fp-email',
      type: 'email',
      required: true,
      placeholder: 'alex.rivera@university.edu',
    });
    const tokenInput = el('input', {
      id: 'fp-token',
      type: 'text',
      placeholder: 'Paste reset token from your email',
    });
    const newPwInput = el('input', {
      id: 'fp-new-pw',
      type: 'password',
      minLength: 8,
      placeholder: 'Minimum 8 characters',
    });

    const requestBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Request Reset Token',
      onClick: async () => {
        setFormError(errorBox, '');
        statusBox.classList.add('hidden');
        if (!emailInput.value.trim()) {
          setFormError(errorBox, 'Enter your account email first.');
          return;
        }
        requestBtn.disabled = true;
        try {
          const res = await window.LedgerApi.forgotPassword(emailInput.value.trim());
          statusBox.textContent = res.message || 'Reset instructions queued.';
          statusBox.classList.remove('hidden');
        } catch (err) {
          setFormError(errorBox, err.message || 'Request failed.');
        } finally {
          requestBtn.disabled = false;
        }
      },
    });

    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-block',
      textContent: 'Reset Password',
    });

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      statusBox,
      makeField('Account Email', emailInput),
      el('div', { style: { display: 'flex', justifyContent: 'flex-start' } }, requestBtn),
      makeField('Reset Token', tokenInput),
      makeField('New Password', newPwInput),
      submitBtn
    );

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      setFormError(errorBox, '');
      if (!tokenInput.value.trim() || newPwInput.value.length < 8) {
        setFormError(errorBox, 'Enter your reset token and a new password (min 8 chars).');
        return;
      }
      submitBtn.disabled = true;
      try {
        await window.LedgerApi.resetPassword({
          token: tokenInput.value.trim(),
          new_password: newPwInput.value,
        });
        closeDialog();
        announce('Password reset! Log in with your new password.', 'success');
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not reset password.');
        submitBtn.disabled = false;
      }
    });

    openDialog('Recover Password', form);
    emailInput.focus();
  }

  window.LedgerAccountModals = {
    openNotificationsModal,
    openForgotPasswordDialog,
  };
})();
