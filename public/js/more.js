(function () {
  window.LedgerViews = window.LedgerViews || {};
  const {
    el,
    cloneTemplate,
    setFormError,
    setTimeZone,
    getTimeZone,
    populateMonthSelect,
    renderAvatar,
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

  function resizeImageToAvatarDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
        img.onload = () => {
          const size = 256;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx2d = canvas.getContext('2d');
          const minSide = Math.min(img.width, img.height);
          const sx = Math.max(0, Math.floor((img.width - minSide) / 2));
          const sy = Math.max(0, Math.floor((img.height - minSide) / 2));
          ctx2d.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  function openProfileEditModal(ctx) {
    const user = ctx.user || {};
    let draftAvatar = user.avatar_url || null;

    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const avatarPreview = el('div', { className: 'avatar-ring profile-modal-avatar' });
    const fileInput = el('input', {
      id: 'profile-photo-input',
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      className: 'hidden',
    });
    const chooseBtn = el('button', {
      type: 'button',
      id: 'profile-choose-photo-btn',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Choose Photo',
      onClick: () => fileInput.click(),
    });
    const removeBtn = el('button', {
      type: 'button',
      id: 'profile-remove-photo-btn',
      className: 'btn btn-danger-ghost btn-sm',
      textContent: 'Remove Photo',
    });
    const nameInput = el('input', {
      id: 'profile-name-input',
      type: 'text',
      value: user.name || '',
      maxLength: 80,
      required: true,
      placeholder: 'Your display name',
    });
    const saveBtn = el('button', {
      type: 'submit',
      id: 'profile-save-btn',
      className: 'btn btn-primary',
      textContent: 'Save Changes',
    });
    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      textContent: 'Cancel',
      onClick: () => closeDialog(),
    });

    const syncPreview = () => {
      renderAvatar(avatarPreview, { name: nameInput.value || user.name, avatar_url: draftAvatar }, 'S');
      removeBtn.classList.toggle('hidden', !draftAvatar);
    };
    syncPreview();

    nameInput.addEventListener('input', () => {
      if (!draftAvatar) syncPreview();
    });

    fileInput.addEventListener('change', async () => {
      setFormError(errorBox, '');
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) {
        setFormError(errorBox, 'Please choose an image smaller than 10 MB.');
        return;
      }
      chooseBtn.disabled = true;
      chooseBtn.textContent = 'Processing...';
      try {
        draftAvatar = await resizeImageToAvatarDataUrl(file);
        syncPreview();
      } catch (err) {
        setFormError(errorBox, err?.message || 'Could not process selected photo.');
      } finally {
        chooseBtn.disabled = false;
        chooseBtn.textContent = 'Choose Photo';
      }
    });

    removeBtn.addEventListener('click', () => {
      draftAvatar = null;
      fileInput.value = '';
      syncPreview();
    });

    const form = el(
      'form',
      { className: 'form-stack', noValidate: true },
      errorBox,
      el(
        'div',
        { className: 'row-actions', style: 'gap: 14px; align-items: center;' },
        avatarPreview,
        el('div', { className: 'row-actions', style: 'gap: 8px;' }, fileInput, chooseBtn, removeBtn)
      ),
      el('div', { className: 'field' }, el('label', { htmlFor: 'profile-name-input', textContent: 'Display Name' }), nameInput),
      el('div', { className: 'modal-actions', style: 'justify-content: space-between;' }, cancelBtn, saveBtn)
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setFormError(errorBox, '');
      const nextName = nameInput.value.trim();
      if (!nextName) {
        setFormError(errorBox, 'Name cannot be empty.');
        nameInput.focus();
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const res = await window.LedgerApi.updateProfile({
          name: nextName,
          avatar_url: draftAvatar,
        });
        if (res?.user) {
          ctx.user = res.user;
          ctx.syncHeaderSub?.();
        }
        closeDialog();
        announce('Profile updated!', 'success');
        await loadMorePage(ctx);
      } catch (err) {
        setFormError(errorBox, err?.message || 'Could not update profile.');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Changes';
      }
    });

    openDialog('Edit Profile', form);
  }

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
    renderAvatar(document.getElementById('more-avatar'), user, 'S');
    document.getElementById('more-name').textContent = user.name || 'Student';
    const verifiedBadge = document.getElementById('more-verified-badge');
    verifiedBadge.className = `badge ${user.email_verified ? 'badge-confirmed' : 'badge-neutral'}`;
    verifiedBadge.textContent = user.email_verified ? 'Verified' : 'Unverified';
    document.getElementById('more-email').textContent = user.email || '';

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

    renderGmailSection(ctx).catch(() => {});
  }

  function formatGmailAmount(cents, currency = 'BDT') {
    if (!Number.isFinite(Number(cents))) return '';
    const amount = (Number(cents) / 100).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return currency === 'BDT' ? `৳${amount}` : `${currency} ${amount}`;
  }

  async function renderGmailSection(ctx) {
    const badge = document.getElementById('gmail-status-badge');
    const notice = document.getElementById('gmail-notice');
    const discBox = document.getElementById('gmail-disconnected-box');
    const connBox = document.getElementById('gmail-connected-box');
    const connectBtn = document.getElementById('gmail-connect-btn');
    if (!badge || !discBox || !connBox) return;

    try {
      const status = await window.LedgerApi.getGmailStatus();

      if (!status.googleConfigured) {
        badge.className = 'badge badge-neutral';
        badge.textContent = 'Unavailable';
        notice.classList.add('hidden');
        discBox.classList.remove('hidden');
        connBox.classList.add('hidden');
        connectBtn?.classList.add('hidden');
        return;
      }

      connectBtn?.classList.remove('hidden');
      notice.classList.add('hidden');

      if (!status.connected) {
        badge.className = 'badge badge-neutral';
        badge.textContent = 'Not Connected';
        discBox.classList.remove('hidden');
        connBox.classList.add('hidden');
        return;
      }

      badge.className = 'badge badge-confirmed';
      badge.textContent = 'Connected';
      discBox.classList.add('hidden');
      connBox.classList.remove('hidden');

      document.getElementById('gmail-email-label').textContent = status.gmailEmail || 'Gmail Account';
      document.getElementById('gmail-last-sync-label').textContent = status.lastSyncedAt
        ? `Last synced: ${status.lastSyncedAt}`
        : 'Connected · Ready for first scan';

      const recentWrap = document.getElementById('gmail-recent-wrap');
      const recentList = document.getElementById('gmail-recent-list');
      const items = Array.isArray(status.recentEmails) ? status.recentEmails : [];
      if (items.length === 0) {
        recentWrap.classList.add('hidden');
        recentList.replaceChildren();
      } else {
        recentWrap.classList.remove('hidden');
        recentList.replaceChildren(
          ...items.map((item) => {
            const isImported = item.status === 'imported';
            const badgeLabel = isImported
              ? item.is_subscription
                ? 'Subscription'
                : 'Expense'
              : item.status === 'failed'
                ? 'Failed'
                : 'Ignored';
            const badgeCls = isImported
              ? 'badge-confirmed'
              : item.status === 'failed'
                ? 'badge-rejected'
                : 'badge-neutral';

            return el(
              'div',
              { className: 'sub-tile', style: 'padding: 8px 10px;' },
              el(
                'div',
                { style: 'min-width: 0; flex: 1;' },
                el(
                  'div',
                  { className: 'row-actions', style: 'gap: 6px; margin-bottom: 2px;' },
                  el('span', { className: `badge ${badgeCls}`, textContent: badgeLabel }),
                  item.amount_cents
                    ? el('strong', {
                        className: 'tabular-nums',
                        style: 'font-size: 0.8125rem;',
                        textContent: formatGmailAmount(item.amount_cents, item.currency),
                      })
                    : null
                ),
                el('div', {
                  style: 'font-size: 0.8125rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;',
                  textContent: item.ai_summary || item.subject || 'Email scanned',
                }),
                el('div', {
                  className: 'muted',
                  style: 'font-size: 0.72rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;',
                  textContent: `${item.category ? `${item.category} · ` : ''}${item.sender || ''}`,
                })
              ),
              isImported && item.expense_id
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-danger-ghost btn-sm',
                    textContent: 'Undo',
                    onClick: async () => {
                      await window.LedgerApi.undoGmailSyncedItem(item.id);
                      announce('Imported Gmail expense removed.', 'info');
                      await ctx.refreshAll();
                    },
                  })
                : null
            );
          })
        );
      }
    } catch {
      badge.className = 'badge badge-neutral';
      badge.textContent = 'Unavailable';
    }
  }

  function mount(panel, ctx) {
    panel.querySelector('#logout-btn').addEventListener('click', () => ctx.logout());
    panel.querySelector('#more-edit-profile-btn')?.addEventListener('click', () => openProfileEditModal(ctx));
    panel.querySelector('#more-avatar')?.addEventListener('click', () => openProfileEditModal(ctx));
    panel.querySelector('#more-pw-btn').addEventListener('click', openChangePasswordModal);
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

    panel.querySelector('#gmail-sync-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const mode = document.getElementById('gmail-sync-mode')?.value === 'this_month' ? 'this_month' : 'new';

      btn.disabled = true;
      btn.textContent = 'Scanning...';
      try {
        const res = await window.LedgerApi.syncGmail({
          mode,
          max_results: 25,
        });
        announce(
          `Scanned ${res.scannedCount} email(s) for ${res.month || 'this month'}: imported ${res.importedCount} expense(s), ${res.subscriptionCount} subscription(s).`,
          res.importedCount > 0 ? 'success' : 'info'
        );
        await ctx.refreshAll();
      } catch (err) {
        announce(err.message || 'Gmail sync failed.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sync Emails Now';
      }
    });

    panel.querySelector('#gmail-disconnect-btn')?.addEventListener('click', () => {
      confirmDialog({
        title: 'Disconnect Gmail?',
        message: 'LedgerHub will stop scanning your emails. Previously imported expenses stay untouched.',
        confirmLabel: 'Disconnect',
        confirmBusyLabel: 'Disconnecting...',
        onConfirm: async () => {
          await window.LedgerApi.disconnectGmail();
          announce('Gmail disconnected.', 'info');
          await ctx.refreshAll();
        },
      });
    });
  }

  window.LedgerViews.more = { mount, refresh: loadMorePage };
})();
