document.addEventListener('DOMContentLoaded', async () => {
  const badge = document.getElementById('health-badge');
  const authView = document.getElementById('auth-view');
  const dashboardView = document.getElementById('dashboard-view');
  const userBar = document.getElementById('user-bar');
  const userDisplay = document.getElementById('user-display');
  const welcomeName = document.getElementById('welcome-name');
  const authError = document.getElementById('auth-error');

  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const logoutBtn = document.getElementById('logout-btn');

  function showError(message) {
    authError.textContent = message;
    authError.classList.remove('hidden');
  }

  function clearError() {
    authError.textContent = '';
    authError.classList.add('hidden');
  }

  function setAuthTab(mode) {
    clearError();
    const isLogin = mode === 'login';
    tabLogin.classList.toggle('active', isLogin);
    tabRegister.classList.toggle('active', !isLogin);
    tabLogin.setAttribute('aria-selected', String(isLogin));
    tabRegister.setAttribute('aria-selected', String(!isLogin));
    loginForm.classList.toggle('hidden', !isLogin);
    registerForm.classList.toggle('hidden', isLogin);
  }

  function renderSession(user) {
    if (user) {
      authView.classList.add('hidden');
      dashboardView.classList.remove('hidden');
      userBar.classList.remove('hidden');
      userDisplay.textContent = `${user.name} (${user.email})`;
      welcomeName.textContent = user.name;
    } else {
      authView.classList.remove('hidden');
      dashboardView.classList.add('hidden');
      userBar.classList.add('hidden');
      userDisplay.textContent = '';
      welcomeName.textContent = '';
    }
  }

  tabLogin.addEventListener('click', () => setAuthTab('login'));
  tabRegister.addEventListener('click', () => setAuthTab('register'));

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();
    const formData = new FormData(loginForm);
    try {
      const { user } = await window.LedgerApi.login({
        email: formData.get('email'),
        password: formData.get('password'),
      });
      loginForm.reset();
      renderSession(user);
    } catch (err) {
      showError(err.message);
    }
  });

  registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();
    const formData = new FormData(registerForm);
    try {
      const { user } = await window.LedgerApi.register({
        name: formData.get('name'),
        email: formData.get('email'),
        password: formData.get('password'),
      });
      registerForm.reset();
      renderSession(user);
    } catch (err) {
      showError(err.message);
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try {
      await window.LedgerApi.logout();
    } finally {
      renderSession(null);
    }
  });

  try {
    const res = await window.LedgerApi.health();
    if (res.status === 'ok') {
      badge.textContent = 'API Online';
      badge.className = 'badge badge-confirmed';
    }
  } catch {
    badge.textContent = 'API Offline';
  }

  try {
    const { user } = await window.LedgerApi.me();
    renderSession(user);
  } catch {
    renderSession(null);
  }
});
