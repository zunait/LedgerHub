(function () {
  window.LedgerViews = window.LedgerViews || {};

  function openChangePasswordDialog() {
    const { el, openDialog, closeDialog, announce } = window.LedgerUtils;
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const curInput = el('input', { id: 'pw-current', type: 'password', autocomplete: 'current-password', required: true });
    const nextInput = el('input', { id: 'pw-next', type: 'password', autocomplete: 'new-password', minLength: 8, required: true });
    const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Update Password' });

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      el('div', { className: 'field' }, el('label', { htmlFor: 'pw-current', textContent: 'Current Password' }), curInput),
      el('div', { className: 'field' }, el('label', { htmlFor: 'pw-next', textContent: 'New Password (min 8 chars)' }), nextInput),
      submitBtn
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorBox.classList.add('hidden');
      if (!curInput.value || nextInput.value.length < 8) {
        errorBox.textContent = 'Enter your current password and a new password of at least 8 characters.';
        errorBox.classList.remove('hidden');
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
        errorBox.textContent = err.message || 'Could not update password.';
        errorBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Update Password';
      }
    });

    openDialog('Change Password', form);
    curInput.focus();
  }

  function openVerifyEmailDialog(containerEl, ctx) {
    const { el, openDialog, closeDialog, announce } = window.LedgerUtils;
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
        errorBox.classList.add('hidden');
        statusBox.classList.add('hidden');
        reqBtn.disabled = true;
        try {
          const res = await window.LedgerApi.requestEmailVerification();
          statusBox.textContent = res.message || 'Verification token queued.';
          statusBox.classList.remove('hidden');
        } catch (err) {
          errorBox.textContent = err.message || 'Could not request token.';
          errorBox.classList.remove('hidden');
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
      el('div', { className: 'field' }, el('label', { htmlFor: 'verify-email-token', textContent: 'Verification Token' }), tokenInput),
      submitBtn
    );
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      errorBox.classList.add('hidden');
      if (!tokenInput.value.trim()) {
        errorBox.textContent = 'Enter your verification token.';
        errorBox.classList.remove('hidden');
        return;
      }
      submitBtn.disabled = true;
      try {
        await window.LedgerApi.confirmEmailVerification(tokenInput.value.trim());
        if (ctx?.user) ctx.user.email_verified = true;
        closeDialog();
        announce('Email verified!', 'success');
        await render(containerEl, ctx);
      } catch (err) {
        errorBox.textContent = err.message || 'Invalid or expired token.';
        errorBox.classList.remove('hidden');
        submitBtn.disabled = false;
      }
    });
    openDialog('Verify Email', form);
  }

  function openSecuritySessionsDialog(sessionsList, auditLogs, containerEl, ctx) {
    const { el, openDialog, announce } = window.LedgerUtils;
    const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });

    const sessSection = el(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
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
                        await render(containerEl, ctx);
                        window.LedgerUtils.closeDialog();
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
    const { el, getCurrencySymbol, parseDollarsToCents, openDialog, closeDialog, announce } =
      window.LedgerUtils;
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

    const actions = el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '10px' } }, cancelBtn, submitBtn);

    const form = el(
      'form',
      { className: 'form-stack', novalidate: true },
      errorBox,
      el('div', { className: 'field' }, el('label', { htmlFor: 'new-goal-title', textContent: 'Goal Name' }), titleInput),
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: 'new-goal-target', textContent: `Target Amount (${getCurrencySymbol()})` }),
        targetInput
      ),
      actions
    );

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.classList.add('hidden');

      const title = titleInput.value.trim();
      if (!title) {
        errorBox.textContent = 'Please enter a goal name.';
        errorBox.classList.remove('hidden');
        titleInput.focus();
        return;
      }

      const targetCents = parseDollarsToCents(targetInput.value, { allowZero: false });
      if (!Number.isInteger(targetCents) || targetCents <= 0) {
        errorBox.textContent = 'Enter a valid target amount greater than 0.';
        errorBox.classList.remove('hidden');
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
          await render(containerEl, ctx);
        }
      } catch (err) {
        errorBox.textContent = err.message || 'Could not save goal.';
        errorBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? 'Update Goal' : 'Create Goal';
      }
    });

    openDialog(isEdit ? 'Edit Savings Goal' : 'New Savings Goal', form);
    titleInput.focus();
  }

  async function render(containerEl, ctx) {
    if (!containerEl) return;
    const {
      el,
      waveOverlay,
      formatCents,
      getCurrency,
      setCurrency,
      getSupportedCurrencies,
      getCurrentMonth,
      announce,
    } = window.LedgerUtils;

    const month = (ctx && ctx.state && ctx.state.selectedMonth) || getCurrentMonth();

    if (containerEl.childElementCount === 0) {
      containerEl.replaceChildren(
        el('div', { className: 'card muted', textContent: 'Loading settings...' })
      );
    }

    let goalsData = { goals: [], savedThisMonthCents: 0 };
    let sessionsData = { sessions: [] };
    let auditData = { logs: [] };
    try {
      const [gRes, sRes, aRes] = await Promise.all([
        window.LedgerApi.getGoals(month),
        window.LedgerApi.getSessions().catch(() => ({ sessions: [] })),
        window.LedgerApi.getAuditLogs(15).catch(() => ({ logs: [] })),
      ]);
      goalsData = gRes || goalsData;
      sessionsData = sRes || sessionsData;
      auditData = aRes || auditData;
    } catch (err) {
      if (err && err.status === 401) throw err;
    }

    const user = ctx?.user || {};
    const initial = (user.name || 'S').trim().charAt(0).toUpperCase() || 'S';

    const header = el(
      'div',
      { className: 'dashboard-header' },
      el(
        'div',
        {},
        el('h2', { className: 'page-title', textContent: 'More & Settings' }),
        el('p', { className: 'muted', style: { margin: '2px 0 0 0' }, textContent: 'Manage currency, savings goals, and account preferences.' })
      )
    );

    // 1. Account Card
    const logoutBtn = el('button', {
      id: 'logout-btn',
      type: 'button',
      className: 'btn btn-danger-ghost',
      textContent: 'Log Out',
      onClick: async () => {
        if (ctx && typeof ctx.logout === 'function') {
          await ctx.logout();
        }
      },
    });

    const pwBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Change Password',
      onClick: () => openChangePasswordDialog(),
    });

    const verifyBtn = !user.email_verified
      ? el('button', {
          type: 'button',
          className: 'btn btn-soft btn-sm',
          textContent: 'Verify Email',
          onClick: () => openVerifyEmailDialog(containerEl, ctx),
        })
      : null;

    const sessionsList = Array.isArray(sessionsData.sessions) ? sessionsData.sessions : [];
    const auditLogs = Array.isArray(auditData.logs) ? auditData.logs : [];

    const securityModalBtn = el('button', {
      id: 'more-security-btn',
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      textContent: `Security & Sessions (${sessionsList.length})`,
      onClick: () => openSecuritySessionsDialog(sessionsList, auditLogs, containerEl, ctx),
    });

    const accountCard = el(
      'article',
      { className: 'card card-textured' },
      waveOverlay('rgba(11, 79, 70, 0.05)'),
      el(
        'div',
        { className: 'kpi-head', style: { flexWrap: 'wrap', gap: '14px' } },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '14px', minWidth: '0' } },
          el('div', { className: 'avatar-ring', textContent: initial }),
          el(
            'div',
            { style: { minWidth: '0' } },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              el('h3', { className: 'section-title', textContent: user.name || 'Student' }),
              el('span', {
                className: `badge ${user.email_verified ? 'badge-confirmed' : 'badge-neutral'}`,
                textContent: user.email_verified ? 'Verified' : 'Unverified',
              })
            ),
            el('p', { className: 'muted', style: { margin: '2px 0 0 0', fontSize: '0.8125rem' }, textContent: user.email || '' })
          )
        ),
        el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, verifyBtn, pwBtn, securityModalBtn, logoutBtn)
      )
    );

    // 2. Currency & Month Settings Card
    const currencies = getSupportedCurrencies();
    const currencySelect = el('select', {
      id: 'currency-select',
      className: 'currency-select',
      'aria-label': 'Display currency',
    });
    currencies.forEach((cur) => {
      currencySelect.appendChild(
        el('option', {
          value: cur.code,
          textContent: `${cur.symbol} ${cur.code} - ${cur.label}`,
        })
      );
    });
    currencySelect.value = getCurrency();

    currencySelect.addEventListener('change', async () => {
      const nextCode = setCurrency(currencySelect.value);
      currencySelect.value = nextCode;
      if (ctx && typeof ctx.syncHeaderCurrency === 'function') {
        ctx.syncHeaderCurrency(nextCode);
      }
      if (ctx?.user) {
        ctx.user.currency = nextCode;
        try {
          await window.LedgerApi.updateCurrency(nextCode);
        } catch (err) {
          announce(err?.message || 'Saved currency locally.', 'warning');
        }
        if (typeof ctx.refreshAll === 'function') {
          await ctx.refreshAll();
        }
        announce(`Currency switched to ${nextCode}`, 'info');
      }
    });

    const monthInput = el('input', {
      id: 'more-month-select',
      className: 'month-input',
      type: 'month',
      value: month,
      'aria-label': 'Active month',
    });
    monthInput.addEventListener('change', async () => {
      if (!/^\d{4}-\d{2}$/.test(monthInput.value)) return;
      if (ctx && ctx.state) {
        ctx.state.selectedMonth = monthInput.value;
      }
      if (ctx && typeof ctx.syncHeaderSub === 'function') {
        ctx.syncHeaderSub();
      }
      announce(`Active month set to ${monthInput.value}`, 'info');
      await render(containerEl, ctx);
    });

    const commonTimeZones = [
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
    const currentTz = user.timezone || window.LedgerUtils.getTimeZone?.() || 'UTC';
    if (!commonTimeZones.includes(currentTz)) {
      commonTimeZones.unshift(currentTz);
    }
    const tzSelect = el('select', {
      id: 'timezone-select',
      className: 'currency-select',
      'aria-label': 'Account timezone',
    });
    commonTimeZones.forEach((tz) => {
      tzSelect.appendChild(el('option', { value: tz, textContent: tz }));
    });
    tzSelect.value = currentTz;
    tzSelect.addEventListener('change', async () => {
      const nextTz = tzSelect.value;
      try {
        const res = await window.LedgerApi.updateTimezone(nextTz);
        if (ctx?.user) ctx.user.timezone = res.user.timezone;
        window.LedgerUtils.setTimeZone?.(res.user.timezone);
        announce(`Timezone set to ${res.user.timezone}`, 'info');
        if (typeof ctx.refreshAll === 'function') await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Could not update timezone.', 'error');
      }
    });

    const prefsCard = el(
      'article',
      { className: 'card card-textured', style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
      waveOverlay('rgba(49, 46, 129, 0.045)'),
      el('h3', { className: 'section-title', textContent: 'Currency, Period & Timezone' }),
      el(
        'div',
        { className: 'grid-2' },
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'currency-select', textContent: 'Display Currency' }),
          currencySelect,
          el('span', { className: 'field-hint', textContent: 'Converts mixed-currency balances into this reporting currency.' })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'more-month-select', textContent: 'Active Month' }),
          monthInput,
          el('span', { className: 'field-hint', textContent: 'Used on Home and Spending dashboards.' })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'timezone-select', textContent: 'Timezone' }),
          tzSelect,
          el('span', { className: 'field-hint', textContent: 'Controls daily cutoff and overdue date checks.' })
        )
      )
    );

    // 3. Savings Goals Manager Card
    const goals = Array.isArray(goalsData.goals) ? goalsData.goals : [];
    const newGoalBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      textContent: '+ New Goal',
      onClick: () => openGoalDialog(containerEl, ctx, null),
    });

    const goalBody =
      goals.length === 0
        ? el(
            'div',
            { className: 'empty-state' },
            el('p', { style: { margin: '0 0 6px 0', fontWeight: '600' }, textContent: 'No savings goals yet' }),
            el('p', { className: 'muted', style: { margin: '0 0 14px 0', fontSize: '0.8125rem' }, textContent: 'Create a goal like Laptop Fund and set money aside from your monthly budget.' }),
            newGoalBtn
          )
        : el(
            'div',
            { className: 'ledger-divide' },
            ...goals.map((goal) => {
              const depositBtn = el('button', {
                type: 'button',
                className: 'btn btn-soft btn-sm',
                textContent: '+ Save',
                onClick: () => {
                  if (window.LedgerQuickAdd) {
                    window.LedgerQuickAdd.open('goal', ctx, goal.id);
                  }
                },
              });
              const editGoalBtn = el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                textContent: 'Edit',
                onClick: () => openGoalDialog(containerEl, ctx, goal),
              });
              const delBtn = el('button', {
                type: 'button',
                className: 'btn btn-danger-ghost btn-sm',
                textContent: 'Delete',
                onClick: async () => {
                  delBtn.disabled = true;
                  try {
                    await window.LedgerApi.deleteGoal(goal.id);
                    announce(`Deleted goal "${goal.title}"`, 'info');
                    await render(containerEl, ctx);
                  } catch (err) {
                    announce(err.message || 'Could not delete goal.', 'error');
                    delBtn.disabled = false;
                  }
                },
              });

              const track = el('div', { className: 'progress-track', style: { marginTop: '8px' } });
              const fill = el('div', { className: 'progress-fill' });
              fill.style.width = `${goal.percent}%`;
              track.appendChild(fill);

              return el(
                'div',
                { style: { padding: '14px 0', display: 'flex', flexDirection: 'column', gap: '8px' } },
                el(
                  'div',
                  { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                  el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    el('strong', { style: { fontSize: '0.95rem' }, textContent: goal.title }),
                    el('span', {
                      className: `badge ${goal.achieved ? 'badge-confirmed' : 'badge-neutral'} tabular-nums`,
                      textContent: goal.achieved ? 'Achieved!' : `${goal.percent}%`,
                    })
                  ),
                  el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, depositBtn, editGoalBtn, delBtn)
                ),
                el('div', {
                  className: 'muted tabular-nums',
                  style: { fontSize: '0.8125rem' },
                  textContent: `${formatCents(goal.saved_cents)} saved of ${formatCents(goal.target_cents)}`,
                }),
                track
              );
            })
          );

    const recentDeposits = Array.isArray(goalsData.recentContributions) ? goalsData.recentContributions : [];
    const depositsSection =
      recentDeposits.length > 0
        ? el(
            'div',
            { style: { borderTop: '1px solid var(--border-hairline)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            el('div', { style: { fontSize: '12.5px', fontWeight: '700', color: 'var(--ink-sub)' }, textContent: `Deposits in ${month}` }),
            ...recentDeposits.map((dep) => {
              const undoBtn = el('button', {
                type: 'button',
                className: 'btn btn-danger-ghost btn-sm',
                textContent: 'Undo',
                onClick: async () => {
                  undoBtn.disabled = true;
                  try {
                    await window.LedgerApi.deleteGoalContribution(dep.id);
                    announce('Deposit undone.', 'info');
                    await render(containerEl, ctx);
                  } catch (err) {
                    announce(err.message || 'Could not undo deposit.', 'error');
                    undoBtn.disabled = false;
                  }
                },
              });
              return el(
                'div',
                { className: 'sub-tile' },
                el(
                  'div',
                  {},
                  el('strong', { style: { fontSize: '13px' }, textContent: dep.goal_title || 'Goal Deposit' }),
                  el('div', { className: 'muted tabular-nums', style: { fontSize: '11.5px' }, textContent: `${dep.contributed_date}${dep.note ? ` · ${dep.note}` : ''}` })
                ),
                el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, el('span', { className: 'tabular-nums text-positive', style: { fontWeight: '700' }, textContent: `+${formatCents(dep.amount_cents)}` }), undoBtn)
              );
            })
          )
        : null;

    const goalsCard = el(
      'article',
      { className: 'card card-textured', style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
      waveOverlay('rgba(180, 83, 9, 0.045)'),
      el(
        'div',
        { className: 'kpi-head' },
        el(
          'div',
          {},
          el('h3', { className: 'section-title', textContent: 'Savings Goals' }),
          el('p', { className: 'muted tabular-nums', style: { margin: '2px 0 0 0', fontSize: '0.75rem' }, textContent: `${formatCents(goalsData.savedThisMonthCents || 0)} set aside in ${month}` })
        ),
        goals.length > 0 ? newGoalBtn : null
      ),
      goalBody,
      depositsSection
    );

    const exportCsvLink = el('a', {
      href: window.LedgerApi.getExportCsvUrl(month),
      download: `ledgerhub-expenses-${month}.csv`,
      className: 'btn btn-secondary btn-sm',
      textContent: `Export ${month} CSV`,
    });

    const loadDemoBtn = el('button', {
      type: 'button',
      className: 'btn btn-soft btn-sm',
      textContent: 'Load Student Demo Data',
      onClick: async () => {
        loadDemoBtn.disabled = true;
        loadDemoBtn.textContent = 'Loading...';
        try {
          await window.LedgerApi.seedDemoData(month);
          announce('Student demo data loaded!', 'success');
          if (typeof ctx.refreshAll === 'function') await ctx.refreshAll();
        } catch (err) {
          announce(err.message || 'Could not load demo data.', 'error');
          loadDemoBtn.disabled = false;
          loadDemoBtn.textContent = 'Load Student Demo Data';
        }
      },
    });

    const resetBtn = el('button', {
      type: 'button',
      className: 'btn btn-danger-ghost btn-sm',
      textContent: 'Reset Personal Data',
      onClick: async () => {
        resetBtn.disabled = true;
        resetBtn.textContent = 'Resetting...';
        try {
          await window.LedgerApi.resetPersonalData();
          announce('Personal demo data cleared.', 'info');
          if (typeof ctx.refreshAll === 'function') await ctx.refreshAll();
        } catch (err) {
          announce(err.message || 'Could not reset data.', 'error');
          resetBtn.disabled = false;
          resetBtn.textContent = 'Reset Personal Data';
        }
      },
    });

    const demoDrawer = el(
      'details',
      { style: { borderTop: '1px solid var(--border-hairline)', paddingTop: '10px' } },
      el('summary', { style: { cursor: 'pointer', fontWeight: '600', fontSize: '0.8rem', color: 'var(--text-secondary)' }, textContent: 'Demo & Reset Tools' }),
      el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } }, loadDemoBtn, resetBtn)
    );

    const prefsCardWithTools = el(
      'article',
      { className: 'card card-textured', style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
      waveOverlay('rgba(49, 46, 129, 0.045)'),
      el(
        'div',
        { className: 'kpi-head', style: { flexWrap: 'wrap' } },
        el('h3', { className: 'section-title', textContent: 'Preferences & Export' }),
        exportCsvLink
      ),
      prefsCard.children[2],
      demoDrawer
    );

    const stack = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '20px' } }, header, accountCard, prefsCardWithTools, goalsCard);
    containerEl.replaceChildren(stack);
  }

  window.LedgerViews.more = { render };
})();
