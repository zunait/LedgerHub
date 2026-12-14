const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ensureDemoAccount } = require('../services/demoAccount');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'finance.db');
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

let dbInstance = null;
let activeDbPath = null;

function resolveDbPath(overridePath) {
  return overridePath || process.env.DB_PATH || DEFAULT_DB_PATH;
}

/**
 * Creates a snapshot copy before applying pending migrations to a live file DB.
 */
function createPreMigrationBackup(db, targetPath) {
  if (!targetPath || targetPath === ':memory:' || !fs.existsSync(targetPath)) {
    return null;
  }
  const stat = fs.statSync(targetPath);
  if (stat.size === 0) return null;

  const backupDir = path.join(path.dirname(targetPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `pre-migration-${stamp}.db`);
  const escaped = backupPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);
  return backupPath;
}

function listMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function tableExists(db, tableName) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

/**
 * Ensures schema_migrations exists and applies any pending versioned SQL migrations.
 */
function runMigrations(db, targetPath) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       id TEXT PRIMARY KEY,
       applied_at TEXT NOT NULL DEFAULT (datetime('now'))
     );`
  );

  const files = listMigrationFiles();
  const appliedRows = db.prepare('SELECT id FROM schema_migrations').all();
  const applied = new Set(appliedRows.map((r) => r.id));

  // Bootstrap pre-migration legacy databases cleanly at 001_initial_schema.sql
  if (
    !applied.has('001_initial_schema.sql') &&
    tableExists(db, 'users') &&
    files.includes('001_initial_schema.sql')
  ) {
    const initialSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '001_initial_schema.sql'), 'utf8');
    db.exec(initialSql);
    const userCols = db.prepare('PRAGMA table_info(users)').all();
    if (!userCols.some((c) => c.name === 'currency')) {
      db.exec("ALTER TABLE users ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';");
    }
    const loanCols = db.prepare('PRAGMA table_info(loans)').all();
    if (!loanCols.some((c) => c.name === 'repaid_cents')) {
      db.exec('ALTER TABLE loans ADD COLUMN repaid_cents INTEGER NOT NULL DEFAULT 0;');
      db.exec("UPDATE loans SET repaid_cents = amount_cents WHERE status = 'repaid';");
    }
    db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('001_initial_schema.sql');
    applied.add('001_initial_schema.sql');
  }

  const pending = files.filter((file) => !applied.has(file));
  if (pending.length === 0) return;

  if (tableExists(db, 'users')) {
    createPreMigrationBackup(db, targetPath);
  }

  for (const file of pending) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run(file);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
}

/**
 * Runs a callback inside an immediate SQLite transaction for atomic concurrency safety.
 */
function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {}
    throw err;
  }
}

/**
 * Opens (or returns the active) SQLite connection with foreign keys enabled
 * and runs pending versioned SQL migrations.
 */
function initDb(dbFilePath) {
  const targetPath = resolveDbPath(dbFilePath);
  if (dbInstance && activeDbPath === targetPath) {
    return dbInstance;
  }

  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }

  const dir = path.dirname(targetPath);
  if (targetPath !== ':memory:' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');

  runMigrations(db, targetPath);

  if (targetPath !== ':memory:' && !process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test') {
    ensureDemoAccount(db);
  }

  dbInstance = db;
  activeDbPath = targetPath;
  return db;
}

/**
 * Returns the initialized database connection.
 */
function getDb() {
  return initDb();
}

/**
 * Closes the active database connection (useful for clean test teardown).
 */
function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    activeDbPath = null;
  }
}

module.exports = {
  initDb,
  getDb,
  closeDb,
  withTransaction,
  listMigrationFiles,
};
