const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DB_DIR, 'finance.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let dbInstance = null;

/**
 * Opens (or returns the singleton) SQLite connection with foreign keys enabled
 * and ensures all tables from schema.sql exist.
 */
function initDb(dbFilePath = DB_PATH) {
  if (dbInstance && dbFilePath === DB_PATH) {
    return dbInstance;
  }

  const dir = path.dirname(dbFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbFilePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);

  if (dbFilePath === DB_PATH) {
    dbInstance = db;
  }
  return db;
}

/**
 * Returns the initialized database connection.
 */
function getDb() {
  return initDb();
}

module.exports = {
  initDb,
  getDb,
  DB_PATH,
};
