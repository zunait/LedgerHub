document.addEventListener('DOMContentLoaded', async () => {
  const VALID_VIEWS = ['overview', 'personal', 'groups', 'loans', 'more'];

  const badge = document.getElementById('health-badge');
  const mainContent = document.getElementById('main-content');
  const authView = document.getElementById('auth-view');
  const appShell = document.getElementById('app-shell');
  const userBar = document.getElementById('user-bar');
  const authError = document.getElementById('auth-error');
  const headerAvatar = document.getElementById('header-avatar');
  const userNameText = document.getElementById('user-name-text');
  const userSubText = document.getElementById('user-sub-text');
  const headerCurrencyBtn = document.getElementById('header-currency-btn');
  const headerBrandLink = document.getElementById('header-brand-link');
  const bellBtn = document.getElementById('bell-btn');
  const fabAdd = document.getElementById('fab-add');

  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');

  let navToken = 0;

  function getDefaultMonth() {
    if (window.LedgerUtils && typeof window.LedgerUtils.getCurrentMonth === 'function') {
      return window.LedgerUtils.getCurrentMonth();
    }
    return new Date().toISOString().slice(0, 7);
  }

  function formatHeaderMonth(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(monthStr || '')) return 'Student Finance';
    const [year, month] = monthStr.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  function announce(message, kind = 'info') {
    if (window.LedgerUtils && typeof window.LedgerUtils.announce === 'function') {
      window.LedgerUtils.announce(message, kind);
    }
  }

  function showAuthError(message) {
    if (!authError) return;
    authError.textContent = message;
    authError.classList.remove('hidden');
  }

  function clearAuthError() {
    if (!authError) return;
    authError.textContent = '';
    authError.classList.add('hidden');
  }

  function isUnauthorizedError(err) {
    if (!err) return false;
    if (err.status === 401 || err.statusCode === 401) return true;
    const msg = String(err.message || '');
    return /\(401\)|Authentication required|Invalid or expired session/i.test(msg);
  }

  function findPasswordInput(toggleBtn) {
    const targetId =
      toggleBtn.getAttribute('data-toggle-password') ||
      toggleBtn.getAttribute('aria-controls') ||
      toggleBtn.getAttribute('data-target');
    if (targetId) {
      const target = document.getElementById(targetId);
      if (target) return target;
    }
    const container = toggleBtn.closest('.password-wrap, .field') || toggleBtn.parentElement;
    return container ? container.querySelector('input[type="password"], input') : null;
  }

  function setPasswordVisibility(toggleBtn, input, visible) {
    input.dataset.passwordInput = 'true';
    input.type = visible ? 'text' : 'password';
    toggleBtn.setAttribute('aria-pressed', String(visible));
    toggleBtn.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    toggleBtn.textContent = visible ? 'Hide' : 'Show';
  }

  function resetPasswordToggles(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      const input = findPasswordInput(btn);
      if (input) setPasswordVisibility(btn, input, false);
    });
  }

  function initPasswordToggles() {
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      const input = findPasswordInput(btn);
      if (input) setPasswordVisibility(btn, input, input.type === 'text');
    });

    authView?.addEventListener('click', (event) => {
      const toggleBtn = event.target.closest('[data-toggle-password]');
      if (!toggleBtn) return;
      const input = findPasswordInput(toggleBtn);
      if (!input) return;
      setPasswordVisibility(toggleBtn, input, input.type === 'password');
      input.focus({ preventScroll: true });
    });
  }

  function setAuthTab(mode) {
    clearAuthError();
    const isLogin = mode === 'login';
    if (tabLogin) {
      tabLogin.classList.toggle('active', isLogin);
      tabLogin.setAttribute('aria-selected', String(isLogin));
    }
    if (tabRegister) {
      tabRegister.classList.toggle('active', !isLogin);
      tabRegister.setAttribute('aria-selected', String(!isLogin));
    }
    loginForm?.classList.toggle('hidden', !isLogin);
    registerForm?.classList.toggle('hidden', isLogin);
  }

  function getViewFromHash() {
    const raw = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
    return VALID_VIEWS.includes(raw) ? raw : null;
  }

  function syncHash(viewName, { replace = false } = {}) {
    const targetHash = `#${viewName}`;
    if (window.location.hash === targetHash) return;
    if (replace && window.history?.replaceState) {
      window.history.replaceState(null, '', targetHash);
    } else if (window.history?.pushState) {
      window.history.pushState(null, '', targetHash);
    } else {
      window.location.hash = targetHash;
    }
  }

  function clearHash() {
    if (!window.location.hash) return;
    if (window.history?.replaceState) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    } else {
      window.location.hash = '';
    }
  }

  function updateNavAndSections(viewName) {
    document.querySelectorAll('nav.app-nav [data-view]').forEach((btn) => {
      const isMatch = btn.getAttribute('data-view') === viewName;
      if (isMatch) {
        btn.setAttribute('aria-current', 'page');
        btn.classList.add('active');
      } else {
        btn.removeAttribute('aria-current');
        btn.classList.remove('active');
      }
    });

    VALID_VIEWS.forEach((name) => {
      const section = document.getElementById(`view-${name}`);
      if (section) {
        section.classList.toggle('hidden', name !== viewName);
      }
    });
  }

  function focusViewTarget(viewEl) {
    const heading = viewEl?.querySelector('h1, h2, [data-view-heading]');
    const target = heading || mainContent || viewEl;
    if (!target) return;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
    if (window.scrollY > 0 && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  function syncHeaderCurrency(code) {
    if (!headerCurrencyBtn || !window.LedgerUtils) return;
    const sym = window.LedgerUtils.getCurrencySymbol(code);
    headerCurrencyBtn.textContent = `${sym} ${code}`;
  }

  function syncHeaderSub() {
    if (!userSubText) return;
    if (!ctx.user) {
      userSubText.textContent = 'Student Finance';
      return;
    }
    const monthLabel = formatHeaderMonth(ctx.state.selectedMonth);
    const code = window.LedgerUtils ? window.LedgerUtils.getCurrency() : 'USD';
    userSubText.textContent = `${monthLabel} · ${code} · Student`;
  }

  function renderAuthShell(user) {
    ctx.user = user || null;
    if (ctx.user) {
      if (window.LedgerUtils?.setTimeZone && ctx.user.timezone) {
        window.LedgerUtils.setTimeZone(ctx.user.timezone);
        ctx.state.selectedMonth = getDefaultMonth();
      }
      if (window.LedgerUtils?.setCurrency) {
        const syncedCode = window.LedgerUtils.setCurrency(
          ctx.user.currency || window.LedgerUtils.getCurrency()
        );
        syncHeaderCurrency(syncedCode);
      }
      document.body.classList.add('is-authenticated');
      clearAuthError();
      authView?.classList.add('hidden');
      appShell?.classList.remove('hidden');
      userBar?.classList.remove('hidden');

      const name = (ctx.user.name || 'Student').trim();
      if (headerAvatar) headerAvatar.textContent = name.charAt(0).toUpperCase() || 'S';
      if (userNameText) userNameText.textContent = name;
      syncHeaderSub();
    } else {
      document.body.classList.remove('is-authenticated');
      window.LedgerUtils?.closeDialog?.();
      window.LedgerUtils?.updatePendingBadge?.(0);
      authView?.classList.remove('hidden');
      appShell?.classList.add('hidden');
      userBar?.classList.add('hidden');
      if (headerAvatar) headerAvatar.textContent = 'L';
      if (userNameText) userNameText.textContent = 'LedgerHub';
      if (userSubText) userSubText.textContent = 'Student Finance';
      ctx.activeView = 'overview';
      ctx.state.selectedGroupId = null;
      ctx.state.selectedMonth = getDefaultMonth();
    }
  }

  function handleSessionExpired(message = 'Your session expired. Please log in again.') {
    if (!ctx.user) return;
    navToken += 1;
    renderAuthShell(null);
    setAuthTab('login');
    showAuthError(message);
    announce(message, 'error');
    loginForm?.querySelector('input[name="email"]')?.focus({ preventScroll: true });
  }

  async function renderActiveView(viewName, { focus = false } = {}) {
    if (!ctx.user) return;
    const token = ++navToken;
    const viewEl = document.getElementById(`view-${viewName}`);
    const viewModule = window.LedgerViews?.[viewName];

    if (!viewEl || !viewModule || typeof viewModule.render !== 'function') {
      if (focus && viewEl) focusViewTarget(viewEl);
      return;
    }

    try {
      await viewModule.render(viewEl, ctx);
      if (token !== navToken || !ctx.user) return;
      if (focus) focusViewTarget(viewEl);
    } catch (err) {
      if (token !== navToken) return;
      if (isUnauthorizedError(err)) {
        handleSessionExpired();
        return;
      }
      console.error(`Failed to render view "${viewName}":`, err);
      announce(err?.message || `Unable to load ${viewName}.`, 'error');
    }
  }

  async function navigate(viewName, options = {}) {
    if (!ctx.user) return;
    const target = VALID_VIEWS.includes(viewName) ? viewName : 'overview';
    ctx.activeView = target;
    updateNavAndSections(target);
    if (!options.fromHashChange) {
      syncHash(target, { replace: Boolean(options.replaceHistory) });
    }
    await renderActiveView(target, { focus: options.focus !== false });
  }

  async function refreshAll() {
    if (!ctx.user) return;
    syncHeaderSub();
    await renderActiveView(ctx.activeView, { focus: false });
  }

  async function logout() {
    try {
      await window.LedgerApi.logout();
    } catch {
      // Clear local session even if server call fails.
    } finally {
      navToken += 1;
      clearHash();
      renderAuthShell(null);
      setAuthTab('login');
      announce('Logged out');
    }
  }

  const ctx = {
    user: null,
    activeView: 'overview',
    state: {
      selectedMonth: getDefaultMonth(),
      selectedGroupId: null,
    },
    navigate,
    refreshAll,
    logout,
    syncHeaderCurrency,
    syncHeaderSub,
  };

  function wrapAuthenticatedApi() {
    const api = window.LedgerApi;
    if (!api) return;
    const unauthenticatedMethods = new Set(['health', 'me', 'login', 'register', 'logout']);
    Object.keys(api).forEach((key) => {
      if (unauthenticatedMethods.has(key) || typeof api[key] !== 'function') return;
      const original = api[key].bind(api);
      api[key] = async (...args) => {
        try {
          return await original(...args);
        } catch (err) {
          if (isUnauthorizedError(err) && ctx.user) {
            handleSessionExpired();
          }
          throw err;
        }
      };
    });
  }

  wrapAuthenticatedApi();
  initPasswordToggles();

  window.addEventListener('ledger:unauthorized', () => {
    if (ctx.user) handleSessionExpired();
  });

  window.addEventListener('hashchange', () => {
    if (!ctx.user) return;
    const hashView = getViewFromHash();
    if (hashView && hashView !== ctx.activeView) {
      navigate(hashView, { fromHashChange: true, focus: true });
    }
  });

  document.querySelectorAll('nav.app-nav').forEach((navEl) => {
    navEl.addEventListener('click', (event) => {
      const navBtn = event.target.closest('[data-view]');
      if (!navBtn) return;
      const viewName = navBtn.getAttribute('data-view');
      if (viewName) navigate(viewName, { focus: true });
    });
  });

  headerBrandLink?.addEventListener('click', (event) => {
    if (!ctx.user) return;
    event.preventDefault();
    navigate('overview', { focus: true });
  });

  headerCurrencyBtn?.addEventListener('click', () => {
    if (!ctx.user) return;
    navigate('more', { focus: true });
  });

  bellBtn?.addEventListener('click', () => {
    if (!ctx.user) return;
    window.LedgerAccountModals?.openNotificationsModal?.(ctx);
  });

  fabAdd?.addEventListener('click', () => {
    if (!ctx.user) return;
    window.LedgerQuickAdd?.open?.('expense', ctx);
  });

  tabLogin?.addEventListener('click', () => setAuthTab('login'));
  tabRegister?.addEventListener('click', () => setAuthTab('register'));

  loginForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAuthError();
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    const formData = new FormData(loginForm);
    try {
      const { user } = await window.LedgerApi.login({
        email: formData.get('email'),
        password: formData.get('password'),
      });
      loginForm.reset();
      resetPasswordToggles(loginForm);
      renderAuthShell(user);
      const initialView = getViewFromHash() || 'overview';
      await navigate(initialView, { focus: true, replaceHistory: true });
    } catch (err) {
      showAuthError(err?.message || 'Unable to log in.');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  const forgotPasswordBtn = document.getElementById('forgot-password-btn');
  forgotPasswordBtn?.addEventListener('click', () => {
    window.LedgerAccountModals?.openForgotPasswordDialog?.();
  });

  registerForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAuthError();
    const submitBtn = registerForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    const formData = new FormData(registerForm);
    let detectedTz = 'UTC';
    try {
      detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {}
    try {
      const { user } = await window.LedgerApi.register({
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
        timezone: detectedTz,
      });
      registerForm.reset();
      resetPasswordToggles(registerForm);
      renderAuthShell(user);
      const initialView = getViewFromHash() || 'overview';
      await navigate(initialView, { focus: true, replaceHistory: true });
    } catch (err) {
      showAuthError(err?.message || 'Unable to create account.');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  async function checkHealth() {
    if (!badge) return;
    try {
      const res = await window.LedgerApi.health();
      if (res && res.status === 'ok') {
        badge.textContent = 'API Online';
        badge.className = 'badge badge-confirmed';
      } else {
        badge.textContent = 'API Offline';
        badge.className = 'badge badge-rejected';
      }
    } catch {
      badge.textContent = 'API Offline';
      badge.className = 'badge badge-rejected';
    }
  }

  async function restoreSession() {
    try {
      const { user } = await window.LedgerApi.me();
      if (user) {
        renderAuthShell(user);
        const initialView = getViewFromHash() || 'overview';
        await navigate(initialView, { focus: false, replaceHistory: true });
      } else {
        renderAuthShell(null);
      }
    } catch {
      renderAuthShell(null);
    }
  }

  await Promise.all([checkHealth(), restoreSession()]);
});
