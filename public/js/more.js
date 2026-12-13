(function () {
  window.LedgerViews = window.LedgerViews || {};
  const {
    el,
    cloneTemplate,
    setFormError,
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

  function formatSessionDevice(ua = '') {
    const raw = String(ua || '');
    const os = /Android/i.test(raw) ? 'Android' : /iPhone|iPad|iOS/i.test(raw) ? 'iPhone / iOS' : /Windows/i.test(raw) ? 'Windows' : /Mac/i.test(raw) ? 'macOS' : /Linux/i.test(raw) ? 'Linux' : 'Browser';
    const browser = /Edg\//i.test(raw) ? 'Edge' : /Chrome\//i.test(raw) ? 'Chrome' : /Firefox\//i.test(raw) ? 'Firefox' : /Safari\//i.test(raw) ? 'Safari' : 'Session';
    return `${os} · ${browser}`;
  }

  async function openSecurityModal(ctx) {
    const isAdmin = Boolean(ctx.user?.is_admin);
    const body = el('div', { className: 'form-stack' }, el('p', { className: 'muted', textContent: isAdmin ? 'Loading active sessions & audit trail...' : 'Loading active sessions...' }));
    openDialog(isAdmin ? 'Sessions & Audit Log (Admin)' : 'Active Sessions', body);

    if (latestSessions.length === 0 || (isAdmin && latestAuditLogs.length === 0)) {
      const [sessRes, auditRes] = await Promise.all([
        window.LedgerApi.getSessions().catch(() => ({ sessions: [] })),
        isAdmin ? window.LedgerApi.getAuditLogs(15).catch(() => ({ logs: [] })) : Promise.resolve({ logs: [] }),
      ]);
      latestSessions = Array.isArray(sessRes?.sessions) ? sessRes.sessions : [];
      latestAuditLogs = isAdmin && Array.isArray(auditRes?.logs) ? auditRes.logs : [];
      const secBtn = document.getElementById('more-security-btn');
      if (secBtn) secBtn.textContent = `Active Sessions (${latestSessions.length})`;
    }

    const sessSection = el(
      'div',
      { className: 'form-stack', style: 'gap: 8px;' },
      isAdmin ? el('strong', { style: 'font-size: 0.875rem;', textContent: 'Signed-in Devices' }) : null,
      latestSessions.length === 0
        ? el('p', { className: 'muted', style: 'margin: 0; font-size: 0.8125rem;', textContent: 'No active sessions recorded.' })
        : el(
            'div',
            { className: 'ledger-divide' },
            ...latestSessions.map((sess) => {
              const deviceLabel = formatSessionDevice(sess.user_agent);
              const revokeBtn = !sess.is_current
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-danger-ghost btn-sm',
                    textContent: 'Revoke',
                    onClick: () => {
                      confirmDialog({
                        title: 'Sign Out Session?',
                        message: `Sign out ${deviceLabel} (${sess.ip_address})? That device will need to log in again.`,
                        confirmLabel: 'Revoke Session',
                        confirmBusyLabel: 'Revoking...',
                        onCancel: () => openSecurityModal(ctx),
                        onConfirm: async () => {
                          await window.LedgerApi.revokeSession(sess.session_ref);
                          latestSessions = latestSessions.filter((s) => s.session_ref !== sess.session_ref);
                          const secBtn = document.getElementById('more-security-btn');
                          if (secBtn) secBtn.textContent = `Active Sessions (${latestSessions.length})`;
                          announce('Session signed out.', 'info');
                          await ctx.refreshAll();
                        },
                      });
                    },
                  })
                : el('span', { className: 'badge badge-confirmed', textContent: 'Current' });

              return el(
                'div',
                { className: 'sub-tile', style: 'padding: 10px 12px;' },
                el('div', { title: sess.user_agent || '' }, el('strong', { style: 'font-size: 0.8125rem;', textContent: deviceLabel }), el('div', { className: 'muted tabular-nums', style: 'font-size: 0.75rem;', textContent: `${sess.ip_address} · ${sess.last_seen_at}` })),
                revokeBtn
              );
            })
          )
    );

    const auditSection = isAdmin
      ? el(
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
        )
      : null;

    body.replaceChildren(...[sessSection, auditSection].filter(Boolean));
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

    // Fetch Sessions (and Audit only for admins) in background.
    const isAdmin = Boolean(user.is_admin);
    Promise.all([
      window.LedgerApi.getSessions().catch(() => ({ sessions: [] })),
      isAdmin ? window.LedgerApi.getAuditLogs(15).catch(() => ({ logs: [] })) : Promise.resolve({ logs: [] }),
    ]).then(([sessRes, auditRes]) => {
      latestSessions = Array.isArray(sessRes?.sessions) ? sessRes.sessions : [];
      latestAuditLogs = isAdmin && Array.isArray(auditRes?.logs) ? auditRes.logs : [];
      const secBtn = document.getElementById('more-security-btn');
      if (secBtn) secBtn.textContent = `Active Sessions (${latestSessions.length})`;
    });
  }

  function mount(panel, ctx) {
    panel.querySelector('#logout-btn').addEventListener('click', () => ctx.logout());
    panel.querySelector('#more-pw-btn').addEventListener('click', openChangePasswordModal);
    panel.querySelector('#more-verify-btn').addEventListener('click', () => openVerifyEmailModal(ctx));
    panel.querySelector('#more-security-btn').addEventListener('click', () => openSecurityModal(ctx));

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
