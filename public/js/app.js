document.addEventListener('DOMContentLoaded', async () => {
  const VALID_VIEWS = ['overview', 'personal', 'groups', 'loans'];

  const badge = document.getElementById('health-badge');
  const mainContent = document.getElementById('main-content');
  const authView = document.getElementById('auth-view');
  const appShell = document.getElementById('app-shell');
  const userBar = document.getElementById('user-bar');
  const userDisplay = document.getElementById('user-display');
  const authError = document.getElementById('auth-error');

  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const logoutBtn = document.getElementById('logout-btn');

  let navToken = 0;

  function getDefaultMonth() {
    if (window.LedgerUtils && typeof window.LedgerUtils.getCurrentMonth === 'function') {
      return window.LedgerUtils.getCurrentMonth();
    }
    return new Date().toISOString().slice(0, 7);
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

    const container =
      toggleBtn.closest('.password-wrap, .password-field, .input-group, .field') ||
      toggleBtn.parentElement;
    if (!container) return null;

    return container.querySelector(
      'input[type="password"], input[data-password-input="true"], input'
    );
  }

  function setPasswordVisibility(toggleBtn, input, visible) {
    input.dataset.passwordInput = 'true';
    input.type = visible ? 'text' : 'password';
    toggleBtn.setAttribute('aria-pressed', String(visible));
    toggleBtn.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');

    const labelEl = toggleBtn.querySelector('[data-toggle-label]');
    if (labelEl) {
      labelEl.textContent = visible ? 'Hide' : 'Show';
      return;
    }

    if (toggleBtn.querySelector('svg')) {
      const srLabel = toggleBtn.querySelector('.sr-only');
      if (srLabel) {
        srLabel.textContent = visible ? 'Hide password' : 'Show password';
      }
      return;
    }

    toggleBtn.textContent = visible ? 'Hide' : 'Show';
  }

  function resetPasswordToggles(scopeEl) {
    if (!scopeEl) return;
    scopeEl.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      const input = findPasswordInput(btn);
      if (input) {
        setPasswordVisibility(btn, input, false);
      }
    });
  }

  function initPasswordToggles() {
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      const input = findPasswordInput(btn);
      if (input) {
        setPasswordVisibility(btn, input, input.type === 'text');
      }
    });

    if (!authView) return;
    authView.addEventListener('click', (event) => {
      const toggleBtn = event.target.closest('[data-toggle-password]');
      if (!toggleBtn) return;

      const input = findPasswordInput(toggleBtn);
      if (!input) return;

      const shouldShow = input.type === 'password';
      setPasswordVisibility(toggleBtn, input, shouldShow);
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
    if (loginForm) loginForm.classList.toggle('hidden', !isLogin);
    if (registerForm) registerForm.classList.toggle('hidden', isLogin);
  }

  function getViewFromHash() {
    const raw = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
    return VALID_VIEWS.includes(raw) ? raw : null;
  }

  function syncHash(viewName, { replace = false } = {}) {
    const targetHash = `#${viewName}`;
    if (window.location.hash === targetHash) return;

    if (replace && window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', targetHash);
    } else if (window.history && typeof window.history.pushState === 'function') {
      window.history.pushState(null, '', targetHash);
    } else {
      window.location.hash = targetHash;
    }
  }

  function clearHash() {
    if (!window.location.hash) return;
    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}`
      );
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

    if (!target.hasAttribute('tabindex')) {
      target.setAttribute('tabindex', '-1');
    }
    target.focus({ preventScroll: true });

    if (typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function renderAuthShell(user) {
    ctx.user = user || null;
    const nameEl = document.getElementById('user-name-text');
    const emailEl = document.getElementById('user-email-text');

    if (ctx.user) {
      document.body.classList.add('is-authenticated');
      clearAuthError();
      authView?.classList.add('hidden');
      appShell?.classList.remove('hidden');
      userBar?.classList.remove('hidden');
      if (nameEl && emailEl) {
        nameEl.textContent = ctx.user.name || '';
        emailEl.textContent = ctx.user.email || '';
      } else if (userDisplay) {
        userDisplay.textContent = ctx.user.email
          ? `${ctx.user.name} (${ctx.user.email})`
          : ctx.user.name;
      }
    } else {
      document.body.classList.remove('is-authenticated');
      if (window.LedgerUtils && typeof window.LedgerUtils.closeDialog === 'function') {
        window.LedgerUtils.closeDialog();
      }
      authView?.classList.remove('hidden');
      appShell?.classList.add('hidden');
      userBar?.classList.add('hidden');
      if (nameEl && emailEl) {
        nameEl.textContent = '';
        emailEl.textContent = '';
      } else if (userDisplay) {
        userDisplay.textContent = '';
      }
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
    const emailInput = loginForm?.querySelector('input[name="email"]');
    if (emailInput) {
      emailInput.focus({ preventScroll: true });
    }
  }

  async function renderActiveView(viewName, { focus = false } = {}) {
    if (!ctx.user) return;
    const token = ++navToken;
    const viewEl = document.getElementById(`view-${viewName}`);
    const viewModule = window.LedgerViews && window.LedgerViews[viewName];

    if (!viewEl || !viewModule || typeof viewModule.render !== 'function') {
      if (focus && viewEl) {
        focusViewTarget(viewEl);
      }
      return;
    }

    try {
      await viewModule.render(viewEl, ctx);
      if (token !== navToken || !ctx.user) return;
      if (focus) {
        focusViewTarget(viewEl);
      }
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
    await renderActiveView(ctx.activeView, { focus: false });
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
    if (ctx.user) {
      handleSessionExpired();
    }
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
      if (viewName) {
        navigate(viewName, { focus: true });
      }
    });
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

  registerForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAuthError();
    const submitBtn = registerForm.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    const formData = new FormData(registerForm);
    try {
      const { user } = await window.LedgerApi.register({
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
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

  logoutBtn?.addEventListener('click', async () => {
    try {
      await window.LedgerApi.logout();
    } catch {
      // Clear local session state even if server logout fails.
    } finally {
      navToken += 1;
      clearHash();
      renderAuthShell(null);
      setAuthTab('login');
      announce('Logged out');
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
