import { testDbPath } from './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {
  dailyFileName, msUntilNextRun, needsCatchUp, selectOldestToPrune, selectMonthlyToPrune, backupHealth,
  isDailyFile, isPreupgradeFile, preupgradeFileName, monthlyFileName
} from '../server/backupLogic.js';

const { db } = await import('../server/db.js');
const svc = await import('../server/backupService.js');
const { whenJobsIdle } = await import('../server/jobs.js');
const bdir = path.join(path.dirname(testDbPath), 'backups');
const H = 3600 * 1000;

test('schedule: next 23:30 local, rolls to tomorrow after it', () => {
  assert.equal(msUntilNextRun(new Date(2026, 0, 5, 23, 0, 0)), 30 * 60 * 1000);
  assert.equal(msUntilNextRun(new Date(2026, 0, 5, 23, 30, 0)), 24 * H);
  assert.equal(msUntilNextRun(new Date(2026, 0, 5, 0, 0, 0)), 23.5 * H);
  assert.equal(dailyFileName(new Date(2026, 2, 9, 23, 30)), 'nexstaff_daily_2026-03-09.sqlite');
});

test('catch-up after downtime: only when none or older than 24 h; health thresholds', () => {
  const now = Date.now();
  assert.equal(needsCatchUp(NaN, now), true);
  assert.equal(needsCatchUp(now - 23 * H, now), false);
  assert.equal(needsCatchUp(now - 25 * H, now), true);
  const iso = (ms) => new Date(ms).toISOString();
  assert.equal(backupHealth({ lastOkAt: iso(now - 2 * H) }, now).state, 'ok');
  assert.equal(backupHealth({ lastOkAt: iso(now - 37 * H) }, now).state, 'warning');
  assert.equal(backupHealth({}, now).state, 'warning');
  assert.equal(backupHealth({ lastOkAt: iso(now - H), lastErrorAt: iso(now), lastError: 'x' }, now).state, 'failed');
  assert.equal(backupHealth({ lastOkAt: iso(now), lastErrorAt: iso(now - H) }, now).state, 'ok');
});

test('retention helpers: 30 dailies, 5 pre-upgrade, 96 months', () => {
  const dailies = Array.from({ length: 35 }, (_, i) => dailyFileName(new Date(2026, 0, 1 + i)));
  const drop = selectOldestToPrune([...dailies, 'other.sqlite'], isDailyFile, 30);
  assert.deepEqual(drop, dailies.slice(0, 5));
  const pre = Array.from({ length: 7 }, (_, i) => preupgradeFileName(new Date(2026, 0, 1 + i, 10, 0, 0)));
  assert.equal(selectOldestToPrune(pre, isPreupgradeFile, 5).length, 2);
  const m = [new Date(2018, 4, 1), new Date(2018, 5, 1), new Date(2026, 5, 1)].map(monthlyFileName);
  assert.deepEqual(selectMonthlyToPrune(m, 4), []);
});

test('daily backup job: file + integrity + status + audit; prunes to 30; monthly files moved', async () => {
  fs.mkdirSync(bdir, { recursive: true });
  fs.writeFileSync(path.join(bdir, 'monthly_backup_2025_01.sqlite'), 'x');
  assert.equal(svc.migrateMonthlyFiles(), 1);
  assert.ok(fs.existsSync(path.join(bdir, 'monthly', 'monthly_backup_2025_01.sqlite')));

  const daily = path.join(bdir, 'daily');
  fs.mkdirSync(daily, { recursive: true });
  for (let i = 0; i < 33; i++) fs.writeFileSync(path.join(daily, dailyFileName(new Date(2020, 0, 1 + i))), 'x');
  const { done } = svc.startDailyBackupJob('test');
  await done; await whenJobsIdle();
  const st = svc.getBackupStatus();
  assert.equal(st.state, 'ok');
  assert.equal(st.lastFile, dailyFileName(new Date()) + '.gz');
  assert.equal(fs.readdirSync(daily).filter(isDailyFile).length, 30);
  assert.ok(fs.existsSync(path.join(daily, st.lastFile)));
  assert.ok(db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action = 'backup.daily'`).get().c >= 1);
});

test('pre-upgrade backups keep the last 3', async () => {
  for (let i = 0; i < 7; i++) await svc.runPreupgradeBackup(new Date(2026, 0, 1 + i, 9, 0, 0));
  assert.equal(fs.readdirSync(path.join(bdir, 'preupgrade')).filter(isPreupgradeFile).length, 3);
});

test('monthly retention keeps the newest N x 12 files (4 and 2 years)', () => {
  const files = [];
  for (let i = 0; i < 70; i++) { const d = new Date(2020, i, 1); files.push(monthlyFileName(d)); }
  files.push('other.txt');
  const drop4 = selectMonthlyToPrune(files, 4);
  assert.equal(drop4.length, 70 - 48);
  assert.deepEqual([...drop4].sort(), files.slice(0, 22).sort());
  assert.ok(!drop4.includes(files[69]) && !drop4.includes(files[22]));
  const drop2 = selectMonthlyToPrune(files, 2);
  assert.equal(drop2.length, 70 - 24);
  assert.ok(drop2.includes(files[45]) && !drop2.includes(files[46]));
  assert.deepEqual(selectMonthlyToPrune(files.slice(0, 20), 2), []);
});
