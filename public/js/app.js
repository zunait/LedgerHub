document.addEventListener('DOMContentLoaded', async () => {
  const VALID_VIEWS = ['overview', 'personal', 'groups', 'loans', 'more'];
  const EXPENSE_CATEGORIES = [
    'Food & Dining',
    'Coffee & Snacks',
    'Groceries',
    'Transport',
    'Textbooks & Study',
    'Rent & Utilities',
    'Entertainment',
    'Health',
    'Other',
  ];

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

  // Universal 4-Mode Quick Add Modal (Expense | Split | IOU | Goal)
  async function openQuickAddModal(initialMode = 'expense', activeCtx = ctx, preselectedGoalId = null) {
    const {
      el,
      getCurrencySymbol,
      getTodayDate,
      parseDollarsToCents,
      openDialog,
      closeDialog,
    } = window.LedgerUtils;

    let currentMode = ['expense', 'split', 'iou', 'goal'].includes(initialMode) ? initialMode : 'expense';
    let cachedGroups = null;
    let cachedGroupDetails = new Map();
    let cachedGoals = null;
    let renderSeq = 0;

    // Prefetch groups & goals silently so switching modal tabs is instant
    const prefetchGroups = window.LedgerApi.getGroups()
      .then((res) => {
        cachedGroups = res?.groups || [];
        const targetGid =
          activeCtx.state.selectedGroupId && cachedGroups.some((g) => g.id === activeCtx.state.selectedGroupId)
            ? activeCtx.state.selectedGroupId
            : cachedGroups[0]?.id;
        if (targetGid && !cachedGroupDetails.has(targetGid)) {
          return window.LedgerApi.getGroupDetail(targetGid)
            .then((d) => cachedGroupDetails.set(targetGid, d))
            .catch(() => {});
        }
        return null;
      })
      .catch(() => {});

    const prefetchGoals = window.LedgerApi.getGoals(activeCtx.state.selectedMonth)
      .then((res) => {
        cachedGoals = res?.goals || [];
      })
      .catch(() => {});

    const wrapper = el('div', { className: 'form-stack' });
    const modes = [
      { id: 'expense', label: 'Expense' },
      { id: 'split', label: 'Split' },
      { id: 'iou', label: 'IOU' },
      { id: 'goal', label: 'Goal' },
    ];

    const segTabs = el('div', { className: 'seg-tabs', role: 'tablist' });
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const formContainer = el('div', { className: 'qa-form-body' });

    function showErr(msg) {
      if (!msg) {
        errorBox.textContent = '';
        errorBox.classList.add('hidden');
        return;
      }
      errorBox.textContent = msg;
      errorBox.classList.remove('hidden');
    }

    async function renderModeForm() {
      const seq = ++renderSeq;
      showErr('');
      segTabs.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === currentMode);
      });

      const sym = getCurrencySymbol();

      if (currentMode === 'expense') {
        const amtInput = el('input', {
          id: 'qa-exp-amt',
          type: 'text',
          inputmode: 'decimal',
          placeholder: '250.00',
          className: 'tabular-nums',
          required: true,
        });
        const catSelect = el('select', { id: 'qa-exp-cat' });
        EXPENSE_CATEGORIES.forEach((c) => catSelect.appendChild(el('option', { value: c, textContent: c })));
        const dateInput = el('input', { id: 'qa-exp-date', type: 'date', value: getTodayDate(), required: true });
        const noteInput = el('input', { id: 'qa-exp-note', type: 'text', placeholder: 'e.g. Hall lunch or snacks' });
        const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Save Expense' });

        const form = el(
          'form',
          { className: 'form-stack', novalidate: true },
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-amt', textContent: `Amount (${sym})` }), amtInput),
          el(
            'div',
            { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-cat', textContent: 'Category' }), catSelect),
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-date', textContent: 'Date' }), dateInput)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-exp-note', textContent: 'Note (Optional)' }), noteInput),
          saveBtn
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          showErr('');
          const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
          if (!Number.isInteger(cents) || cents <= 0) {
            showErr('Enter a valid amount greater than 0.');
            amtInput.focus();
            return;
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) {
            showErr('Please choose a valid date.');
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.createExpense({
              amount_cents: cents,
              category: catSelect.value,
              expense_date: dateInput.value,
              note: noteInput.value.trim(),
            });
            activeCtx.state.selectedMonth = dateInput.value.slice(0, 7);
            closeDialog();
            announce('Expense saved.', 'success');
            await activeCtx.refreshAll();
          } catch (err) {
            showErr(err.message || 'Could not save expense.');
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save Expense';
          }
        });

        formContainer.replaceChildren(form);
        amtInput.focus();
        return;
      }

      if (currentMode === 'iou') {
        let direction = 'lent';
        const lentBtn = el('button', { type: 'button', className: 'tab-btn active', textContent: 'I Lent' });
        const borrowedBtn = el('button', { type: 'button', className: 'tab-btn', textContent: 'I Borrowed' });
        const dirWrap = el('div', { className: 'tab-row' }, lentBtn, borrowedBtn);

        lentBtn.addEventListener('click', () => {
          direction = 'lent';
          lentBtn.classList.add('active');
          borrowedBtn.classList.remove('active');
        });
        borrowedBtn.addEventListener('click', () => {
          direction = 'borrowed';
          borrowedBtn.classList.add('active');
          lentBtn.classList.remove('active');
        });

        const friendInput = el('input', { id: 'qa-iou-friend', type: 'text', placeholder: 'e.g. Tariq', required: true });
        const amtInput = el('input', { id: 'qa-iou-amt', type: 'text', inputmode: 'decimal', placeholder: '350.00', className: 'tabular-nums', required: true });
        const dueInput = el('input', { id: 'qa-iou-due', type: 'date', value: getTodayDate(), required: true });
        const noteInput = el('input', { id: 'qa-iou-note', type: 'text', placeholder: 'Optional note (e.g. Bus fare)' });
        const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Log Friend IOU' });

        const form = el(
          'form',
          { className: 'form-stack', novalidate: true },
          dirWrap,
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-friend', textContent: "Friend's Name" }), friendInput),
          el(
            'div',
            { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-amt', textContent: `Amount (${sym})` }), amtInput),
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-due', textContent: 'Due Date' }), dueInput)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-iou-note', textContent: 'Note (Optional)' }), noteInput),
          saveBtn
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          showErr('');
          const friend = friendInput.value.trim();
          if (!friend) {
            showErr("Please enter friend's name.");
            friendInput.focus();
            return;
          }
          const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
          if (!Number.isInteger(cents) || cents <= 0) {
            showErr('Enter a valid amount greater than 0.');
            amtInput.focus();
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving...';
          try {
            await window.LedgerApi.createLoan({
              direction,
              counterparty_name: friend,
              amount_cents: cents,
              due_date: dueInput.value,
              note: noteInput.value.trim(),
            });
            closeDialog();
            announce('Loan logged.', 'success');
            await activeCtx.refreshAll();
          } catch (err) {
            showErr(err.message || 'Could not log loan.');
            saveBtn.disabled = false;
            saveBtn.textContent = 'Log Friend IOU';
          }
        });

        formContainer.replaceChildren(form);
        friendInput.focus();
        return;
      }

      if (currentMode === 'goal') {
        if (!cachedGoals) {
          try {
            await prefetchGoals;
            if (!cachedGoals) {
              const res = await window.LedgerApi.getGoals(activeCtx.state.selectedMonth);
              cachedGoals = res.goals || [];
            }
          } catch (err) {
            if (seq !== renderSeq) return;
            showErr(err.message || 'Could not load goals.');
            formContainer.replaceChildren();
            return;
          }
        }
        if (seq !== renderSeq) return;

        let creatingNew = cachedGoals.length === 0;
        const renderGoalSubform = () => {
          showErr('');
          if (creatingNew) {
            const titleInput = el('input', { id: 'qa-goal-new-title', type: 'text', placeholder: 'e.g. Laptop Savings Goal', required: true });
            const targetInput = el('input', { id: 'qa-goal-new-target', type: 'text', inputmode: 'decimal', placeholder: '50000.00', className: 'tabular-nums', required: true });
            const depositInput = el('input', { id: 'qa-goal-new-deposit', type: 'text', inputmode: 'decimal', placeholder: '1500.00 (Optional)', className: 'tabular-nums' });
            const submitBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Create Goal & Save' });
            const backBtn =
              cachedGoals.length > 0
                ? el('button', {
                    type: 'button',
                    className: 'link-action',
                    textContent: 'Back to existing goals',
                    onClick: () => {
                      creatingNew = false;
                      renderGoalSubform();
                    },
                  })
                : null;

            const form = el(
              'form',
              { className: 'form-stack', novalidate: true },
              el(
                'div',
                { className: 'field' },
                el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, el('label', { htmlFor: 'qa-goal-new-title', textContent: 'Goal Name' }), backBtn),
                titleInput
              ),
              el(
                'div',
                { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-new-target', textContent: `Target (${sym})` }), targetInput),
                el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-new-deposit', textContent: `Save Now (${sym})` }), depositInput)
              ),
              submitBtn
            );

            form.addEventListener('submit', async (e) => {
              e.preventDefault();
              showErr('');
              const title = titleInput.value.trim();
              if (!title) {
                showErr('Please enter a goal name.');
                titleInput.focus();
                return;
              }
              const targetCents = parseDollarsToCents(targetInput.value, { allowZero: false });
              if (!Number.isInteger(targetCents) || targetCents <= 0) {
                showErr('Enter a valid target amount greater than 0.');
                targetInput.focus();
                return;
              }
              const depositRaw = depositInput.value.trim();
              const depositCents = depositRaw ? parseDollarsToCents(depositRaw, { allowZero: false }) : 0;
              if (depositRaw && (!Number.isInteger(depositCents) || depositCents <= 0)) {
                showErr('Initial deposit must be a valid positive amount.');
                depositInput.focus();
                return;
              }

              submitBtn.disabled = true;
              submitBtn.textContent = 'Saving...';
              try {
                const created = await window.LedgerApi.createGoal({ title, target_cents: targetCents });
                if (depositCents > 0 && created?.goal?.id) {
                  await window.LedgerApi.contributeGoal(created.goal.id, {
                    amount_cents: depositCents,
                    contributed_date: getTodayDate(),
                    note: 'Initial goal deposit',
                  });
                }
                closeDialog();
                announce(`Goal "${title}" saved.`, 'success');
                await activeCtx.refreshAll();
              } catch (err) {
                showErr(err.message || 'Could not create goal.');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create Goal & Save';
              }
            });

            formContainer.replaceChildren(form);
            titleInput.focus();
          } else {
            const goalSelect = el('select', { id: 'qa-goal-select' });
            cachedGoals.forEach((g) => {
              goalSelect.appendChild(el('option', { value: String(g.id), textContent: `${g.title} (${g.percent}%)` }));
            });
            if (preselectedGoalId) {
              goalSelect.value = String(preselectedGoalId);
            }

            const amtInput = el('input', { id: 'qa-goal-amt', type: 'text', inputmode: 'decimal', placeholder: '1500.00', className: 'tabular-nums', required: true });
            const dateInput = el('input', { id: 'qa-goal-date', type: 'date', value: getTodayDate(), required: true });
            const noteInput = el('input', { id: 'qa-goal-note', type: 'text', placeholder: 'Set aside from monthly budget' });
            const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Set Aside for Goal' });

            const newBtn = el('button', {
              type: 'button',
              className: 'link-action',
              textContent: '+ Create new goal',
              onClick: () => {
                creatingNew = true;
                renderGoalSubform();
              },
            });

            const form = el(
              'form',
              { className: 'form-stack', novalidate: true },
              el(
                'div',
                { className: 'field' },
                el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, el('label', { htmlFor: 'qa-goal-select', textContent: 'Savings Goal' }), newBtn),
                goalSelect
              ),
              el(
                'div',
                { className: 'grid-2-tight' },
                el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-amt', textContent: `Amount (${sym})` }), amtInput),
                el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-date', textContent: 'Date' }), dateInput)
              ),
              el('div', { className: 'field' }, el('label', { htmlFor: 'qa-goal-note', textContent: 'Note (Optional)' }), noteInput),
              el('span', { className: 'field-hint', textContent: 'Set aside from your monthly safe-to-spend budget without counting as spending.' }),
              saveBtn
            );

            form.addEventListener('submit', async (e) => {
              e.preventDefault();
              showErr('');
              const cents = parseDollarsToCents(amtInput.value, { allowZero: false });
              if (!Number.isInteger(cents) || cents <= 0) {
                showErr('Enter a valid amount greater than 0.');
                amtInput.focus();
                return;
              }
              saveBtn.disabled = true;
              saveBtn.textContent = 'Saving...';
              try {
                await window.LedgerApi.contributeGoal(goalSelect.value, {
                  amount_cents: cents,
                  contributed_date: dateInput.value,
                  note: noteInput.value.trim(),
                });
                activeCtx.state.selectedMonth = dateInput.value.slice(0, 7);
                closeDialog();
                announce('Saved to goal!', 'success');
                await activeCtx.refreshAll();
              } catch (err) {
                showErr(err.message || 'Could not save to goal.');
                saveBtn.disabled = false;
                saveBtn.textContent = 'Set Aside for Goal';
              }
            });

            formContainer.replaceChildren(form);
            amtInput.focus();
          }
        };
        renderGoalSubform();
        return;
      }

      if (currentMode === 'split') {
        if (!cachedGroups) {
          try {
            await prefetchGroups;
            if (!cachedGroups) {
              const res = await window.LedgerApi.getGroups();
              cachedGroups = res.groups || [];
            }
          } catch (err) {
            if (seq !== renderSeq) return;
            showErr(err.message || 'Could not load groups.');
            formContainer.replaceChildren();
            return;
          }
        }
        if (seq !== renderSeq) return;

        if (cachedGroups.length === 0) {
          formContainer.replaceChildren(
            el(
              'div',
              { className: 'empty-state', style: { padding: '16px 8px' } },
              el('p', { style: { margin: '0 0 6px 0', fontWeight: '600' }, textContent: 'No groups yet' }),
              el('p', { className: 'muted', style: { margin: '0 0 14px 0', fontSize: '0.8125rem' }, textContent: 'Create or join a group first to split roommate bills.' }),
              el('button', {
                type: 'button',
                className: 'btn btn-primary btn-sm',
                textContent: 'Open Groups',
                onClick: () => {
                  closeDialog();
                  activeCtx.navigate('groups');
                },
              })
            )
          );
          return;
        }

        const groupSelect = el('select', { id: 'qa-split-group' });
        cachedGroups.forEach((g) => {
          groupSelect.appendChild(
            el('option', {
              value: String(g.id),
              textContent: `${g.name} (${g.memberCount} ${g.memberCount === 1 ? 'member' : 'members'})`,
            })
          );
        });
        if (activeCtx.state.selectedGroupId && cachedGroups.some((g) => g.id === activeCtx.state.selectedGroupId)) {
          groupSelect.value = String(activeCtx.state.selectedGroupId);
        }

        const descInput = el('input', { id: 'qa-split-desc', type: 'text', placeholder: 'e.g. Water Filter Refill', required: true });
        const totalInput = el('input', { id: 'qa-split-total', type: 'text', inputmode: 'decimal', placeholder: '360.00', className: 'tabular-nums', required: true });
        const dateInput = el('input', { id: 'qa-split-date', type: 'date', value: getTodayDate(), required: true });
        const paidBySelect = el('select', { id: 'qa-split-payer' });
        const membersChecklist = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
        let selectedMemberCheckboxes = [];
        const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-block', textContent: 'Split Equally & Send' });

        function populateSplitMembers(members) {
          paidBySelect.replaceChildren(
            ...members.map((m) =>
              el('option', { value: String(m.id), textContent: m.id === activeCtx.user?.id ? `${m.name} (You)` : m.name })
            )
          );
          if (activeCtx.user?.id && members.some((m) => m.id === activeCtx.user.id)) {
            paidBySelect.value = String(activeCtx.user.id);
          }

          selectedMemberCheckboxes = members.map((m) => {
            const cb = el('input', { type: 'checkbox', value: String(m.id), checked: true });
            const chip = el(
              'label',
              {
                className: 'share-chip split-chip',
                style: { cursor: 'pointer', userSelect: 'none' },
              },
              cb,
              el('span', { textContent: m.id === activeCtx.user?.id ? 'You' : m.name })
            );
            return { id: m.id, cb, chip };
          });
          membersChecklist.replaceChildren(...selectedMemberCheckboxes.map((x) => x.chip));
        }

        async function loadMembersForSelectedGroup() {
          const gid = Number(groupSelect.value);
          if (!cachedGroupDetails.has(gid)) {
            paidBySelect.replaceChildren(el('option', { value: '', textContent: 'Loading members...' }));
            membersChecklist.replaceChildren(el('span', { className: 'muted', style: { fontSize: '12px' }, textContent: 'Loading members...' }));
            const detail = await window.LedgerApi.getGroupDetail(gid);
            cachedGroupDetails.set(gid, detail);
          }
          if (seq !== renderSeq || Number(groupSelect.value) !== gid) return;
          const detail = cachedGroupDetails.get(gid);
          populateSplitMembers(detail?.members || []);
        }

        const initialGid = Number(groupSelect.value);
        if (cachedGroupDetails.has(initialGid)) {
          populateSplitMembers(cachedGroupDetails.get(initialGid)?.members || []);
        } else {
          loadMembersForSelectedGroup();
        }
        groupSelect.addEventListener('change', loadMembersForSelectedGroup);

        const openFullBtn = el('button', {
          type: 'button',
          className: 'link-action',
          textContent: 'Need custom split?',
          onClick: () => {
            activeCtx.state.selectedGroupId = Number(groupSelect.value);
            closeDialog();
            activeCtx.navigate('groups');
          },
        });

        const form = el(
          'form',
          { className: 'form-stack', novalidate: true },
          el(
            'div',
            { className: 'field' },
            el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, el('label', { htmlFor: 'qa-split-group', textContent: 'Group' }), openFullBtn),
            groupSelect
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-desc', textContent: 'Bill Description' }), descInput),
          el(
            'div',
            { className: 'grid-2-tight' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-total', textContent: `Total (${sym})` }), totalInput),
            el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-date', textContent: 'Date' }), dateInput)
          ),
          el('div', { className: 'field' }, el('label', { htmlFor: 'qa-split-payer', textContent: 'Paid By' }), paidBySelect),
          el('div', { className: 'field' }, el('label', { textContent: 'Split Between' }), membersChecklist),
          saveBtn
        );

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          showErr('');
          const description = descInput.value.trim();
          if (!description) {
            showErr('Please enter a description.');
            descInput.focus();
            return;
          }
          const totalCents = parseDollarsToCents(totalInput.value, { allowZero: false });
          if (!Number.isInteger(totalCents) || totalCents <= 0) {
            showErr('Enter a valid total amount greater than 0.');
            totalInput.focus();
            return;
          }
          const gid = Number(groupSelect.value);
          const participantIds = selectedMemberCheckboxes
            .filter((x) => x.cb.checked)
            .map((x) => x.id);
          if (participantIds.length === 0) {
            showErr('Select at least one member to split with.');
            return;
          }

          saveBtn.disabled = true;
          saveBtn.textContent = 'Splitting...';
          try {
            await window.LedgerApi.createSharedExpense(gid, {
              description,
              total_cents: totalCents,
              split_type: 'equal',
              expense_date: dateInput.value,
              paid_by: Number(paidBySelect.value),
              participant_ids: participantIds,
            });
            activeCtx.state.selectedGroupId = gid;
            closeDialog();
            announce('Shared bill split & sent for approval.', 'success');
            await activeCtx.refreshAll();
          } catch (err) {
            showErr(err.message || 'Could not split bill.');
            saveBtn.disabled = false;
            saveBtn.textContent = 'Split Equally & Send';
          }
        });

        formContainer.replaceChildren(form);
        descInput.focus();
      }
    }

    modes.forEach((m) => {
      const btn = el('button', {
        type: 'button',
        className: `seg-btn ${m.id === currentMode ? 'active' : ''}`.trim(),
        dataset: { mode: m.id },
        textContent: m.label,
        onClick: () => {
          currentMode = m.id;
          renderModeForm();
        },
      });
      segTabs.appendChild(btn);
    });

    wrapper.replaceChildren(segTabs, errorBox, formContainer);
    openDialog('Quick Add', wrapper);
    await renderModeForm();
  }

  window.LedgerQuickAdd = { open: openQuickAddModal };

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

  async function openNotificationsModal() {
    const { el, formatCents, openDialog, closeDialog, updatePendingBadge } = window.LedgerUtils;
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
              await openNotificationsModal();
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
            await openNotificationsModal();
          },
        });
        actionBtns.push(dismissBtn);

        return el(
          'div',
          { className: 'sub-tile', style: { flexDirection: 'column', alignItems: 'stretch', gap: '8px', padding: '12px' } },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
            el('strong', { style: { fontSize: '13.5px' }, textContent: n.title }),
            n.amount_cents ? el('span', { className: `badge ${badgeCls} tabular-nums`, textContent: formatCents(n.amount_cents) }) : null
          ),
          el('div', { className: 'muted', style: { fontSize: '12px' }, textContent: n.detail }),
          el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, ...actionBtns)
        );
      });

      container.replaceChildren(
        el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } }, el('span', { className: 'muted', style: { fontSize: '12.5px' }, textContent: `${items.length} active ${items.length === 1 ? 'alert' : 'alerts'}` }), clearAllBtn),
        ...rows
      );
    } catch (err) {
      container.replaceChildren(el('div', { className: 'alert alert-error', textContent: err.message || 'Could not load notifications.' }));
    }
  }

  bellBtn?.addEventListener('click', () => {
    if (!ctx.user) return;
    openNotificationsModal();
  });

  fabAdd?.addEventListener('click', () => {
    if (!ctx.user) return;
    openQuickAddModal('expense', ctx);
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
    const { el, openDialog, closeDialog } = window.LedgerUtils;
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
        errorBox.classList.add('hidden');
        statusBox.classList.add('hidden');
        if (!emailInput.value.trim()) {
          errorBox.textContent = 'Enter your account email first.';
          errorBox.classList.remove('hidden');
          return;
        }
        requestBtn.disabled = true;
        try {
          const res = await window.LedgerApi.forgotPassword(emailInput.value.trim());
          statusBox.textContent = res.message || 'Reset instructions queued.';
          statusBox.classList.remove('hidden');
        } catch (err) {
          errorBox.textContent = err.message || 'Request failed.';
          errorBox.classList.remove('hidden');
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
      el('div', { className: 'field' }, el('label', { htmlFor: 'fp-email', textContent: 'Account Email' }), emailInput),
      el('div', { style: { display: 'flex', justifyContent: 'flex-start' } }, requestBtn),
      el('div', { className: 'field' }, el('label', { htmlFor: 'fp-token', textContent: 'Reset Token' }), tokenInput),
      el('div', { className: 'field' }, el('label', { htmlFor: 'fp-new-pw', textContent: 'New Password' }), newPwInput),
      submitBtn
    );

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      errorBox.classList.add('hidden');
      if (!tokenInput.value.trim() || newPwInput.value.length < 8) {
        errorBox.textContent = 'Enter your reset token and a new password (min 8 chars).';
        errorBox.classList.remove('hidden');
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
        errorBox.textContent = err.message || 'Could not reset password.';
        errorBox.classList.remove('hidden');
        submitBtn.disabled = false;
      }
    });

    openDialog('Recover Password', form);
    emailInput.focus();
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
