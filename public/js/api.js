/**
 * Fetch wrapper for LedgerHub REST API calls with CSRF and Idempotency support.
 */
(function () {
  let csrfToken = null;
  const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
  const IDEMPOTENT_METHODS = new Set(['POST', 'PATCH', 'PUT']);
  const AUTH_PUBLIC_PATHS = new Set([
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/register/send-code',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/verify-email/confirm',
  ]);

  function makeIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `lh-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function setCsrfToken(token) {
    csrfToken = typeof token === 'string' && token ? token : null;
  }

  async function apiRequest(path, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const cleanPath = String(path).split('?')[0];
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };

    if (MUTATING_METHODS.has(method) && !AUTH_PUBLIC_PATHS.has(cleanPath)) {
      if (!csrfToken) {
        try {
          const meRes = await fetch('/api/auth/me', { credentials: 'same-origin' });
          if (meRes.ok) {
            const meData = await meRes.json().catch(() => ({}));
            if (meData.csrfToken) csrfToken = meData.csrfToken;
          }
        } catch {
          // Proceed; server will respond with 401/403 if unauthenticated.
        }
      }
      if (csrfToken && !headers['X-CSRF-Token']) {
        headers['X-CSRF-Token'] = csrfToken;
      }
    }

    if (IDEMPOTENT_METHODS.has(method) && !headers['Idempotency-Key']) {
      headers['Idempotency-Key'] = options.idempotencyKey || makeIdempotencyKey();
    }

    const fetchOptions = {
      credentials: 'same-origin',
      ...options,
      method,
      headers,
    };
    delete fetchOptions.idempotencyKey;

    const response = await fetch(path, fetchOptions);
    const serverBuild = response.headers?.get?.('x-ledgerhub-build');
    const clientBuild = document.querySelector('meta[name="lh-build"]')?.getAttribute('content');
    if (
      method === 'GET' &&
      serverBuild &&
      clientBuild &&
      serverBuild !== clientBuild &&
      sessionStorage.getItem('lh_build_reloaded') !== serverBuild
    ) {
      sessionStorage.setItem('lh_build_reloaded', serverBuild);
      window.location.reload();
      return new Promise(() => {});
    }
    const data = await response.json().catch(() => ({}));

    if (data && typeof data.csrfToken === 'string') {
      csrfToken = data.csrfToken;
    }

    if (!response.ok) {
      const err = new Error(data.error || `Request failed (${response.status})`);
      err.status = response.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function withMonthQuery(basePath, month) {
    if (!month) return basePath;
    return `${basePath}?month=${encodeURIComponent(month)}`;
  }

  window.LedgerApi = {
    setCsrfToken,
    // System & Auth
    health: () => apiRequest('/api/health'),
    getAuthProviders: () => apiRequest('/api/auth/providers'),
    me: () => apiRequest('/api/auth/me'),
    login: (payload) =>
      apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    sendSignupCode: (payload) =>
      apiRequest('/api/auth/register/send-code', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    register: (payload) =>
      apiRequest('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    logout: async () => {
      try {
        return await apiRequest('/api/auth/logout', { method: 'POST' });
      } finally {
        csrfToken = null;
      }
    },
    updateProfile: (payload) =>
      apiRequest('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    updateCurrency: (currency) =>
      apiRequest('/api/auth/currency', {
        method: 'PATCH',
        body: JSON.stringify({ currency }),
      }),
    updateTimezone: (timezone) =>
      apiRequest('/api/auth/timezone', {
        method: 'PATCH',
        body: JSON.stringify({ timezone }),
      }),
    changePassword: (payload) =>
      apiRequest('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    getSessions: () => apiRequest('/api/auth/sessions'),
    revokeSession: (sessionRef) =>
      apiRequest(`/api/auth/sessions/${encodeURIComponent(sessionRef)}`, {
        method: 'DELETE',
      }),
    requestEmailVerification: () =>
      apiRequest('/api/auth/verify-email/request', { method: 'POST' }),
    confirmEmailVerification: (token) =>
      apiRequest('/api/auth/verify-email/confirm', {
        method: 'POST',
        body: JSON.stringify({ token }),
      }),
    forgotPassword: (email) =>
      apiRequest('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    resetPassword: (payload) =>
      apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),

    // Personal Expenses & Monthly Budget
    getExpenses: (month) => apiRequest(withMonthQuery('/api/expenses', month)),
    createExpense: (payload) =>
      apiRequest('/api/expenses', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateExpense: (id, payload) =>
      apiRequest(`/api/expenses/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    deleteExpense: (id) =>
      apiRequest(`/api/expenses/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    getBudget: (month) => apiRequest(withMonthQuery('/api/expenses/budget', month)),
    setBudget: (payload) =>
      apiRequest('/api/expenses/budget', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    deleteBudget: (month) =>
      apiRequest(withMonthQuery('/api/expenses/budget', month), {
        method: 'DELETE',
      }),
    getExpenseSummary: (month) => apiRequest(withMonthQuery('/api/expenses/summary', month)),

    // Groups & Shared Expenses
    getGroups: () => apiRequest('/api/groups'),
    getPendingGroupApprovals: () => apiRequest('/api/groups/pending'),
    createGroup: (payload) =>
      apiRequest('/api/groups', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    joinGroup: (payload) =>
      apiRequest('/api/groups/join', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    getGroupDetail: (groupId) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}`),
    createSharedExpense: (groupId, payload) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/expenses`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    confirmSharedExpense: (groupId, expenseId, status) =>
      apiRequest(
        `/api/groups/${encodeURIComponent(groupId)}/expenses/${encodeURIComponent(expenseId)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify(
            status && typeof status === 'object' ? status : { status }
          ),
        }
      ),
    deleteSharedExpense: (groupId, expenseId) =>
      apiRequest(
        `/api/groups/${encodeURIComponent(groupId)}/expenses/${encodeURIComponent(expenseId)}`,
        {
          method: 'DELETE',
        }
      ),
    addGroupMemberByEmail: (groupId, email) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/members`, {
        method: 'POST',
        body: JSON.stringify({ email }),
      }),
    rotateInviteCode: (groupId) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/invite-code/rotate`, {
        method: 'POST',
      }),
    rotateGroupInviteCode: (groupId) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/invite-code/rotate`, {
        method: 'POST',
      }),
    transferGroupOwnership: (groupId, userId) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/transfer-ownership`, {
        method: 'POST',
        body: JSON.stringify({ user_id: userId }),
      }),
    removeGroupMember: (groupId, memberId) =>
      apiRequest(
        `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}`,
        {
          method: 'DELETE',
        }
      ),
    createGroupLoan: (groupId, payload) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/loans`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    getGroupLoanByToken: (token) =>
      apiRequest(`/api/groups/loan-requests/${encodeURIComponent(token)}`),
    respondGroupLoan: (token, status) =>
      apiRequest(`/api/groups/loan-requests/${encodeURIComponent(token)}/respond`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      }),
    cancelGroupLoan: (groupId, loanId) =>
      apiRequest(
        `/api/groups/${encodeURIComponent(groupId)}/loans/${encodeURIComponent(loanId)}`,
        {
          method: 'DELETE',
        }
      ),
    leaveGroup: (groupId) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/leave`, {
        method: 'POST',
      }),
    approveAllGroupExpenses: (groupId) =>
      apiRequest(`/api/groups/${encodeURIComponent(groupId)}/approve-all`, {
        method: 'POST',
      }),

    // Settlements & Debt Simplification
    getSettlementsSummary: () => apiRequest('/api/settlements/summary'),
    getPendingSettlements: () => apiRequest('/api/settlements/pending'),
    getGroupSettlements: (groupId) =>
      apiRequest(`/api/settlements/group/${encodeURIComponent(groupId)}`),
    createSettlement: (payload) =>
      apiRequest('/api/settlements', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),

    // Informal Loans
    getLoans: () => apiRequest('/api/loans'),
    createLoan: (payload) =>
      apiRequest('/api/loans', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateLoan: (id, payload) =>
      apiRequest(`/api/loans/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    repayLoan: (id, payload) =>
      apiRequest(`/api/loans/${encodeURIComponent(id)}/repay`, {
        method: 'PATCH',
        body: JSON.stringify(payload && typeof payload === 'object' ? payload : {}),
      }),
    getLoanRepayments: (id) =>
      apiRequest(`/api/loans/${encodeURIComponent(id)}/repayments`),
    deleteLoan: (id) =>
      apiRequest(`/api/loans/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),

    // Savings Goals
    getGoals: (month) => apiRequest(withMonthQuery('/api/goals', month)),
    createGoal: (payload) =>
      apiRequest('/api/goals', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    contributeGoal: (goalId, payload) =>
      apiRequest(`/api/goals/${encodeURIComponent(goalId)}/contribute`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateGoal: (goalId, payload) =>
      apiRequest(`/api/goals/${encodeURIComponent(goalId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    deleteGoalContribution: (contributionId) =>
      apiRequest(`/api/goals/contributions/${encodeURIComponent(contributionId)}`, {
        method: 'DELETE',
      }),
    deleteGoal: (goalId) =>
      apiRequest(`/api/goals/${encodeURIComponent(goalId)}`, {
        method: 'DELETE',
      }),

    // Statistical Analytics & AI Insights
    getInsights: (month) => apiRequest(withMonthQuery('/api/insights', month)),
    askInsights: (payload) =>
      apiRequest('/api/insights/ask', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),

    // Recurring Expenses
    getRecurring: (month) => apiRequest(withMonthQuery('/api/recurring', month)),
    createRecurring: (payload) =>
      apiRequest('/api/recurring', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    logRecurring: (id, month) =>
      apiRequest(`/api/recurring/${encodeURIComponent(id)}/log`, {
        method: 'POST',
        body: JSON.stringify({ month }),
      }),
    deleteRecurring: (id) =>
      apiRequest(`/api/recurring/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),

    // Notifications
    getNotifications: (month) => apiRequest(withMonthQuery('/api/notifications', month)),
    dismissNotification: (alertKey) =>
      apiRequest('/api/notifications/dismiss', {
        method: 'POST',
        body: JSON.stringify({ alert_key: alertKey }),
      }),
    clearNotifications: (alertKeys) =>
      apiRequest('/api/notifications/clear', {
        method: 'POST',
        body: JSON.stringify({ alert_keys: alertKeys }),
      }),

    // Voice Copilot
    getVoiceContext: () => apiRequest('/api/voice/context'),
    sendVoiceLiveAudio: (sessionId, payload) =>
      apiRequest(`/api/voice/live/${encodeURIComponent(sessionId)}/audio`, {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }),
    endVoiceLive: (sessionId) =>
      apiRequest(`/api/voice/live/${encodeURIComponent(sessionId)}/end`, {
        method: 'POST',
      }),
    parseVoiceCommand: (payload) =>
      apiRequest('/api/voice/parse', {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }),

    // Gmail AI Auto-Sync
    getGmailStatus: () => apiRequest('/api/gmail/status'),
    syncGmail: (payload) =>
      apiRequest('/api/gmail/sync', {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }),
    undoGmailSyncedItem: (id) =>
      apiRequest(`/api/gmail/synced/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    disconnectGmail: () =>
      apiRequest('/api/gmail/connection', {
        method: 'DELETE',
      }),

    // Export, Audit & Demo Tools
    getExportCsvUrl: (month) => withMonthQuery('/api/expenses/export', month),
    getAuditLogs: (limit = 20) => apiRequest(`/api/audit?limit=${encodeURIComponent(limit)}`),
    seedDemoData: (month) =>
      apiRequest('/api/demo/seed', {
        method: 'POST',
        body: JSON.stringify({ month }),
      }),
    resetPersonalData: () =>
      apiRequest('/api/demo/reset', {
        method: 'POST',
      }),
  };
})();
