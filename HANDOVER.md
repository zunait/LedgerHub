# HANDOVER.md — Development Status & Next Steps

> **Before making any changes**, read [`GEMINI.md`](./GEMINI.md) (locked stack, engineering invariants, SQLite rules) and [`DESIGN.md`](./DESIGN.md) (CSS palette, typography, responsive layout, Chart.js guidelines).

## 1. Current Status Snapshot
- **Stack in use:** Node.js (`v24.19.0`, built-in `node:sqlite`), Express (`^5.x`), Vanilla HTML/CSS/JS, Chart.js (CDN).
- **Database:** `data/finance.db` (auto-created by `db/database.js` on server start; gitignored). `DB_PATH` env var can override the database path (used by tests).
- **Test suite:** `npm test` runs `node --test` (`4/4` tests currently passing).

### Completed & Verified
1. **Core Project & Database Setup**
   - `server.js` — Express server serving `public/`, `/api/health`, and mounted API routers.
   - `db/database.js` — `initDb()`, `getDb()`, `closeDb()` with `PRAGMA foreign_keys = ON;` and `WAL` mode.
   - `db/schema.sql` — Full schema for `users`, `sessions`, `budgets`, `personal_expenses`, `groups`, `group_members`, `shared_expenses`, `shared_expense_splits`, `settlements`, and `loans`.
2. **Module 1: User Authentication (Complete)**
   - `services/password.js` — `hashPassword()` and `verifyPassword()` using `node:crypto` `scryptSync` + `timingSafeEqual`.
   - `middleware/auth.js` — `requireAuth` verifying the `HttpOnly` `ledgerhub_sid` cookie against `sessions` (with automatic expired-session cleanup).
   - `routes/auth.js` — `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`.
   - `public/` (`index.html`, `css/styles.css`, `js/api.js`, `js/app.js`) — Working Login / Create Account tabs, error banner, session persistence on reload, and Log Out button.
   - `tests/auth.test.js` — End-to-end HTTP + cookie + SQLite auth lifecycle tests.
3. **Debt Simplification Core**
   - `services/simplifyDebts.js` + `services/simplifyDebts.test.js` — Pure greedy min-cash-flow transfer solver using integer cents.

---

## 2. Remaining Work (Where We Left Off)
All route files below currently exist as `/status` placeholders and should be implemented behind `requireAuth`:

1. **Module 2 — Personal Expenses & Monthly Budget (`routes/expenses.js`)**
   - `GET/POST/DELETE /api/expenses` (validate `amount_cents > 0` integer, scoped to `req.user.id`).
   - `GET/PUT /api/expenses/budget` for `YYYY-MM` monthly `limit_cents` + server-computed `percentUsed` and warning state (`none` / `near_limit` at `>= 80%` / `over_limit` at `>= 100%`).
   - Summary endpoint returning category totals and monthly series for **Chart.js** doughnut and bar charts.
2. **Module 3 — Groups, Shared Expenses & Confirmations (`routes/groups.js`)**
   - Create group (generate unique `invite_code`), join group by `invite_code`, list user's groups and members.
   - Create shared expense (`equal` with deterministic `+1` cent remainder distribution, or `custom` where `sum(shares) === total_cents` and every share `>= 0`).
   - Member confirmation endpoint: mark a member's split `confirmed` or `rejected`; update parent `shared_expenses.status` to `confirmed` once all participants confirm (or `rejected` if disputed).
3. **Module 4 — Debt Simplification & Settle Up (`routes/settlements.js`)**
   - Verify `req.user.id` belongs to the group.
   - Compute each member's net balance across `confirmed` shared expenses and recorded `settlements`:
     `net = confirmed_paid - confirmed_owed + settlements_paid - settlements_received`.
   - Pass balances to `simplifyDebts()` and return suggested minimum transfers.
   - `POST /api/settlements` inserts an immutable row into `settlements` (never edit/delete past expenses).
4. **Module 5 — Informal Loans (`routes/loans.js`)**
   - CRUD for `lent` / `borrowed` loans with `due_date`, computing `overdue` status dynamically when `status === 'pending' && due_date < today`, plus endpoint to mark `repaid`.
5. **Frontend Dashboard & Charts (`public/`)**
   - Replace placeholder KPI cards in `public/index.html` and `public/js/app.js` with interactive tabs/views for Personal Expenses + Chart.js, Groups + Confirmations + Settle Up, and Loans, following `DESIGN.md`.

---

## 3. Useful Commands
```powershell
npm install      # Install Express
npm start        # Start server on http://localhost:3000
npm test         # Run node --test unit & integration tests
```
