import { testDbPath } from './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const { db } = await import('../server/db.js');
const { default: systemRoutes } = await import('../features/settings/backend/systemRoutes.js');

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', systemRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => server.close(r)));

const tables = () => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));

test('restoring an old-schema backup re-applies latest migrations', async () => {
  const backupDir = path.join(path.dirname(testDbPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const file = path.join(backupDir, 'old_schema.sqlite');
  const old = new Database(file);
  old.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE configurations (id INTEGER PRIMARY KEY, paid_leave_per_month REAL, updated_at TEXT);
    CREATE TABLE payroll_items (id INTEGER PRIMARY KEY);
    CREATE TABLE payrolls (id INTEGER PRIMARY KEY);
    CREATE TABLE employees (id INTEGER PRIMARY KEY);
    CREATE TABLE attendance (id INTEGER PRIMARY KEY);
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT, must_change_password INTEGER DEFAULT 0);
    INSERT INTO configurations (id, paid_leave_per_month) VALUES (1, 2);
  `);
  const names = ['a','b','c','d','e','f','g'];
  names.forEach((n, i) => old.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(i + 1, n));
  old.close();

  const res = await fetch(base + '/api/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: 'old_schema.sqlite' })
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.migrationsOk, true);
  assert.equal(json.integrityCheck, 'ok');
  const t = tables();
  for (const name of ['audit_log', 'holidays', 'leave_types', 'leave_balances', 'attendance_adjustments', 'sessions']) {
    assert.ok(t.has(name), `missing table ${name}`);
  }
  assert.equal(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v, 28);
});
