import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import {
  resolveDataDir, readPointer, writePointer, changeDataLocation, pointerPath, DB_FILE
} from '../server/dataLocation.js';

function sandbox(withExec = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexstaff-loc-'));
  const pd = path.join(root, 'ProgramData');
  const drive = path.join(root, 'D');
  fs.mkdirSync(pd);
  fs.mkdirSync(drive);
  const env = { NEXSTAFF_PROGRAMDATA: pd, NEXSTAFF_DRIVES: `${drive}${path.sep},${path.join(root, 'C')}${path.sep}` };
  if (withExec) env.NEXSTAFF_EXEC_PATH = path.join(root, 'NexStaff', 'App', 'NexStaff.exe');
  return { root, pd, drive, env, newDefault: path.join(root, 'NexStaff', 'Data'), log: () => {} };
}

function makeDb(dir, value, wal = false) {
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'backups', 'monthly_backup_2026_01.sqlite'), 'b');
  // Build the DB elsewhere and copy db + -wal while still open, so the row can live only in the WAL
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'nexstaff-stage-'));
  const d = new Database(path.join(stage, DB_FILE));
  d.pragma('journal_mode = WAL');
  d.pragma('wal_autocheckpoint = 0');
  d.exec('CREATE TABLE t (v TEXT)');
  d.pragma('wal_checkpoint(TRUNCATE)');
  d.exec(`INSERT INTO t VALUES ('${value}')`);
  if (!wal) d.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(path.join(stage, DB_FILE), path.join(dir, DB_FILE));
  if (wal) fs.copyFileSync(path.join(stage, `${DB_FILE}-wal`), path.join(dir, `${DB_FILE}-wal`));
  d.close();
  return dir;
}
const legacyDb = (pd) => path.join(pd, 'NexStaff', 'database');
const readV = (dir) => {
  const d = new Database(path.join(dir, DB_FILE), { readonly: true });
  try { return d.prepare('SELECT v FROM t').get().v; } finally { d.close(); }
};

test('default is <parent of the install dir>/Data and no pointer is written', async () => {
  const s = sandbox();
  const r = await resolveDataDir({ env: s.env, log: s.log });
  assert.equal(r.dataDir, s.newDefault);
  assert.equal(r.source, 'default');
  assert.equal(readPointer(s.env), null);
  assert.ok(fs.existsSync(s.newDefault));
});

test('install under an unwritable parent (Program Files) falls back to the previous default', async () => {
  const s = sandbox();
  // the parent of the install dir is a plain file, so <parent>/Data cannot be created
  const blocker = path.join(s.root, 'Program Files');
  fs.writeFileSync(blocker, 'x');
  const env = { ...s.env, NEXSTAFF_EXEC_PATH: path.join(blocker, 'NexStaff', 'NexStaff.exe') };
  const r = await resolveDataDir({ env, log: s.log });
  assert.equal(r.dataDir, path.join(s.drive, 'NexStaff Data'));
});

test('without a packaged exe path the previous default applies; the last drive is the fallback', async () => {
  const s = sandbox(false);
  const env = { ...s.env, NEXSTAFF_DRIVES: `${path.join(s.root, 'missing')}${path.sep},${path.join(s.root, 'C')}${path.sep}` };
  const r = await resolveDataDir({ env, log: s.log });
  assert.equal(r.dataDir, path.join(s.root, 'C', 'NexStaff Data'));
});

test('migrates the ProgramData database incl. WAL-only data; old folder renamed', async () => {
  const s = sandbox();
  const old = makeDb(legacyDb(s.pd), 'old', true);
  assert.ok(fs.existsSync(path.join(old, `${DB_FILE}-wal`)), 'row should be in the WAL');
  const lines = [];
  const r = await resolveDataDir({ env: s.env, log: (m) => lines.push(m) });
  assert.equal(r.migration.migrated, true);
  assert.equal(r.dataDir, s.newDefault);
  assert.equal(readV(r.dataDir), 'old');
  assert.ok(fs.existsSync(path.join(r.dataDir, 'backups', 'monthly_backup_2026_01.sqlite')));
  assert.ok(!fs.existsSync(old), 'old folder renamed');
  assert.ok(fs.readdirSync(path.join(s.pd, 'NexStaff')).some((n) => n.startsWith('database_migrated_')));
  assert.ok(lines.length >= 5, 'each step is logged');
});

