import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const folder = resolve('data/backups');
mkdirSync(folder, { recursive: true });
const target = resolve(folder, 'claimpilot-' + new Date().toISOString().replace(/[:.]/g, '-') + '.sqlite');
const db = new DatabaseSync(resolve('data/claimpilot.sqlite'));
try {
  db.exec('PRAGMA busy_timeout=5000');
  db.prepare('VACUUM INTO ?').run(target);
  const check = new DatabaseSync(target, { readOnly: true });
  try {
    const result = check.prepare('PRAGMA integrity_check').get();
    if (result?.integrity_check !== 'ok') throw new Error('Backup integrity check failed');
    console.log('Consistent database backup saved. Existing claims and receipts were preserved.');
  } finally { check.close(); }
} finally { db.close(); }
