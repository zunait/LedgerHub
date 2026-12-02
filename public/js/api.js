/**
 * Thin fetch wrapper for LedgerHub REST API calls.
 */
async function apiRequest(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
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
  // System & Auth
  health: () => apiRequest('/api/health'),
  me: () => apiRequest('/api/auth/me'),
  login: (payload) =>
    apiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  register: (payload) =>
    apiRequest('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  logout: () =>
    apiRequest('/api/auth/logout', {
      method: 'POST',
    }),

  // Personal Expenses & Monthly Budget
  getExpenses: (month) => apiRequest(withMonthQuery('/api/expenses', month)),
  createExpense: (payload) =>
    apiRequest('/api/expenses', {
      method: 'POST',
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
  getExpenseSummary: (month) => apiRequest(withMonthQuery('/api/expenses/summary', month)),

  // Groups & Shared Expenses
  getGroups: () => apiRequest('/api/groups'),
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

  // Settlements & Debt Simplification
  getSettlementsSummary: () => apiRequest('/api/settlements/summary'),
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
  repayLoan: (id) =>
    apiRequest(`/api/loans/${encodeURIComponent(id)}/repay`, {
      method: 'PATCH',
    }),
  deleteLoan: (id) =>
    apiRequest(`/api/loans/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
