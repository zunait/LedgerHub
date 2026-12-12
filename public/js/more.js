(function () {
  window.LedgerViews = window.LedgerViews || {};
  const {
    el,
    cloneTemplate,
    setFormError,
    formatCents,
    parseDollarsToCents,
    getCurrencySymbol,
    setTimeZone,
    getTimeZone,
    populateMonthSelect,
    openDialog,
    closeDialog,
    confirmDialog,
    announce,
  } = window.LedgerUtils;

  const COMMON_TIMEZONES = [
    'Asia/Dhaka',
    'UTC',
    'Asia/Kolkata',
    'Asia/Karachi',
    'Asia/Singapore',
    'Asia/Dubai',
    'Europe/London',
    'America/New_York',
    'America/Los_Angeles',
  ];

  let latestSessions = [];
  let latestAuditLogs = [];

  function openChangePasswordModal() {
    const form = cloneTemplate('change-pw-tpl');
    const errorBox = form.querySelector('.alert-error');
    const curInput = form.querySelector('#pw-current');
    const nextInput = form.querySelector('#pw-next');
    const submitBtn = form.querySelector('button[type="submit"]');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      if (!curInput.value || nextInput.value.length < 8) {
        return setFormError(errorBox, 'Enter your current password and a new password of at least 8 characters.');
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Updating...';
      try {
        await window.LedgerApi.changePassword({ current_password: curInput.value, new_password: nextInput.value });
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

  function openVerifyEmailModal(ctx) {
    const form = cloneTemplate('verify-email-tpl');
    const errorBox = form.querySelector('.alert-error');
    const statusBox = form.querySelector('.alert-success');
    const reqBtn = form.querySelector('#req-verify-btn');
    const tokenInput = form.querySelector('#verify-email-token');
    const submitBtn = form.querySelector('button[type="submit"]');

    reqBtn.addEventListener('click', async () => {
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
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      if (!tokenInput.value.trim()) return setFormError(errorBox, 'Enter your verification token.');
      submitBtn.disabled = true;
      try {
        await window.LedgerApi.confirmEmailVerification(tokenInput.value.trim());
        ctx.user.email_verified = true;
        closeDialog();
        announce('Email verified!', 'success');
        await ctx.refreshAll();
      } catch (err) {
        setFormError(errorBox, err.message || 'Invalid or expired token.');
        submitBtn.disabled = false;
      }
    });

    openDialog('Verify Email', form);
  }

  async function openSecurityModal(ctx) {
    const body = el('div', { className: 'form-stack' }, el('p', { className: 'muted', textContent: 'Loading active sessions & audit trail...' }));
    openDialog('Security, Sessions & Audit Log', body);

    if (latestSessions.length === 0 && latestAuditLogs.length === 0) {
      const [sessRes, auditRes] = await Promise.all([
        window.LedgerApi.getSessions().catch(() => ({ sessions: [] })),
        window.LedgerApi.getAuditLogs(15).catch(() => ({ logs: [] })),
      ]);
      latestSessions = Array.isArray(sessRes?.sessions) ? sessRes.sessions : [];
      latestAuditLogs = Array.isArray(auditRes?.logs) ? auditRes.logs : [];
      const secBtn = document.getElementById('more-security-btn');
      if (secBtn) secBtn.textContent = `Security & Sessions (${latestSessions.length})`;
    }

    const sessSection = el(
      'div',
      { className: 'form-stack', style: 'gap: 8px;' },
      el('strong', { style: 'font-size: 0.875rem;', textContent: 'Active Sessions' }),
      latestSessions.length === 0
        ? el('p', { className: 'muted', style: 'margin: 0; font-size: 0.8125rem;', textContent: 'No active sessions recorded.' })
        : el(
            'div',
            { className: 'ledger-divide' },
            ...latestSessions.map((sess) => {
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
                        await ctx.refreshAll();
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
                { className: 'sub-tile', style: 'padding: 10px 0;' },
                el('div', {}, el('strong', { style: 'font-size: 0.8125rem;', textContent: (sess.user_agent || 'Browser').slice(0, 50) }), el('div', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: `${sess.ip_address} · ${sess.last_seen_at}` })),
                revokeBtn
              );
            })
          )
    );

    const auditSection = el(
      'details',
      { className: 'drawer-section' },
      el('summary', { className: 'drawer-summary', textContent: `Recent Ledger Audit Trail (${latestAuditLogs.length})` }),
      latestAuditLogs.length === 0
        ? el('p', { className: 'muted', style: 'margin: 8px 0 0 0; font-size: 0.75rem;', textContent: 'No audit entries yet.' })
        : el(
            'div',
            { className: 'form-stack', style: 'gap: 6px; margin-top: 8px;' },
            ...latestAuditLogs.map((log) =>
              el('div', { className: 'sub-tile', style: 'font-size: 0.75rem; padding: 6px 10px;' }, el('span', { style: 'font-weight: 600;', textContent: `${log.action} · ${log.entity_type} #${log.entity_id}` }), el('span', { className: 'muted tabular-nums', textContent: log.created_at }))
            )
          )
    );

    body.replaceChildren(sessSection, auditSection);
  }

  function openGoalModal(ctx, existingGoal = null) {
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
      if (!Number.isInteger(targetCents) || targetCents <= 0) return setFormError(errorBox, 'Enter a valid target amount greater than 0.');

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
    titleInput.focus();
  }

  async function loadMorePage(ctx) {
    const month = ctx.state.selectedMonth;
    const user = ctx.user || {};

    // Populate Account Card
    document.getElementById('more-avatar').textContent = (user.name || 'S').trim().charAt(0).toUpperCase() || 'S';
    document.getElementById('more-name').textContent = user.name || 'Student';
    const verifiedBadge = document.getElementById('more-verified-badge');
    verifiedBadge.className = `badge ${user.email_verified ? 'badge-confirmed' : 'badge-neutral'}`;
    verifiedBadge.textContent = user.email_verified ? 'Verified' : 'Unverified';
    document.getElementById('more-email').textContent = user.email || '';
    document.getElementById('more-verify-btn').classList.toggle('hidden', Boolean(user.email_verified));

    // Populate Preferences Card
    populateMonthSelect(document.getElementById('more-month-select'), month);

    const tzSelect = document.getElementById('timezone-select');
    const activeTz = user.timezone || getTimeZone() || 'UTC';
    if (tzSelect.options.length === 0) {
      const tzOptions = COMMON_TIMEZONES.includes(activeTz) ? COMMON_TIMEZONES : [activeTz, ...COMMON_TIMEZONES];
      tzOptions.forEach((tz) => tzSelect.appendChild(el('option', { value: tz, textContent: tz })));
    }
    tzSelect.value = activeTz;

    const csvLink = document.getElementById('more-export-csv');
    csvLink.href = window.LedgerApi.getExportCsvUrl(month);
    csvLink.download = `ledgerhub-expenses-${month}.csv`;
    csvLink.textContent = `Export ${month} CSV`;

    // Only admins see Demo & Reset Tools
    document.getElementById('demo-tools-drawer').classList.toggle('hidden', !user.is_admin);

    // Fetch Goals immediately; fetch Sessions/Audit in background so page stays snappy.
    const goalsRes = await window.LedgerApi.getGoals(month).catch(() => ({ goals: [], savedThisMonthCents: 0 }));
    Promise.all([
      window.LedgerApi.getSessions().catch(() => ({ sessions: [] })),
      window.LedgerApi.getAuditLogs(15).catch(() => ({ logs: [] })),
    ]).then(([sessRes, auditRes]) => {
      latestSessions = Array.isArray(sessRes?.sessions) ? sessRes.sessions : [];
      latestAuditLogs = Array.isArray(auditRes?.logs) ? auditRes.logs : [];
      const secBtn = document.getElementById('more-security-btn');
      if (secBtn) secBtn.textContent = `Security & Sessions (${latestSessions.length})`;
    });

    const goals = Array.isArray(goalsRes?.goals) ? goalsRes.goals : [];
    const deposits = Array.isArray(goalsRes?.recentContributions) ? goalsRes.recentContributions : [];
    document.getElementById('goals-saved-sub').textContent = `${formatCents(goalsRes?.savedThisMonthCents || 0)} set aside in ${month}`;
    document.getElementById('new-goal-btn').classList.toggle('hidden', goals.length === 0);
    document.getElementById('goals-empty').classList.toggle('hidden', goals.length > 0);

    const goalsList = document.getElementById('goals-list');
    goalsList.classList.toggle('hidden', goals.length === 0);
    goalsList.replaceChildren(
      ...goals.map((goal) => {
        const row = cloneTemplate('goal-row-tpl');
        row.querySelector('.goal-title').textContent = goal.title;
        const badge = row.querySelector('.goal-pct-badge');
        badge.className = `badge ${goal.achieved ? 'badge-confirmed' : 'badge-neutral'} tabular-nums goal-pct-badge`;
        badge.textContent = goal.achieved ? 'Achieved!' : `${goal.percent}%`;
        row.querySelector('.goal-sub').textContent = `${formatCents(goal.saved_cents)} saved of ${formatCents(goal.target_cents)}`;
        row.querySelector('.goal-fill').style.width = `${goal.percent}%`;

        row.querySelector('.goal-save-btn').addEventListener('click', () => window.LedgerQuickAdd?.open('goal', ctx, goal.id));
        row.querySelector('.goal-edit-btn').addEventListener('click', () => openGoalModal(ctx, goal));

        const delBtn = row.querySelector('.goal-del-btn');
        delBtn.addEventListener('click', () => {
          confirmDialog({
            title: 'Delete Savings Goal?',
            message: `Delete "${goal.title}" and its saved progress (${formatCents(goal.saved_cents)})?`,
            confirmLabel: 'Delete Goal',
            onConfirm: async () => {
              await window.LedgerApi.deleteGoal(goal.id);
              announce(`Deleted goal "${goal.title}"`, 'info');
              await ctx.refreshAll();
            },
          });
        });
        return row;
      })
    );

    const depSection = document.getElementById('deposits-section');
    depSection.classList.toggle('hidden', deposits.length === 0);
    document.getElementById('deposits-title').textContent = `Deposits in ${month}`;
    document.getElementById('deposits-list').replaceChildren(
      ...deposits.map((dep) => {
        const undoBtn = el('button', {
          type: 'button',
          className: 'btn btn-danger-ghost btn-sm',
          textContent: 'Undo',
          onClick: () => {
            confirmDialog({
              title: 'Undo Deposit?',
              message: `Undo the ${formatCents(dep.amount_cents)} deposit for "${dep.goal_title || 'Goal Deposit'}"?`,
              confirmLabel: 'Undo Deposit',
              confirmBusyLabel: 'Undoing...',
              onConfirm: async () => {
                await window.LedgerApi.deleteGoalContribution(dep.id);
                announce('Deposit undone.', 'info');
                await ctx.refreshAll();
              },
            });
          },
        });
        return el(
          'div',
          { className: 'sub-tile' },
          el('div', {}, el('strong', { style: 'font-size: 13px;', textContent: dep.goal_title || 'Goal Deposit' }), el('div', { className: 'muted tabular-nums', style: 'font-size: 11.5px;', textContent: `${dep.contributed_date}${dep.note ? ` · ${dep.note}` : ''}` })),
          el('div', { className: 'row-actions' }, el('span', { className: 'tabular-nums text-positive', style: 'font-weight: 700;', textContent: `+${formatCents(dep.amount_cents)}` }), undoBtn)
        );
      })
    );
  }

  function mount(panel, ctx) {
    panel.querySelector('#logout-btn').addEventListener('click', () => ctx.logout());
    panel.querySelector('#more-pw-btn').addEventListener('click', openChangePasswordModal);
    panel.querySelector('#more-verify-btn').addEventListener('click', () => openVerifyEmailModal(ctx));
    panel.querySelector('#more-security-btn').addEventListener('click', () => openSecurityModal(ctx));
    panel.querySelector('#new-goal-btn').addEventListener('click', () => openGoalModal(ctx));
    panel.querySelector('#empty-new-goal-btn').addEventListener('click', () => openGoalModal(ctx));

    panel.querySelector('#more-month-select').addEventListener('change', async (e) => {
      if (!/^\d{4}-\d{2}$/.test(e.target.value)) return;
      ctx.state.selectedMonth = e.target.value;
      await ctx.refreshAll();
      announce(`Active month set to ${e.target.value}`, 'info');
    });

    panel.querySelector('#timezone-select').addEventListener('change', async (e) => {
      try {
        const res = await window.LedgerApi.updateTimezone(e.target.value);
        ctx.user.timezone = res.user.timezone;
        setTimeZone(res.user.timezone);
        announce(`Timezone set to ${res.user.timezone}`, 'info');
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not update timezone.', 'error');
      }
    });

    panel.querySelector('#load-demo-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Loading...';
      try {
        await window.LedgerApi.seedDemoData(ctx.state.selectedMonth);
        announce('Student demo data loaded!', 'success');
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not load demo data.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Load Student Demo Data';
      }
    });

    panel.querySelector('#reset-personal-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Resetting...';
      try {
        await window.LedgerApi.resetPersonalData();
        announce('Personal demo data cleared.', 'info');
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not reset data.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Reset Personal Data';
      }
    });
  }

  window.LedgerViews.more = { mount, refresh: loadMorePage };
})();
