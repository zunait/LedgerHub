const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'finance.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let dbInstance = null;
let activeDbPath = null;

function resolveDbPath(overridePath) {
  return overridePath || process.env.DB_PATH || DEFAULT_DB_PATH;
}

/**
 * Opens (or returns the active) SQLite connection with foreign keys enabled
 * and ensures all tables from schema.sql exist.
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
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);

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
};
