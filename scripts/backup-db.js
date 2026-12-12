#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'finance.db');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DB_PATH), 'backups');
const KEEP_COUNT = Math.max(1, Number(process.env.BACKUP_KEEP || 14));

if (!fs.existsSync(DB_PATH)) {
  console.error(`Database not found at ${DB_PATH}`);
  process.exit(1);
}

fs.mkdirSync(BACKUP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const targetFile = path.join(BACKUP_DIR, `finance-${stamp}.db`);

const db = new DatabaseSync(DB_PATH);
try {
  const escaped = targetFile.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);
} finally {
  db.close();
}

const files = fs
  .readdirSync(BACKUP_DIR)
  .filter((f) => f.startsWith('finance-') && f.endsWith('.db'))
  .sort()
  .reverse();

for (const stale of files.slice(KEEP_COUNT)) {
  fs.unlinkSync(path.join(BACKUP_DIR, stale));
}

console.log(`Backup written: ${targetFile} (retained ${Math.min(files.length, KEEP_COUNT)} snapshots)`);