for (const which of ['D', 'C']) {
  test(`migrates from the old ${which}: NexStaff Data default`, async () => {
    const s = sandbox();
    const old = makeDb(path.join(which === 'D' ? s.drive : path.join(s.root, 'C'), 'NexStaff Data'), `from-${which}`);
    const r = await resolveDataDir({ env: s.env, log: s.log });
    assert.equal(r.migration.migrated, true);
    assert.equal(readV(r.dataDir), `from-${which}`);
    assert.ok(!fs.existsSync(old));
    assert.ok(fs.readdirSync(path.dirname(old)).some((n) => n.startsWith('NexStaff Data_migrated_')));
  });
}

test('migrates from an existing pointer target and retires the old-default pointer', async () => {
  const s = sandbox();
  const old = makeDb(path.join(s.drive, 'NexStaff Data'), 'ptr');
  writePointer(old, s.env);
  const r = await resolveDataDir({ env: s.env, log: s.log });
  assert.equal(r.migration.migrated, true);
  assert.equal(r.dataDir, s.newDefault);
  assert.equal(readV(r.dataDir), 'ptr');
  assert.equal(readPointer(s.env), null);
});

test('a custom pointer is an override; without it D beats ProgramData', async () => {
  const s = sandbox();
  const custom = makeDb(path.join(s.root, 'custom'), 'ptr');
  makeDb(path.join(s.drive, 'NexStaff Data'), 'dd');
  makeDb(legacyDb(s.pd), 'pd');
  writePointer(custom, s.env);
  const r = await resolveDataDir({ env: s.env, log: s.log });
  assert.equal(r.source, 'pointer');
  assert.equal(r.dataDir, custom);
  fs.rmSync(pointerPath(s.env));
  const r2 = await resolveDataDir({ env: s.env, log: s.log });
  assert.equal(readV(r2.dataDir), 'dd');
});

test('never overwrites an existing destination database', async () => {
  const s = sandbox();
  const old = makeDb(legacyDb(s.pd), 'old');
  makeDb(s.newDefault, 'new');
  const lines = [];
  const r = await resolveDataDir({ env: s.env, log: (m) => lines.push(m) });
  assert.equal(r.migration.migrated, false);
  assert.equal(r.migration.reason, 'destination-exists');
  assert.ok(lines.some((l) => l.startsWith('WARNING')));
  assert.equal(readV(s.newDefault), 'new');
  assert.ok(fs.existsSync(old), 'old folder untouched');
});

test('the saved pointer is respected', async () => {
  const s = sandbox();
  const custom = path.join(s.root, 'elsewhere');
  writePointer(custom, s.env);
  assert.ok(fs.existsSync(pointerPath(s.env)));
  const r = await resolveDataDir({ env: s.env, log: s.log });
  assert.equal(r.dataDir, custom);
  assert.equal(r.source, 'pointer');
});

test('change location copies the data, saves the pointer and keeps the original', async () => {
  const s = sandbox();
  const cur = path.join(s.root, 'cur');
  fs.mkdirSync(path.join(cur, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(cur, 'backups', 'x.sqlite'), 'b');
  const live = new Database(path.join(cur, DB_FILE));
  live.pragma('journal_mode = WAL');
  live.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('live')");
  const target = path.join(s.root, 'new place');
  const res = await changeDataLocation(live, cur, target, { env: s.env, log: s.log });
  assert.equal(res.dataDir, target);
  assert.equal(readPointer(s.env), target);
  const copy = new Database(path.join(target, DB_FILE), { readonly: true });
  assert.equal(copy.prepare('SELECT v FROM t').get().v, 'live');
  copy.close();
  assert.ok(fs.existsSync(path.join(target, 'backups', 'x.sqlite')));
  assert.ok(fs.existsSync(path.join(cur, DB_FILE)), 'original kept');
  await assert.rejects(() => changeDataLocation(live, cur, target, { env: s.env, log: s.log }), /already contains/);
  await assert.rejects(() => changeDataLocation(live, cur, 'relative', { env: s.env, log: s.log }), /absolute/);
  live.close();
});
