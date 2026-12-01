# GEMINI.md — Project Rules & Architecture Guide

## 1. Project Overview
A responsive web application for students that unifies **personal expense & budget tracking**, **group shared expenses with member confirmation & debt simplification**, and **informal friend loans with due dates**.

Target timeline: **1 week** (keep architecture lean, reliable, and free of unnecessary abstractions).

---

## 2. Locked Technology Stack (Do Not Change)
- **Web Front-End:** Vanilla HTML5, CSS3, Vanilla JavaScript (ES6+), **Chart.js** (via CDN or local static asset) for spending charts.
  - *Forbidden:* React, Vue, Angular, Svelte, Next.js, Tailwind CSS, TypeScript, or frontend build/bundler tools (Vite/Webpack).
- **Web Back-End:** **Node.js** with **Express** (REST API).
- **Database:** **SQLite** (local file database, e.g., `data/finance.db`).
- **Tools:** Git/GitHub, Postman.

---

## 3. Scope Boundaries
### In Scope
1. **User Accounts:** Registration, login, hashed passwords, private user data & group membership access control.
2. **Personal Expenses & Monthly Budget:** Log expenses by category and date, set a monthly budget, display in-app warnings near/at the limit (80% and 100%), and visualize spending with Chart.js.
3. **Groups & Shared Expenses:** Create groups, join via invite code (or add registered users), log shared expenses split **equally** or by **custom amounts**. Members confirm expenses before they count toward balances.
4. **Debt Simplification & Settle Up:** Server-side minimum-payments calculation across confirmed group balances; mark payments as settled via recorded settlement transactions.
5. **Informal Loans:** Track money lent/borrowed with due dates and status (`pending`, `overdue`, `repaid`).

### Out of Scope
- Real money transfers, banking APIs, or payment gateway integrations.
- Desktop or native mobile applications.
- Multi-currency conversion.
- OCR receipt scanning or external paid APIs unless explicitly requested later.

---

## 4. Critical Engineering & Domain Invariants
1. **Integer Currency Precision:**
   - Store all monetary amounts in SQLite as **integers in minor units (cents)** (`INTEGER`, e.g., `$12.50` -> `1250`).
   - Never store money as floating-point (`REAL` / JS `Number` decimals) in calculations or the database. Format to decimal strings only for UI display.
2. **Split Math Validation:**
   - **Custom splits:** Server must verify `sum(shares) === total_cents` and every share `>= 0`.
   - **Equal splits:** Distribute remainder cents deterministically (e.g., first `total_cents % n` participants get `+1` cent) so shares always sum exactly to `total_cents`.
3. **Expense Confirmation & Immutable Settlements:**
   - Only `confirmed` shared expenses enter group net balance and debt-simplification calculations.
   - Never delete or mutate historical expenses when a user settles up. Record settlements as dedicated **settlement ledger rows** (`payer_id -> receiver_id, amount_cents, settled_at`).
   - Compute each member's net balance as:
     `net = (confirmed_paid) - (confirmed_owed) + (settlements_paid) - (settlements_received)`
   - Run the debt-simplification algorithm strictly on the Express server so all members see the exact same result.
4. **SQLite Integrity:**
   - Always run `PRAGMA foreign_keys = ON;` when opening the SQLite connection.
   - Use parameterized queries (`?`) everywhere; never concatenate user input into SQL strings.
5. **Authentication & Authorization:**
   - Hash passwords with `bcrypt` (or Node's `crypto.scrypt` if avoiding native builds).
   - Use HTTP-only cookie sessions or JWTs verified by auth middleware.
   - Every protected endpoint must verify that `req.user.id` owns the personal expense/loan or is a member of the requested group.

---

## 5. Recommended Directory Structure
```text
/
├── GEMINI.md
├── DESIGN.md
├── package.json
├── server.js
├── db/
│   ├── database.js       # SQLite connection + PRAGMA foreign_keys = ON
│   └── schema.sql        # CREATE TABLE definitions
├── middleware/
│   └── auth.js           # Session/JWT verification
├── routes/
│   ├── auth.js
│   ├── expenses.js       # Personal expenses & budget
│   ├── groups.js         # Groups, invites, shared expenses, confirmations
│   ├── settlements.js    # Simplified debts & settle-up records
│   └── loans.js          # Informal loans & due dates
├── services/
│   └── simplifyDebts.js  # Pure server-side debt simplification logic + tests
└── public/               # Static HTML, CSS, Vanilla JS frontend
    ├── index.html
    ├── css/
    │   └── styles.css
    └── js/
        ├── api.js
        └── app.js
```

---

## 6. Coding Standards
- Keep functions small, single-purpose, and readable with early returns.
- Validate request bodies on the server and return clear JSON errors (`{ "error": "Human-readable message" }`) with appropriate HTTP status codes (`400`, `401`, `403`, `404`, `409`).
- Write unit tests (Node's built-in `node --test`) for `simplifyDebts.js` and split-rounding edge cases before building UI on top of them.
