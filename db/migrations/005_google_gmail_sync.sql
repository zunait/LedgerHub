PRAGMA foreign_keys = ON;

ALTER TABLE users ADD COLUMN google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
  ON users (google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS gmail_connections (
  user_id INTEGER PRIMARY KEY,
  gmail_email TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  encrypted_access_token TEXT,
  token_expires_at TEXT,
  scope TEXT NOT NULL DEFAULT '',
  auto_sync_enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS gmail_synced_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  gmail_message_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  sender TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('imported', 'ignored', 'failed')),
  is_subscription INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER,
  currency TEXT,
  category TEXT,
  expense_id INTEGER,
  recurring_id INTEGER,
  ai_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, gmail_message_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (expense_id) REFERENCES personal_expenses(id) ON DELETE SET NULL,
  FOREIGN KEY (recurring_id) REFERENCES recurring_expenses(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_gmail_synced_user_created
  ON gmail_synced_emails (user_id, created_at DESC);
