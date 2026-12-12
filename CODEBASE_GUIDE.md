# LedgerHub Codebase Guide

Welcome to **LedgerHub**. This guide explains how the project is organized and how data moves between the browser and the server. It uses plain HTML, CSS, Vanilla JavaScript, and Node.js (CommonJS).

---

## 1. Folder Layout

```text
LedgerHub/
├── server.js                 # Express app entry point, middleware, and API route mounting
├── db/
│   └── database.js           # SQLite setup, migrations, and transaction helper (withTransaction)
├── middleware/               # CommonJS functions that run before route handlers
│   ├── auth.js               # Checks session cookie and sets req.user
│   ├── csrf.js               # Validates CSRF token on write requests (POST/PATCH/PUT/DELETE)
│   ├── idempotency.js        # Prevents duplicate writes if a client retries the same request
│   ├── observability.js      # Adds request IDs and tracks live health metrics
│   ├── rateLimit.js          # Limits repeated requests per user or IP
│   └── security.js           # Adds Content-Security-Policy and security headers
├── routes/                   # REST API endpoints (CommonJS require / module.exports)
│   ├── auth.js               # Register, login, logout, password reset, sessions, currency/timezone
│   ├── expenses.js           # Personal expenses, monthly budget, and CSV export
│   ├── groups.js             # Groups, invites, shared expenses, approvals, balances
│   ├── settlements.js        # Recording group debt settlements
│   ├── loans.js              # Informal friend IOUs and partial repayments
│   ├── goals.js              # Savings goals and monthly deposits
│   ├── insights.js           # Statistical analytics and AI financial advisor
│   ├── recurring.js          # Repeating monthly bill templates
│   ├── notifications.js      # Active alerts and dismissals
│   ├── demo.js               # One-click sample student data seed and reset
│   └── audit.js              # User activity and ledger audit history
├── services/                 # Shared backend logic & unit tests (CommonJS)
│   ├── validators.js         # Shared input parsers (parsePositiveInt, isValidMonth, etc.)
│   ├── groupExpenses.js      # Shared group membership checks and split loading
│   ├── groupBalances.js      # Net balance calculator across approved group bills & settlements
│   ├── simplifyDebts.js      # Greedy debt simplification algorithm ("who pays whom")
│   ├── splits.js             # Equal and custom split math in exact integer cents
│   ├── analytics.js          # Spending health score, pace projection, goal ETA math
│   ├── aiInsights.js         # Statistical advice + optional Hugging Face AI model wrapper
│   ├── currency.js           # Currency list and reporting conversion helpers
│   ├── audit.js              # Writes immutable audit entries
│   ├── password.js           # Scrypt password hashing & verification
│   ├── mailer.js             # Email verification & password reset token delivery
│   ├── time.js               # Timezone-aware date/month helpers
│   └── logger.js             # Structured JSON logger
└── public/                   # Frontend files served directly by Express (no build step)
    ├── index.html            # Single-Page App (SPA) shell with containers for views & modals
    ├── css/
    │   └── styles.css        # Design tokens, textured cards, floating nav bar, modal styles
    └── js/
        ├── utils.js          # Shared helpers: el(), money formatting, dates, icons, dialog open/close
        ├── api.js            # Fetch wrapper (credentials, CSRF header, error formatting)
        ├── app.js            # Auth state, hash routing (#overview..#more), view switching
        ├── modals/
        │   ├── quickAdd.js           # Universal 4-mode Quick Add modal (Expense | Split | IOU | Goal)
        │   └── accountAndAlerts.js   # Notifications drawer & Recover Password dialog
        └── views/
            ├── overview.js           # Home dashboard (balance summary, quick actions, pending items)
            ├── personal.js           # Budget & personal expense list with search/filter/sort
            ├── personalModals.js     # Add/Edit Expense & Recurring Bills dialogs
            ├── personalCharts.js     # Doughnut, daily bar, burn-rate pace charts & AI Advisor tab
            ├── groups.js             # Group balances, "who pays whom", shared bills list
            ├── groupsModals.js       # New Group, Join Code, Add Friend, & Equal/Custom Split dialogs
            ├── loans.js              # Active, overdue, and repaid friend IOUs list
            ├── loansModals.js        # Add/Edit Loan & Partial Payment dialogs
            ├── more.js               # Account profile, currency/timezone/month settings, savings goals
            └── moreModals.js         # Password change, verify email, active sessions, & goal dialogs
```

---

## 2. How the Single-Page App (SPA) Works

If you open `public/index.html`, the five main view containers (`#view-overview`, `#view-personal`, `#view-groups`, `#view-loans`, `#view-more`) look empty at first. That is intentional:

1. Browser downloads all `<script defer>` files listed in `public/index.html` in order:
   `utils.js` -> `api.js` -> `modals/*.js` -> `views/*.js` -> `app.js`.
2. Each file wraps itself in an IIFE `(function () { ... })();` and attaches a clean global object (for example `window.LedgerUtils`, `window.LedgerApi`, `window.LedgerViews.personal`).
3. `app.js` runs when `DOMContentLoaded` fires, checks `/api/auth/me`, shows either `#auth-view` or `#app-shell`, and calls `viewModule.render(viewEl, ctx)` for the active tab.
4. Every view creates HTML nodes safely using `window.LedgerUtils.el(tag, props, ...children)` instead of `innerHTML` string concatenation. This prevents XSS bugs automatically.

---

## 3. Backend Request Flow

When the browser makes an API call (for example `POST /api/expenses`):

1. `server.js` runs global middleware:
   `observabilityMiddleware` (assigns `req.requestId`) -> `securityHeaders` -> `express.json`.
2. Route-specific middleware checks run in order:
   - `requireAuth` (`middleware/auth.js`): loads session from signed cookie and sets `req.user`.
   - `requireCsrf` (`middleware/csrf.js`): ensures write requests include a matching `X-CSRF-Token`.
   - `rateLimit` (`middleware/rateLimit.js`): blocks brute-force or abusive bursts.
   - `idempotency` (`middleware/idempotency.js`): safely replays prior responses if a network retry uses the same `Idempotency-Key`.
3. The route handler validates inputs with `services/validators.js` (`parsePositiveInt`, `isValidMonth`, `isValidDate`).
4. Database updates run inside `withTransaction(...)` in `db/database.js` so multi-row writes either all succeed or all roll back cleanly.

---

## 4. Key Engineering Rules Used Here

- **All money is stored in integer cents**: We avoid JavaScript floating-point math (`0.1 + 0.2 = 0.30000000000000004`) by converting user dollar/taka inputs via `parseDollarsToCents()` into integer cents before saving or splitting.
- **Module style**: Backend uses **CommonJS** (`require` / `module.exports`). Frontend uses **plain `<script defer>` files** with no bundler or transpiler required.
- **No `innerHTML` for user data**: Every DOM node is built via `el()` using `textContent`, so user notes or group names can never inject HTML/script tags.
