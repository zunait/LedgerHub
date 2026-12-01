# LedgerHub

A responsive web application for students that combines **personal expense & monthly budget tracking**, **group shared expenses with member confirmation & debt simplification**, and **informal friend loans with due dates**.

## Tech Stack
- **Frontend:** Vanilla HTML5, CSS3, ES6+ JavaScript, Chart.js
- **Backend:** Node.js, Express (REST API)
- **Database:** SQLite (`node:sqlite` with `PRAGMA foreign_keys = ON`)
- **Testing:** Node built-in test runner (`node --test`)

## Project Structure
```text
.
├── DESIGN.md              # UI tokens, typography, and component guidelines
├── GEMINI.md              # Architecture rules and domain invariants
├── HANDOVER.md            # Current progress and next development steps
├── server.js              # Express entry point
├── db/
│   ├── database.js        # SQLite connection and schema initializer
│   └── schema.sql         # Relational table definitions
├── middleware/
│   └── auth.js            # HttpOnly cookie session verification
├── routes/
│   ├── auth.js            # Register, login, logout, current user (implemented)
│   ├── expenses.js        # Personal expenses & budget (scaffold)
│   ├── groups.js          # Groups, splits, confirmations (scaffold)
│   ├── settlements.js     # Debt simplification & settle-up ledger (scaffold)
│   └── loans.js           # Informal loans & due dates (scaffold)
├── services/
│   ├── password.js        # scrypt password hashing & timing-safe verification
│   ├── simplifyDebts.js   # Server-side minimum-payments solver
│   └── simplifyDebts.test.js
├── tests/
│   └── auth.test.js       # End-to-end authentication tests
└── public/                # Static frontend (HTML, CSS, Vanilla JS)
```

## Getting Started
```powershell
# 1. Install dependencies
npm install

# 2. Start the server (auto-creates data/finance.db)
npm start

# 3. Run automated tests
npm test
```

Open `http://localhost:3000` in your browser.

## Implemented API Endpoints
- `GET /api/health` — Service health check
- `POST /api/auth/register` — Create account and set `HttpOnly` session cookie
- `POST /api/auth/login` — Authenticate and start session
- `POST /api/auth/logout` — Clear session cookie and remove DB session
- `GET /api/auth/me` — Get currently authenticated user
