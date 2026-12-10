import { testDbPath } from './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';

const { db } = await import('../server/db.js');
const svc = await import('../server/backupService.js');
const sec = await import('../server/backupSecurity.js');
const crypt = await import('../server/backupCrypto.js');
const logic = await import('../server/backupLogic.js');
const { slimDatabase } = await import('../server/dbSlim.js');
const { preUpgradeSnapshotIfNeeded } = await import('../server/preUpgrade.js');
const { default: systemRoutes } = await import('../features/settings/backend/systemRoutes.js');

const root = path.join(path.dirname(testDbPath), 'backups');
fs.mkdirSync(root, { recursive: true });
let server, base;
const origLog = console.log, origErr = console.error;
before(async () => {
  console.log = console.error = () => {};
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary) VALUES ('BX1', 'Backup Person', 'Ops', 'Staff', '2024-01-01', 100000)`).run();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { username: 'admin', role: 'Super Administrator' }; next(); });
  app.use('/api', systemRoutes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = origLog; console.error = origErr;
  await new Promise((r) => server.close(r));
});
const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
const tmpDir = (n) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); return d; };

test('encrypt / decrypt round trip, header layout, wrong password and tampering are rejected', async () => {
  const dir = tmpDir('crypto');
  const plain = path.join(dir, 'p.bin');
  const data = Buffer.alloc(300000, 'nexstaff');
  fs.writeFileSync(plain, data);
  const kdfSalt = Buffer.from('0123456789abcdef');
  const master = await crypt.deriveMaster('correct horse', kdfSalt);
  await crypt.encryptFile(plain, path.join(dir, 'p.enc'), { master, kdfSalt });
  const enc = fs.readFileSync(path.join(dir, 'p.enc'));
  assert.equal(enc.subarray(0, 4).toString(), 'NXBK');
  assert.equal(enc[4], 1);
  assert.ok(enc.length >= data.length + crypt.HEADER_LEN);
  assert.ok(!enc.includes(Buffer.from('nexstaffnexstaff')));
  await crypt.decryptFile(path.join(dir, 'p.enc'), path.join(dir, 'out.bin'), { password: 'correct horse' });
  assert.ok(fs.readFileSync(path.join(dir, 'out.bin')).equals(data));
  await assert.rejects(crypt.decryptFile(path.join(dir, 'p.enc'), path.join(dir, 'bad.bin'), { password: 'wrong password' }), crypt.WrongPasswordError);
  assert.ok(!fs.existsSync(path.join(dir, 'bad.bin')));
  enc[enc.length - 5] ^= 1;
  fs.writeFileSync(path.join(dir, 'tampered.enc'), enc);
  await assert.rejects(crypt.decryptFile(path.join(dir, 'tampered.enc'), path.join(dir, 't.bin'), { password: 'correct horse' }), crypt.WrongPasswordError);
  const v = await crypt.makeVerifier('secret123');
  assert.ok(await crypt.checkVerifier('secret123', v));
  assert.ok(!(await crypt.checkVerifier('secret124', v)));
});

test('gz backup restores through the API (legacy .sqlite still works)', async () => {
  const dir = tmpDir('daily');
  const file = await svc.createCompressedBackup(dir, 'nexstaff_daily_2030-01-01.sqlite');
  assert.ok(file.endsWith('.sqlite.gz'));
  assert.ok(!fs.existsSync(file.replace(/\.gz$/, '')));
  assert.ok(fs.statSync(file).size > 0);
  const r = await post('/api/restore', { fileName: 'daily/nexstaff_daily_2030-01-01.sqlite.gz' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.integrityCheck, 'ok');
  assert.ok(fs.readdirSync(root).every((f) => !f.startsWith('restore_tmp_')));
  // legacy plain file
  const legacy = path.join(dir, 'nexstaff_daily_2029-01-01.sqlite');
  fs.writeFileSync(legacy, zlib.gunzipSync(fs.readFileSync(file)));
  assert.equal((await post('/api/restore', { fileName: 'daily/nexstaff_daily_2029-01-01.sqlite' })).status, 200);
});

test('encrypted backups: off until a password is set, verifier only, restore needs the password', async () => {
  assert.equal(sec.getEncryptionStatus().enabled, false);
  const plainOne = await svc.createCompressedBackup(tmpDir('manual'), 'nexstaff_backup_2030-01-02T10-00-00-000Z.sqlite');
  assert.ok(plainOne.endsWith('.sqlite.gz'));

  assert.equal((await post('/api/backups/encryption/enable', { password: 'short', confirm: 'short' })).status, 400);
  assert.equal((await post('/api/backups/encryption/enable', { password: 'longenough1', confirm: 'different12' })).status, 400);
  const on = await post('/api/backups/encryption/enable', { password: 'longenough1', confirm: 'longenough1' });
  assert.equal(on.status, 200);
  assert.equal(on.json.enabled, true);
  const stored = JSON.stringify(db.prepare(`SELECT key, value FROM app_state WHERE key LIKE 'backup_enc_%'`).all());
  assert.ok(!stored.includes('longenough1'));

  const dir = tmpDir('daily');
  const file = await svc.createCompressedBackup(dir, 'nexstaff_daily_2030-01-03.sqlite');
  assert.ok(file.endsWith('.sqlite.gz.enc'));
  const rel = 'daily/nexstaff_daily_2030-01-03.sqlite.gz.enc';
  const none = await post('/api/restore', { fileName: rel });
  assert.equal(none.status, 400);
  assert.equal(none.json.needsPassword, true);
  const bad = await post('/api/restore', { fileName: rel, password: 'not-the-password' });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.needsPassword, true);
  const ok = await post('/api/restore', { fileName: rel, password: 'longenough1' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.integrityCheck, 'ok');

  // changing the password: new backups use it, old ones still need the old one
  assert.equal((await post('/api/backups/encryption/change', { oldPassword: 'nope-nope-1', newPassword: 'another-pass1', confirm: 'another-pass1' })).status, 400);
  assert.equal((await post('/api/backups/encryption/change', { oldPassword: 'longenough1', newPassword: 'another-pass1', confirm: 'another-pass1' })).status, 200);
  const file2 = await svc.createCompressedBackup(dir, 'nexstaff_daily_2030-01-04.sqlite');
  await crypt.decryptFile(file2, path.join(dir, 'x.gz'), { password: 'another-pass1' });
  await assert.rejects(crypt.decryptFile(file2, path.join(dir, 'y.gz'), { password: 'longenough1' }), crypt.WrongPasswordError);
  await crypt.decryptFile(file, path.join(dir, 'z.gz'), { password: 'longenough1' });
  for (const f of ['x.gz', 'z.gz']) fs.rmSync(path.join(dir, f), { force: true });

  // after a restart without key protection the key must be re-entered, otherwise backups fail loudly (never plain)
  sec._forgetKey();
  assert.equal(sec.getEncryptionStatus().keyAvailable, false);
  await assert.rejects(svc.createCompressedBackup(dir, 'nexstaff_daily_2030-01-05.sqlite'), /key is not loaded/);
  assert.equal((await post('/api/backups/encryption/unlock', { password: 'wrong-wrong-1' })).status, 400);
  assert.equal((await post('/api/backups/encryption/unlock', { password: 'another-pass1' })).status, 200);
  assert.ok((await svc.createCompressedBackup(dir, 'nexstaff_daily_2030-01-05.sqlite')).endsWith('.enc'));
});

test('restore test: passes on a good (encrypted) backup, fails on corrupt or implausible ones', async () => {
  const dir = tmpDir('monthly');
  const good = await svc.createCompressedBackup(dir, 'monthly_backup_2030_01.sqlite'); // encrypted: key is active from the test above
  const pass = await svc.runRestoreTest(good);
  assert.equal(pass.ok, true, pass.message);
  assert.ok(pass.counts.employees.backup >= 1);
  assert.ok(fs.readdirSync(dir).every((f) => !f.startsWith('restoretest_')));
  assert.equal(svc.getBackupStatus().restoreTest.ok, true);

  // corrupt: random bytes in a .gz.enc shell
  const junk = path.join(dir, 'monthly_backup_2030_02.sqlite.gz.enc');
  fs.writeFileSync(junk, Buffer.concat([Buffer.from('NXBK'), Buffer.alloc(200, 7)]));
  const fail1 = await svc.runRestoreTest(junk);
  assert.equal(fail1.ok, false);
  assert.equal(svc.getBackupStatus().restoreTest.ok, false);

  // plausible file but the tables are empty while the live database has data
  const emptyPath = path.join(dir, 'monthly_backup_2030_03.sqlite');
  const e = new Database(emptyPath);
  e.exec('CREATE TABLE employees (id INTEGER PRIMARY KEY); CREATE TABLE attendance_punches (id INTEGER PRIMARY KEY);');
  e.close();
  const fail2 = await svc.runRestoreTest(emptyPath);
  assert.equal(fail2.ok, false);
  assert.match(fail2.message, /employees/);
  for (const f of ['monthly_backup_2030_01.sqlite.gz.enc', 'monthly_backup_2030_02.sqlite.gz.enc', 'monthly_backup_2030_03.sqlite']) fs.rmSync(path.join(dir, f), { force: true });
});

test('weekly backups: Sundays only, newest 12 kept', () => {
  const dir = path.join(root, 'weekly');
  fs.rmSync(dir, { recursive: true, force: true });
  const daily = path.join(tmpDir('daily'), 'seed.sqlite.gz');
  fs.writeFileSync(daily, 'x');
  assert.equal(svc.weeklyCopy(daily, new Date(2031, 0, 6)), null); // a Monday
  for (let i = 0; i < 14; i++) assert.ok(svc.weeklyCopy(daily, new Date(2031, 0, 5 + 7 * i))); // Sundays
  const kept = fs.readdirSync(dir).filter(logic.isWeeklyFile).sort();
  assert.equal(kept.length, 12);
  assert.equal(kept[0], 'nexstaff_weekly_2031-01-19.sqlite.gz');
  assert.equal(logic.describeBackup('weekly/' + kept[0]).type, 'Weekly');
  fs.rmSync(daily, { force: true });
});

test('legacy pre-update folders and plain backups are converted, newest 3 pre-update kept', async () => {
  // fresh, unencrypted state for a deterministic file layout
  await sec.disableEncryption('another-pass1');
  const mk = (rel) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const d = new Database(f);
    d.exec('CREATE TABLE t (a); INSERT INTO t VALUES (1);');
    d.close();
    return f;
  };
  for (const ts of ['20260101_010101', '20260102_010101', '20260103_010101']) mk(`preupgrade_${ts}/nexstaff.sqlite`);
  for (const ts of ['20260104_010101', '20260105_010101']) mk(`preupgrade/preupgrade_${ts}/nexstaff.sqlite`);
  const plainDaily = mk('daily/nexstaff_daily_2031-05-05.sqlite');
  const r = await svc.compressLegacyBackups();
  assert.ok(r.files >= 6);
  assert.deepEqual(fs.readdirSync(root).filter((f) => /^preupgrade_/.test(f)), []);
  const pre = fs.readdirSync(path.join(root, 'preupgrade')).filter((f) => !f.endsWith('.tmp'));
  assert.deepEqual(pre.sort(), [
    'nexstaff_preupgrade_2026-01-03_010101.sqlite.gz', 'nexstaff_preupgrade_2026-01-04_010101.sqlite.gz', 'nexstaff_preupgrade_2026-01-05_010101.sqlite.gz'
  ]);
  assert.ok(!fs.existsSync(plainDaily) && fs.existsSync(`${plainDaily}.gz`));
  const again = await svc.compressLegacyBackups(); // idempotent
  assert.equal(again.files, 0);
  assert.equal(logic.legacyPreupgradeName('preupgrade_20261108_144534'), 'nexstaff_preupgrade_2026-11-08_144534.sqlite');
  assert.equal(logic.describeBackup('preupgrade/nexstaff_preupgrade_2026-01-05_010101.sqlite.gz').type, 'Before update');
  assert.equal(logic.describeBackup('nexstaff_backup_2030-01-02T10-00-00-000Z.sqlite.gz').type, 'Manual');
  assert.equal(logic.describeBackup('monthly/monthly_backup_2026_11.sqlite.gz').label, 'Monthly backup, Nov 2026');
});

test('pre-update backup is taken by the app itself on the first start after a version change', () => {
  const dbFile = path.join(root, 'pu', 'nexstaff.sqlite');
  fs.mkdirSync(path.join(root, 'pu', 'backups'), { recursive: true });
  const d = new Database(dbFile);
  d.exec('CREATE TABLE schema_migrations (version INTEGER); INSERT INTO schema_migrations VALUES (1);');
  const stateFile = path.join(root, 'pu', 'backups', 'backup-status.json');
  assert.equal(preUpgradeSnapshotIfNeeded(d, dbFile, '1.0.0'), null); // first ever start
  fs.writeFileSync(stateFile, JSON.stringify({ appVersion: '1.0.0' }));
  assert.equal(preUpgradeSnapshotIfNeeded(d, dbFile, '1.0.0'), null); // same version
  const snap = preUpgradeSnapshotIfNeeded(d, dbFile, '1.1.0', new Date(2026, 10, 8, 14, 45, 34));
  assert.ok(snap && fs.existsSync(snap));
  assert.equal(path.basename(snap), 'nexstaff_preupgrade_2026-11-08_144534.sqlite');
  assert.equal(preUpgradeSnapshotIfNeeded(d, dbFile, '1.1.0'), null); // only once per version
  d.close();
});

test('slimming is idempotent: raw_data cleared, old resolved unmatched purged, duplicate index dropped', () => {
  const f = path.join(root, 'slim.sqlite');
  const d = new Database(f);
  d.exec(`
    CREATE TABLE attendance_punches (id INTEGER PRIMARY KEY, raw_data TEXT, verify_method TEXT);
    CREATE TABLE unmatched_punches (id INTEGER PRIMARY KEY, pin TEXT, timestamp TEXT, resolved_at TEXT);
    CREATE INDEX idx_unmatched_pin_ts ON unmatched_punches(pin, timestamp);
    INSERT INTO attendance_punches (raw_data, verify_method) VALUES ('{"employeeCode":"E1","rawData":"1\\t2025"}', 'face'), ('{"rawLine":"PDF LINE 1"}', 'other'), ('{"a":1}', NULL), (NULL, 'face');
    INSERT INTO unmatched_punches (pin, timestamp, resolved_at) VALUES ('1','t', datetime('now','-40 days')), ('2','t', datetime('now','-2 days')), ('3','t', NULL);
  `);
  const first = slimDatabase(d);
  assert.deepEqual(first, { rawDataCleared: 2, unmatchedPurged: 1, indexesDropped: 1 });
  assert.deepEqual(d.prepare('SELECT raw_data FROM attendance_punches ORDER BY id').all().map((r) => r.raw_data), [null, 'PDF LINE 1', '{"a":1}', null]);
  assert.equal(d.prepare('SELECT COUNT(*) c FROM unmatched_punches').get().c, 2);
  const second = slimDatabase(d);
  assert.equal(second.unmatchedPurged, 0);
  assert.equal(second.indexesDropped, 0);
  assert.equal(second.rawDataCleared, 0);
  d.close();
});
