# LedgerHub Codebase Guide

Welcome to **LedgerHub**. This guide explains how the project is organized and how data moves between the browser and the server. It uses a clean plain-HTML shell (`public/index.html`) with cached partial view files (`public/views/*.html`), separate CSS files, Vanilla JavaScript, and Node.js (CommonJS).

---

## 1. Folder Layout

```text
LedgerHub/
├── server.js                 # Express app entry point, middleware, and API route mounting
├── db/
│   ├── database.js           # SQLite setup, migrations, and transaction helper (withTransaction)
│   └── migrations/           # Ordered SQL migrations (001_initial, 002_production_hardening, 003_admin_role)
├── middleware/               # CommonJS functions that run before route handlers
│   ├── auth.js               # Checks session cookie, sets req.user + isAdminUser helper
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
│   ├── demo.js               # Admin-only sample student data seed and reset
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
└── public/                   # Plain HTML + Cached Partial-View SPA served directly by Express
    ├── index.html            # Main shell: auth forms, top bar, nav dock, <dialog>, script tags
    ├── views/                # Separate plain HTML partials fetched once and cached in memory
    │   ├── overview.html     # Home dashboard with hero budget card, bento KPIs & actions
    │   ├── personal.html     # Spending page: budget, expenses, charts, AI advisor, recurring
    │   ├── groups.html       # Groups page: balances, who pays whom, shared bills
    │   ├── loans.html        # Loans page: friend IOUs, filters, partial repayments
    │   └── more.html         # Settings page: profile, currency, timezone, admin tools, goals
    ├── css/
    │   ├── base.css          # Colors (:root), fonts, reset, forms, buttons, chips, badges
    │   ├── layout.css        # Header bar, desktop fixed nav, mobile dock, swipe view shell
    │   ├── cards.css         # Cards, KPI grids, progress bars, lists, filter bar, charts
    │   ├── overview.css      # Home hero card, 2x2 bento grid, pending action cards
    │   └── modals.css        # Native <dialog> modal styles and toast alerts
    └── js/
        ├── utils.js          # Helpers: formatCents(), cloneTemplate(), openDialog(), el()
        ├── api.js            # Fetch wrapper (credentials, CSRF header, Idempotency-Key)
        ├── common.js         # Auth flow, partial HTML cache/prefetch, tab switching, swipe L/R, notifications
        ├── modals/
        │   └── quickAdd.js   # Universal 4-mode Quick Add modal (Expense | Split | IOU | Goal)
        ├── overview.js       # Registers window.LedgerViews.overview (mount / refresh)
        ├── personal.js       # Registers window.LedgerViews.personal (mount / refresh)
        ├── personalCharts.js # Chart.js category doughnut, daily bar, burn-rate pace & AI metrics
        ├── groups.js         # Registers window.LedgerViews.groups (mount / refresh)
        ├── loans.js          # Registers window.LedgerViews.loans (mount / refresh)
        └── more.js           # Registers window.LedgerViews.more (mount / refresh + admin gating)
```

---

## 2. How the Cached Partial-View Frontend Works

Every screen still lives in its own readable HTML file (`public/views/*.html`) without React or a bundler, while switching tabs feels instant:

1. `public/index.html` loads the shared shell (auth screen, top bar, floating bottom nav, `<dialog>`, CSS files, and `<script defer>` files) once.
2. When the user logs in, `public/js/common.js` opens the active tab immediately and quietly prefetches the other `public/views/*.html` files into a memory cache (`viewCache`) + background-warms view data.
3. Clicking a nav button or swiping Left/Right on mobile switches panels in milliseconds with CSS transition (`.view-enter`) and stale-while-revalidate refresh, avoiding slow full-page reloads.
4. Each view module in `public/js/*.js` registers `{ mount(panel, ctx), refresh(ctx) }` on `window.LedgerViews` and clones `<template>` blocks from its HTML partial via `cloneTemplate()`.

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
- **Module style**: Backend uses **CommonJS** (`require` / `module.exports`). Frontend uses **plain HTML pages, separate CSS files, and `<script defer>` files** with no bundler or transpiler required.
- **XSS protection**: Dynamic user text (notes, names, descriptions) is always written via `.textContent` or `el()`, never `innerHTML`.
