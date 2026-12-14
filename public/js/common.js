document.addEventListener('DOMContentLoaded', async () => {
  const VIEWS = ['overview', 'personal', 'groups', 'loans', 'more'];
  const {
    el,
    cloneTemplate,
    setFormError,
    formatCents,
    setTimeZone,
    getCurrentMonth,
    waveOverlay,
    updatePendingBadge,
    openDialog,
    closeDialog,
    confirmDialog,
    announce,
  } = window.LedgerUtils;

  const authView = document.getElementById('auth-view');
  const appShell = document.getElementById('app-shell');
  const userBar = document.getElementById('user-bar');
  const authError = document.getElementById('auth-error');
  const healthBadge = document.getElementById('health-badge');
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');

  const htmlCache = new Map();
  const mountedViews = new Set();
  const renderedViews = new Set();
  const dirtyViews = new Set();
  let navToken = 0;

  function fetchViewHtml(viewName) {
    if (!htmlCache.has(viewName)) {
      const promise = fetch(`/views/${viewName}.html?v=20261214-v35`, { credentials: 'same-origin' })
        .then((res) => {
          if (!res.ok) throw new Error(`Unable to load ${viewName} view`);
          return res.text();
        });
      htmlCache.set(viewName, promise);
    }
    return htmlCache.get(viewName);
  }

  function prefetchRemainingViews() {
    const start = () => VIEWS.forEach((v) => fetchViewHtml(v).catch(() => {}));
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(start, { timeout: 1200 });
    } else {
      window.setTimeout(start, 200);
    }
  }

  function formatHeaderMonth(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return 'Student Finance';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, 1))
    );
  }

  function syncHeaderSub() {
    const avatar = document.getElementById('header-avatar');
    const nameEl = document.getElementById('user-name-text');
    const subEl = document.getElementById('user-sub-text');
    if (!ctx.user) {
      window.LedgerUtils.renderAvatar(avatar, null, 'L');
      if (nameEl) nameEl.textContent = 'LedgerHub';
      if (subEl) subEl.textContent = 'Student Finance';
      return;
    }
    const name = (ctx.user.name || 'Student').trim();
    window.LedgerUtils.renderAvatar(avatar, ctx.user, 'S');
    if (nameEl) nameEl.textContent = name;
    if (subEl) subEl.textContent = `${formatHeaderMonth(ctx.state.selectedMonth)} · Student Finance`;
  }

  function clearMountedViews() {
    mountedViews.clear();
    renderedViews.clear();
    dirtyViews.clear();
    VIEWS.forEach((v) => {
      const panel = document.getElementById(`view-${v}`);
      if (panel) panel.replaceChildren();
    });
  }

  function renderAuthShell(user) {
    ctx.user = user || null;
    if (ctx.user) {
      if (ctx.user.timezone) {
        setTimeZone(ctx.user.timezone);
        ctx.state.selectedMonth = getCurrentMonth();
      }
      document.body.classList.add('is-authenticated');
      setFormError(authError, '');
      authView.classList.add('hidden');
      appShell.classList.remove('hidden');
      userBar.classList.remove('hidden');
      syncHeaderSub();
      prefetchRemainingViews();
    } else {
      document.body.classList.remove('is-authenticated');
      closeDialog();
      updatePendingBadge(0);
      clearMountedViews();
      authView.classList.remove('hidden');
      appShell.classList.add('hidden');
      userBar.classList.add('hidden');
      ctx.activeView = 'overview';
      ctx.state.selectedGroupId = null;
      ctx.state.groupsViewMode = 'list';
      ctx.state.selectedMonth = getCurrentMonth();
      syncHeaderSub();
    }
  }

  function handleSessionExpired(message = 'Your session expired. Please log in again.') {
    if (!ctx.user) return;
    navToken += 1;
    renderAuthShell(null);
    setAuthTab('login');
    setFormError(authError, message);
    announce(message, 'error');
  }

  async function ensureViewMounted(viewName) {
    const panel = document.getElementById(`view-${viewName}`);
    if (!panel) return null;
    if (!mountedViews.has(viewName)) {
      const html = await fetchViewHtml(viewName);
      panel.innerHTML = html;
      mountedViews.add(viewName);
      window.LedgerViews?.[viewName]?.mount?.(panel, ctx);
      panel.querySelectorAll('.bento-kpi, .empty-bento').forEach((card) => {
        if (!card.querySelector('.tile-wave')) card.prepend(waveOverlay('rgba(255, 255, 255, 0.14)'));
      });
    }
    return panel;
  }

  function updateNavHighlight(viewName) {
    document.querySelectorAll('nav.app-nav [data-view]').forEach((btn) => {
      const match = btn.getAttribute('data-view') === viewName;
      btn.classList.toggle('active', match);
      if (match) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    VIEWS.forEach((name) => {
      const panel = document.getElementById(`view-${name}`);
      if (!panel) return;
      const show = name === viewName;
      panel.classList.toggle('hidden', !show);
      if (show) {
        panel.classList.remove('view-enter');
        void panel.offsetWidth;
        panel.classList.add('view-enter');
      }
    });
  }

  function parseHashRoute() {
    const hashStr = String(window.location.hash || '');
    const [rawPart, queryPart = ''] = hashStr.split('?');
    const rawView = rawPart.replace(/^#\/?/, '').trim().toLowerCase();
    const view = VIEWS.includes(rawView) ? rawView : 'overview';
    const params = new URLSearchParams(queryPart);
    const rawGid = Number(params.get('group'));
    const groupId = Number.isInteger(rawGid) && rawGid > 0 ? rawGid : null;
    return { view, groupId };
  }

  function applyRouteFromHash() {
    const { view, groupId } = parseHashRoute();
    if (view === 'groups' && groupId) {
      ctx.state.selectedGroupId = groupId;
      ctx.state.groupsViewMode = 'detail';
    } else if (view === 'groups' && !groupId) {
      ctx.state.groupsViewMode = 'list';
    }
    return view;
  }

  function syncUrlHash({ replace = true } = {}) {
    const target = ctx.activeView || 'overview';
    const hash =
      target === 'groups' && ctx.state.groupsViewMode === 'detail' && ctx.state.selectedGroupId
        ? `#groups?group=${encodeURIComponent(ctx.state.selectedGroupId)}`
        : `#${target}`;
    if (window.location.hash !== hash) {
      if (replace && window.history?.replaceState) window.history.replaceState(null, '', hash);
      else if (window.history?.pushState) window.history.pushState(null, '', hash);
      else window.location.hash = hash;
    }
  }

  async function navigate(viewName, { focus = false, fromHashChange = false, replaceHistory = false } = {}) {
    if (!ctx.user) return;
    if (typeof setFabOpen === 'function') setFabOpen(false);
    const target = VIEWS.includes(viewName) ? viewName : 'overview';
    const token = ++navToken;

    ctx.activeView = target;
    updateNavHighlight(target);

    if (!fromHashChange) {
      syncUrlHash({ replace: replaceHistory });
    }

    try {
      const panel = await ensureViewMounted(target);
      if (token !== navToken || !ctx.user || !panel) return;

      const viewMod = window.LedgerViews?.[target];
      const alreadyRendered = renderedViews.has(target);
      const needsRefresh = !alreadyRendered || dirtyViews.has(target);

      // Show cached view immediately; refresh data in background if already rendered.
      const refreshPromise = viewMod?.refresh?.(ctx);
      if (refreshPromise) {
        if (!alreadyRendered) {
          await refreshPromise;
          renderedViews.add(target);
        } else if (needsRefresh) {
          dirtyViews.delete(target);
          refreshPromise.catch((err) => {
            if (err?.status === 401) handleSessionExpired();
          });
        } else {
          // Subtle background sync so numbers stay fresh with zero blocking lag
          refreshPromise.catch((err) => {
            if (err?.status === 401) handleSessionExpired();
          });
        }
      }

      if (focus && token === navToken) {
        const heading = panel.querySelector('h1, h2');
        if (heading) heading.focus({ preventScroll: true });
      }
    } catch (err) {
      if (token !== navToken) return;
      if (err?.status === 401) {
        handleSessionExpired();
        return;
      }
      announce(err?.message || `Unable to load ${target}.`, 'error');
    }
  }

  async function refreshAll() {
    if (!ctx.user) return;
    syncHeaderSub();
    VIEWS.forEach((v) => {
      if (v !== ctx.activeView) dirtyViews.add(v);
    });
    const viewMod = window.LedgerViews?.[ctx.activeView];
    if (viewMod?.refresh) {
      await viewMod.refresh(ctx);
      renderedViews.add(ctx.activeView);
    }
    window.LedgerApi.getNotifications(ctx.state.selectedMonth)
      .then((n) => updatePendingBadge(Number(n?.count || 0)))
      .catch(() => {});
  }

  async function logout() {
    try {
      await window.LedgerApi.logout();
    } catch {}
    navToken += 1;
    if (window.history?.replaceState) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    } else {
      window.location.hash = '';
    }
    renderAuthShell(null);
    setAuthTab('login');
    announce('Logged out');
  }

  const ctx = {
    user: null,
    activeView: 'overview',
    state: {
      selectedMonth: getCurrentMonth(),
      selectedGroupId: null,
      groupsViewMode: 'list',
    },
    navigate,
    syncUrlHash,
    refreshAll,
    logout,
    syncHeaderSub,
    syncHeaderCurrency: syncHeaderSub,
  };

  // Notifications Modal (with Approve / Log Now / Open / Dismiss + proper try/catch)
  async function openNotificationsModal() {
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
            { className: 'empty-state' },
            el('p', { className: 'row-title', textContent: 'All caught up!' }),
            el('p', { className: 'muted', textContent: 'No budget warnings, overdue loans, or pending actions right now.' })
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
          try {
            await window.LedgerApi.clearNotifications(items.map((x) => x.key));
            updatePendingBadge(0);
            closeDialog();
            announce('All notifications dismissed.', 'info');
          } catch (err) {
            announce(err?.message || 'Could not dismiss alerts.', 'error');
            clearAllBtn.disabled = false;
          }
        },
      });

      const rows = items.map((n) => {
        const badgeCls =
          n.severity === 'danger' ? 'badge-rejected' : n.severity === 'warning' ? 'badge-pending' : 'badge-confirmed';
        const actionBtns = [];

        if (n.type === 'approval' && n.groupId && n.expenseId) {
          const detailsBtn = el('button', {
            type: 'button',
            className: 'chip-btn',
            textContent: 'Details',
            onClick: () => window.LedgerViews.groups?.openBillById?.(n.groupId, n.expenseId, ctx),
          });
          const approveBtn = el('button', {
            type: 'button',
            className: 'chip-btn main',
            textContent: '✓ Approve',
            onClick: () => {
              confirmDialog({
                title: 'Approve Your Share?',
                message: `${n.title} - ${n.detail}?`,
                confirmLabel: 'Approve Share',
                confirmBusyLabel: 'Approving...',
                confirmClass: 'btn btn-primary',
                onCancel: () => openNotificationsModal(),
                onConfirm: async () => {
                  await window.LedgerApi.confirmSharedExpense(n.groupId, n.expenseId, 'confirmed');
                  announce(`Approved "${n.title.replace(/^Approve\s+"|"$/g, '')}"`, 'success');
                  await ctx.refreshAll();
                  await openNotificationsModal();
                },
              });
            },
          });
          actionBtns.push(detailsBtn, approveBtn);
        } else if (n.type === 'group_loan' && n.qrToken) {
          const reviewBtn = el('button', {
            type: 'button',
            className: 'chip-btn main',
            textContent: 'Review & Approve',
            onClick: async () => {
              if (n.groupId) {
                ctx.state.selectedGroupId = n.groupId;
                ctx.state.groupsViewMode = 'detail';
              }
              closeDialog();
              await ctx.navigate('groups');
              await window.LedgerViews.groups?.openLoanToken?.(n.qrToken, ctx);
            },
          });
          actionBtns.push(reviewBtn);
        } else if (n.type === 'recurring') {
          const logBtn = el('button', {
            type: 'button',
            className: 'chip-btn main',
            textContent: 'Log Now',
            onClick: async () => {
              logBtn.disabled = true;
              try {
                await window.LedgerApi.logRecurring(n.recurringId, n.month);
                announce(`Logged "${n.title}"`, 'success');
                await openNotificationsModal();
                await ctx.refreshAll();
              } catch (err) {
                announce(err?.message || 'Could not log recurring bill.', 'error');
                logBtn.disabled = false;
              }
            },
          });
          actionBtns.push(logBtn);
        }

        if (n.type !== 'recurring' && n.type !== 'group_loan') {
          actionBtns.push(
            el('button', {
              type: 'button',
              className: n.type === 'approval' ? 'chip-btn' : 'chip-btn main',
              textContent: 'Open',
              onClick: async () => {
                if (n.groupId) {
                  ctx.state.selectedGroupId = n.groupId;
                  ctx.state.groupsViewMode = 'detail';
                }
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
            try {
              await window.LedgerApi.dismissNotification(n.key);
              await openNotificationsModal();
            } catch (err) {
              announce(err?.message || 'Could not dismiss alert.', 'error');
              dismissBtn.disabled = false;
            }
          },
        });
        actionBtns.push(dismissBtn);

        return el(
          'div',
          { className: 'sub-tile-stack form-stack' },
          el(
            'div',
            { className: 'field-head' },
            el('strong', { style: 'font-size: 13.5px;', textContent: n.title }),
            n.amount_cents ? el('span', { className: `badge ${badgeCls} tabular-nums`, textContent: formatCents(n.amount_cents) }) : null
          ),
          el('div', { className: 'field-hint', textContent: n.detail }),
          el('div', { className: 'row-actions' }, ...actionBtns)
        );
      });

      container.replaceChildren(
        el(
          'div',
          { className: 'field-head' },
          el('span', { className: 'field-hint', textContent: `${items.length} active ${items.length === 1 ? 'alert' : 'alerts'}` }),
          clearAllBtn
        ),
        ...rows
      );
    } catch (err) {
      container.replaceChildren(el('div', { className: 'alert alert-error', textContent: err?.message || 'Could not load notifications.' }));
    }
  }

  // Swipe Left / Right Navigation between tabs on touch devices
  let touchStartX = 0;
  let touchStartY = 0;
  let touchAllowed = false;

  appShell.addEventListener(
    'touchstart',
    (e) => {
      if (!ctx.user || e.touches.length !== 1) return;
      const target = e.target;
      if (
        document.querySelector('dialog[open]') ||
        target.closest('.h-scroll, input, select, textarea, canvas, button')
      ) {
        touchAllowed = false;
        return;
      }
      touchAllowed = true;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true }
  );

  appShell.addEventListener(
    'touchend',
    (e) => {
      if (!touchAllowed || !ctx.user || e.changedTouches.length !== 1) return;
      touchAllowed = false;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;

      const idx = VIEWS.indexOf(ctx.activeView);
      const nextIdx = dx < 0 ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < VIEWS.length) {
        navigate(VIEWS[nextIdx], { focus: false });
      }
    },
    { passive: true }
  );

  // Navigation & Top Bar Bindings
  document.querySelectorAll('nav.app-nav').forEach((nav) => {
    nav.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (!btn) return;
      navigate(btn.getAttribute('data-view'), { focus: true });
    });
  });

  document.getElementById('header-brand-link')?.addEventListener('click', (e) => {
    if (!ctx.user) return;
    e.preventDefault();
    navigate('overview', { focus: true });
  });

  document.getElementById('bell-btn')?.addEventListener('click', () => {
    if (ctx.user) openNotificationsModal();
  });

  const fabDial = document.getElementById('fab-speed-dial');
  const fabAddBtn = document.getElementById('fab-add');
  const fabActionsWrap = document.getElementById('fab-actions');

  function setFabOpen(open) {
    if (!fabDial || !fabAddBtn) return;
    const next = Boolean(open);
    fabDial.classList.toggle('is-open', next);
    fabAddBtn.setAttribute('aria-expanded', String(next));
    if (fabActionsWrap) {
      fabActionsWrap.setAttribute('aria-hidden', String(!next));
      fabActionsWrap.querySelectorAll('.fab-action').forEach((btn) => {
        btn.setAttribute('tabindex', next ? '0' : '-1');
      });
    }
  }

  fabAddBtn?.addEventListener('click', () => {
    if (!ctx.user) return;
    setFabOpen(!fabDial?.classList.contains('is-open'));
  });

  document.getElementById('fab-backdrop')?.addEventListener('click', () => setFabOpen(false));

  fabActionsWrap?.querySelectorAll('.fab-action').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!ctx.user) return;
      const mode = btn.dataset.qa || 'expense';
      setFabOpen(false);
      if (mode === 'voice') {
        window.LedgerVoice?.open(ctx);
        return;
      }
      window.LedgerQuickAdd?.open(mode, ctx);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fabDial?.classList.contains('is-open')) {
      setFabOpen(false);
    }
  });

  window.addEventListener('hashchange', () => {
    if (!ctx.user) return;
    const { view, groupId } = parseHashRoute();
    if (view === 'groups') {
      const nextMode = groupId ? 'detail' : 'list';
      const changed = ctx.state.selectedGroupId !== groupId || ctx.state.groupsViewMode !== nextMode;
      if (groupId) ctx.state.selectedGroupId = groupId;
      ctx.state.groupsViewMode = nextMode;
      if (ctx.activeView !== 'groups' || changed) {
        navigate('groups', { fromHashChange: true, focus: true });
      }
      return;
    }
    if (view !== ctx.activeView) {
      navigate(view, { fromHashChange: true, focus: true });
    }
  });

  window.addEventListener('ledger:unauthorized', () => handleSessionExpired());

  // Auth Handlers
  function setAuthTab(mode) {
    setFormError(authError, '');
    const isLogin = mode === 'login';
    tabLogin.classList.toggle('active', isLogin);
    tabLogin.setAttribute('aria-selected', String(isLogin));
    tabRegister.classList.toggle('active', !isLogin);
    tabRegister.setAttribute('aria-selected', String(!isLogin));
    loginForm.classList.toggle('hidden', !isLogin);
    registerForm.classList.toggle('hidden', isLogin);
  }

  let signupOtpSent = false;
  const regStatusBox = document.getElementById('register-status');
  const regOtpBox = document.getElementById('register-otp-box');
  const regCodeInput = document.getElementById('register-code');
  const regSubmitBtn = document.getElementById('register-submit-btn');

  function setSignupStep(otpActive, statusMsg = '') {
    signupOtpSent = Boolean(otpActive);
    const nameIn = document.getElementById('register-name');
    const emailIn = document.getElementById('register-email');
    const pwIn = document.getElementById('register-password');
    if (nameIn) nameIn.readOnly = signupOtpSent;
    if (emailIn) emailIn.readOnly = signupOtpSent;
    if (pwIn) pwIn.readOnly = signupOtpSent;
    regOtpBox?.classList.toggle('hidden', !signupOtpSent);
    if (regCodeInput) {
      regCodeInput.required = signupOtpSent;
      if (!signupOtpSent) regCodeInput.value = '';
    }
    if (regStatusBox) {
      regStatusBox.textContent = statusMsg;
      regStatusBox.classList.toggle('hidden', !signupOtpSent || !statusMsg);
    }
    if (regSubmitBtn) {
      regSubmitBtn.textContent = signupOtpSent ? 'Verify & Create Account' : 'Send Verification Code';
    }
  }

  tabLogin?.addEventListener('click', () => {
    setSignupStep(false);
    setAuthTab('login');
  });
  tabRegister?.addEventListener('click', () => {
    setSignupStep(false);
    setAuthTab('register');
  });

  authView?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-toggle-password]');
    if (!btn) return;
    const input = document.getElementById(btn.getAttribute('data-toggle-password'));
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', String(show));
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    btn.textContent = show ? 'Hide' : 'Show';
    input.focus({ preventScroll: true });
  });

  loginForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    setFormError(authError, '');
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    const formData = new FormData(loginForm);
    try {
      const { user } = await window.LedgerApi.login({
        email: formData.get('email'),
        password: formData.get('password'),
      });
      loginForm.reset();
      renderAuthShell(user);
      const startView = applyRouteFromHash();
      await navigate(startView, { focus: true, replaceHistory: true });
      await checkPendingQrLoanToken();
    } catch (err) {
      setFormError(authError, err?.message || 'Unable to log in.');
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('register-edit-btn')?.addEventListener('click', () => {
    setFormError(authError, '');
    setSignupStep(false);
    document.getElementById('register-email')?.focus();
  });

  document.getElementById('register-resend-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    setFormError(authError, '');
    btn.disabled = true;
    try {
      const formData = new FormData(registerForm);
      const res = await window.LedgerApi.sendSignupCode({
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
      });
      setSignupStep(true, res?.message || 'Verification code sent.');
    } catch (err) {
      setFormError(authError, err?.message || 'Unable to resend code.');
    } finally {
      btn.disabled = false;
    }
  });

  registerForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    setFormError(authError, '');
    const submitBtn = regSubmitBtn || registerForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    const formData = new FormData(registerForm);

    if (!signupOtpSent) {
      submitBtn.textContent = 'Sending code...';
      try {
        const res = await window.LedgerApi.sendSignupCode({
          name: formData.get('name'),
          email: formData.get('email'),
          password: formData.get('password'),
        });
        setSignupStep(true, res?.message || 'Enter the 6-digit verification code sent to your email.');
        regCodeInput?.focus({ preventScroll: true });
      } catch (err) {
        setFormError(authError, err?.message || 'Unable to send verification code.');
        setSignupStep(false);
      } finally {
        submitBtn.disabled = false;
      }
      return;
    }

    const code = String(formData.get('verification_code') || '').trim();
    if (!/^\d{6}$/.test(code)) {
      submitBtn.disabled = false;
      return setFormError(authError, 'Enter the 6-digit verification code from your email.');
    }

    submitBtn.textContent = 'Verifying...';
    let timezone = 'UTC';
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {}
    try {
      const { user } = await window.LedgerApi.register({
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
        verification_code: code,
        currency: 'BDT',
        timezone,
      });
      setSignupStep(false);
      registerForm.reset();
      renderAuthShell(user);
      await navigate('overview', { focus: true, replaceHistory: true });
    } catch (err) {
      setFormError(authError, err?.message || 'Unable to verify code.');
      if (regSubmitBtn) regSubmitBtn.textContent = 'Verify & Create Account';
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('google-signin-btn')?.addEventListener('click', async () => {
    setFormError(authError, '');
    try {
      const providers = await window.LedgerApi.getAuthProviders();
      if (!providers?.google) {
        return setFormError(
          authError,
          'Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.'
        );
      }
      window.location.href = '/api/auth/google';
    } catch {
      window.location.href = '/api/auth/google';
    }
  });

  function openForgotPasswordDialog(prefillToken = '') {
    const form = cloneTemplate('forgot-pw-tpl');
    const errorBox = form.querySelector('.alert-error');
    const statusBox = form.querySelector('.alert-success');
    const emailInput = form.querySelector('#fp-email');
    const tokenInput = form.querySelector('#fp-token');
    const newPwInput = form.querySelector('#fp-new-pw');
    const requestBtn = form.querySelector('#fp-request-btn');
    const submitBtn = form.querySelector('button[type="submit"]');

    if (prefillToken) {
      tokenInput.value = prefillToken;
    }

    requestBtn.addEventListener('click', async () => {
      setFormError(errorBox, '');
      statusBox.classList.add('hidden');
      if (!emailInput.value.trim()) return setFormError(errorBox, 'Enter your account email first.');
      requestBtn.disabled = true;
      try {
        const res = await window.LedgerApi.forgotPassword(emailInput.value.trim());
        statusBox.textContent = res.message || 'Reset instructions sent.';
        statusBox.classList.remove('hidden');
      } catch (err) {
        setFormError(errorBox, err.message || 'Request failed.');
      } finally {
        requestBtn.disabled = false;
      }
    });

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      setFormError(errorBox, '');
      if (!tokenInput.value.trim() || newPwInput.value.length < 8) {
        return setFormError(errorBox, 'Enter your reset token and a new password (min 8 chars).');
      }
      submitBtn.disabled = true;
      try {
        await window.LedgerApi.resetPassword({ token: tokenInput.value.trim(), new_password: newPwInput.value });
        closeDialog();
        announce('Password reset! Log in with your new password.', 'success');
      } catch (err) {
        setFormError(errorBox, err.message || 'Could not reset password.');
        submitBtn.disabled = false;
      }
    });

    openDialog('Recover Password', form);
  }

  document.getElementById('forgot-password-btn')?.addEventListener('click', () => {
    openForgotPasswordDialog('');
  });

  function extractQrLoanToken() {
    const fromSearch = new URLSearchParams(window.location.search).get('loan_token');
    if (fromSearch) return fromSearch.trim();
    const hashQuery = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    return new URLSearchParams(hashQuery).get('loan_token')?.trim() || '';
  }

  async function checkPendingQrLoanToken() {
    const token = extractQrLoanToken();
    if (!token || !ctx.user) return;
    if (window.history?.replaceState) {
      window.history.replaceState(null, '', '#groups');
    }
    await navigate('groups', { focus: false, replaceHistory: true });
    await window.LedgerViews.groups?.openLoanToken?.(token, ctx);
  }

  // Initial Startup
  await Promise.all([
    window.LedgerApi.health()
      .then((res) => {
        if (!healthBadge) return;
        healthBadge.textContent = res?.status === 'ok' ? 'API Online' : 'API Offline';
        healthBadge.className = res?.status === 'ok' ? 'badge badge-confirmed' : 'badge badge-rejected';
      })
      .catch(() => {
        if (!healthBadge) return;
        healthBadge.textContent = 'API Offline';
        healthBadge.className = 'badge badge-rejected';
      }),
    window.LedgerApi.me()
      .then(async ({ user }) => {
        const searchParams = new URLSearchParams(window.location.search);
        const hashParts = window.location.hash.split('?');
        const hashParams = new URLSearchParams(hashParts[1] || '');
        const oauthError = searchParams.get('oauth_error');
        const verifyToken = searchParams.get('verify_token');
        const resetToken = searchParams.get('reset_token');
        const gmailStatusParam = hashParams.get('gmail');
        const gmailErrorParam = hashParams.get('gmail_error');

        if (verifyToken) {
          try {
            await window.LedgerApi.confirmEmailVerification(verifyToken);
            announce('Email verified successfully!', 'success');
          } catch (err) {
            announce(err?.message || 'Verification link invalid or expired.', 'error');
          }
          if (window.history?.replaceState) {
            window.history.replaceState(null, '', user ? '#overview' : '/');
          }
        }

        if (user) {
          renderAuthShell(user);
          const startView = applyRouteFromHash();
          await navigate(startView, { focus: false, replaceHistory: true });
          if (gmailStatusParam === 'connected') {
            announce('Gmail connected! You can now sync emails.', 'success');
          } else if (gmailErrorParam) {
            announce(`Gmail connection issue: ${gmailErrorParam.replace(/_/g, ' ')}`, 'error');
          }
          await checkPendingQrLoanToken();
        } else {
          renderAuthShell(null);
          if (oauthError) {
            const msgMap = {
              google_not_configured: 'Google Sign-In is not configured yet (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in .env).',
              access_denied: 'Google sign-in was cancelled.',
              invalid_state: 'OAuth session expired. Please try again.',
            };
            setFormError(authError, msgMap[oauthError] || `Google Sign-In failed (${oauthError}).`);
          }
          if (resetToken) {
            openForgotPasswordDialog(resetToken);
          }
        }
      })
      .catch(() => renderAuthShell(null)),
  ]);
});
