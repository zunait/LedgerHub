ALTER TABLE users ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

ALTER TABLE sessions ADD COLUMN csrf_token TEXT;
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN ip_address TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;

ALTER TABLE personal_expenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE personal_expenses ADD COLUMN fx_rate_micros INTEGER NOT NULL DEFAULT 1000000;
ALTER TABLE personal_expenses ADD COLUMN voided_at TEXT;
ALTER TABLE personal_expenses ADD COLUMN voided_by INTEGER;
ALTER TABLE personal_expenses ADD COLUMN replaces_id INTEGER;
ALTER TABLE personal_expenses ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE budgets ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE budgets ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE groups ADD COLUMN base_currency TEXT NOT NULL DEFAULT 'USD';

ALTER TABLE group_members ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member'));
ALTER TABLE group_members ADD COLUMN left_at TEXT;

ALTER TABLE shared_expenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE shared_expenses ADD COLUMN fx_rate_micros INTEGER NOT NULL DEFAULT 1000000;
ALTER TABLE shared_expenses ADD COLUMN locked_at TEXT;
ALTER TABLE shared_expenses ADD COLUMN voided_at TEXT;
ALTER TABLE shared_expenses ADD COLUMN voided_by INTEGER;
ALTER TABLE shared_expenses ADD COLUMN adjustment_for_id INTEGER;
ALTER TABLE shared_expenses ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE loans ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE loans ADD COLUMN fx_rate_micros INTEGER NOT NULL DEFAULT 1000000;
ALTER TABLE loans ADD COLUMN voided_at TEXT;
ALTER TABLE loans ADD COLUMN voided_by INTEGER;
ALTER TABLE loans ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE loan_repayments ADD COLUMN voided_at TEXT;
ALTER TABLE loan_repayments ADD COLUMN voided_by INTEGER;

ALTER TABLE goals ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE goals ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE goal_contributions ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE goal_contributions ADD COLUMN fx_rate_micros INTEGER NOT NULL DEFAULT 1000000;
ALTER TABLE goal_contributions ADD COLUMN voided_at TEXT;
ALTER TABLE goal_contributions ADD COLUMN voided_by INTEGER;

ALTER TABLE settlements ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE settlements ADD COLUMN fx_rate_micros INTEGER NOT NULL DEFAULT 1000000;

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key, method, path),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  request_id TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS email_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_keys(expires_at);
CREATE INDEX IF NOT EXISTS idx_personal_expenses_active ON personal_expenses(user_id, voided_at, expense_date);
CREATE INDEX IF NOT EXISTS idx_shared_expenses_active ON shared_expenses(group_id, voided_at, status);
CREATE INDEX IF NOT EXISTS idx_group_members_active ON group_members(group_id, left_at, user_id);

UPDATE group_members
SET role = 'owner'
WHERE EXISTS (
  SELECT 1 FROM groups g
  WHERE g.id = group_members.group_id AND g.created_by = group_members.user_id
);

UPDATE personal_expenses
SET currency = COALESCE((SELECT currency FROM users WHERE users.id = personal_expenses.user_id), 'USD');

UPDATE budgets
SET currency = COALESCE((SELECT currency FROM users WHERE users.id = budgets.user_id), 'USD');

UPDATE loans
SET currency = COALESCE((SELECT currency FROM users WHERE users.id = loans.user_id), 'USD');

UPDATE goals
SET currency = COALESCE((SELECT currency FROM users WHERE users.id = goals.user_id), 'USD');

UPDATE goal_contributions
SET currency = COALESCE((SELECT currency FROM goals WHERE goals.id = goal_contributions.goal_id), 'USD');

UPDATE groups
SET base_currency = COALESCE((SELECT currency FROM users WHERE users.id = groups.created_by), 'USD');

UPDATE shared_expenses
SET currency = COALESCE((SELECT base_currency FROM groups WHERE groups.id = shared_expenses.group_id), 'USD');

UPDATE settlements
SET currency = COALESCE((SELECT base_currency FROM groups WHERE groups.id = settlements.group_id), 'USD');
