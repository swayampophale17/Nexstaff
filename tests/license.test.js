import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NEXSTAFF_ALLOW_BROWSER = '';
const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-lic-'));
process.env.NEXSTAFF_LICENSE_MARKER = path.join(markerDir, 'marker.json');
delete process.env.NEXSTAFF_LICENSE_DEV;

const { db } = await import('../server/db.js');
const L = await import('../server/licenseLogic.js');
const { license } = await import('../server/licenseService.js');
const { default: licenseRoutes } = await import('../server/licenseRoutes.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { default: authRoutes } = await import('../features/auth/backend/authRoutes.js');
const { licenseLockGate, isLockAllowedPath } = await import('../server/licenseService.js');
const { importDeviceUsers } = await import('../features/attendance/backend/admsCommandService.js');
const { runDailyBackup } = await import('../server/backupService.js');
const { default: employeeRoutes } = await import('../features/employees/backend/employeeRoutes.js');
const { default: payrollRoutes } = await import('../features/payroll/backend/payrollRoutes.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { default: systemRoutes } = await import('../features/settings/backend/systemRoutes.js');
const { createUpdateRouter } = await import('../server/updateReceiver.js');
const { whenJobsIdle } = await import('../server/jobs.js');
const { hashPassword } = await import('../features/auth/backend/authLogic.js');

const DAY = 86400000;
const T0 = new Date(2026, 5, 1, 10, 0, 0).getTime();
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const CODE = L.computeMachineCode('guid-aaa', '1234-ABCD');
const OTHER = L.computeMachineCode('guid-bbb', '1234-ABCD');

let clock = T0;
license.d.now = () => clock;
license.d.publicKeyPem = pubPem;
license.d.machineCode = CODE;

const mkLic = (over = {}) => JSON.stringify(L.signLicense(L.buildPayload({
  licenseId: 'NX-TEST', customerName: 'Test Shop', machineCode: CODE, plan: 'Standard',
  issuedAt: '2026-06-01', expiresAt: null, supportUntil: '2027-06-01', ...over
}), privPem));
const verify = (text, today = '2026-06-01', code = CODE) => L.verifyLicenseText(text, { publicKeyPem: pubPem, machineCode: code, todayStr: today });
const resetLicenseState = () => {
  db.prepare(`DELETE FROM app_state WHERE key LIKE 'license_%'`).run();
  fs.rmSync(process.env.NEXSTAFF_LICENSE_MARKER, { force: true });
};

const { ensureDeskSecret, deskKeyDir, makeBinding } = await import('../server/deskKey.js');
const BIND = makeBinding(ensureDeskSecret(deskKeyDir()), 'd'.repeat(32)); // genuine desktop binding
let server, base, adminTok;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/iclock', admsRoutes);
  app.use('/api', requireAuth);
  app.use('/api', licenseLockGate); // same order as server.js
  app.use('/api/auth', authRoutes);
  app.use('/api/license', licenseRoutes);
  app.use('/api/employees', employeeRoutes);
  app.use('/api/payroll', payrollRoutes);
  app.use('/api/admin/update', createUpdateRouter({ dataDir: markerDir, getVersion: () => '1.1.9', isBusy: () => false, publicKeyPem: pubPem, broadcast: () => {}, spawnInstaller: () => {} }));
  app.use('/api', systemRoutes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const uid = db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES ('licadmin', ?, 'Administrator', 0)`).run(hashPassword('pw-123456')).lastInsertRowid;
  adminTok = createSession(uid, BIND).token;
});
after(() => new Promise((r) => server.close(r)));

const api = (p, method = 'GET', body) => fetch(`${base}/api${p}`, {
  method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}`, 'X-Client-Binding': BIND }, body: body ? JSON.stringify(body) : undefined
});
const addEmp = (n) => api('/employees', 'POST', { employee_code: `L${n}`, name: `Person ${n}`, current_salary: 1000000 });

test('machine code is stable, formatted and differs per PC', () => {
  assert.match(CODE, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
  assert.equal(L.computeMachineCode('guid-aaa', '1234-ABCD'), CODE);
  assert.equal(L.computeMachineCode(' GUID-AAA ', '1234-abcd'), CODE);
  assert.notEqual(OTHER, CODE);
  assert.notEqual(L.computeMachineCode('guid-aaa', '9999-ABCD'), CODE);
  assert.equal(L.normalizeMachineCode(CODE.toLowerCase().replace(/-/g, ' ')), CODE);
});

test('real machine code (this PC) is read and repeatable', () => {
  const svc = license.machineCode;
  license.d.machineCode = null;
  const a = license.machineCode(), b = license.machineCode();
  license.d.machineCode = CODE;
  assert.equal(a, b);
  assert.match(a, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
  assert.ok(svc);
});

test('license signature: valid ok; tampered, wrong machine, expired and unsigned rejected', () => {
  assert.equal(verify(mkLic()).ok, true);
  const tampered = JSON.parse(mkLic()); tampered.license.plan = 'Pro';
  assert.equal(verify(JSON.stringify(tampered)).ok, false);
  const other = JSON.parse(mkLic()); other.license.customerName = 'Someone else';
  assert.match(verify(JSON.stringify(other)).reason, /signature/);
  assert.match(verify(mkLic({ machineCode: OTHER })).reason, /different PC/);
  assert.match(verify(mkLic({ expiresAt: '2026-05-31' }), '2026-06-01').reason, /expired/);
  assert.equal(verify(mkLic({ expiresAt: '2026-06-02' }), '2026-06-01').ok, true); // still running the day before the end date
  assert.equal(verify(mkLic({ expiresAt: '2026-06-01' }), '2026-06-01').ok, false); // locked ON the end date
  assert.equal(verify(mkLic({ expiresAt: null }), '2030-01-01').ok, true); // older perpetual files still verify
  assert.equal(verify('not json').ok, false);
  const wrongKey = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const forged = JSON.stringify(L.signLicense(JSON.parse(mkLic()).license, wrongKey));
  assert.equal(verify(forged).ok, false);
});

test('trial: starts at first evaluation, 15 days, expires; rollback keeps the later date', () => {
  resetLicenseState(); clock = T0;
  let st = license.status();
  assert.equal(st.state, 'trial'); assert.equal(st.trialDaysLeft, 15); assert.equal(st.blocked, false);
  clock = T0 + 14 * DAY; st = license.status();
  assert.equal(st.state, 'trial'); assert.equal(st.trialDaysLeft, 1);
  clock = T0 + 16 * DAY; st = license.status();
  assert.equal(st.state, 'trial-expired'); assert.equal(st.blocked, true);
  assert.match(st.message, /Trial ended .* 86694 39226/);
  clock = T0 + 2 * DAY; // clock set back
  assert.equal(license.status().state, 'trial-expired');
  clock = T0;
});

test('trial: earliest first-run (database or hidden marker) wins; deleting one copy does not reset it', () => {
  resetLicenseState(); clock = T0; license.status();
  clock = T0 + 20 * DAY; license.status();
  db.prepare(`DELETE FROM app_state WHERE key LIKE 'license_%'`).run(); // database copy lost
  assert.equal(license.status().state, 'trial-expired');
  fs.rmSync(process.env.NEXSTAFF_LICENSE_MARKER, { force: true }); // now only the database copy (re-created above) remains
  assert.equal(license.status().state, 'trial-expired');
  resetLicenseState(); clock = T0;
});

test('existing installation (employees + punches already in the DB, no license data) gets a fresh 15-day trial', () => {
  resetLicenseState(); clock = T0 + 400 * DAY; // long-running install, old data
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, current_salary, status) VALUES ('OLD1','Old Timer','Ops','Staff',100,'Active')`).run();
  const st = license.status();
  assert.equal(st.state, 'trial'); assert.equal(st.trialDaysLeft, 15); assert.equal(st.blocked, false);
  clock = T0;
});

test('expired trial: payroll create/finalize and adding employees blocked (402) with machine code', async () => {
  resetLicenseState(); clock = T0; license.status(); clock = T0 + 16 * DAY;
  for (const [p, body] of [['/payroll/generate', { month: '2026-05' }], ['/payroll/1/finalize', {}], ['/payroll/1/items/1/finalize', {}], ['/payroll/2026-05/employees/1/generate', {}]]) {
    const r = await api(p, 'POST', body);
    assert.equal(r.status, 402, p);
    const j = await r.json();
    assert.equal(j.code, 'license_locked'); assert.equal(j.machineCode, CODE);
  }
  assert.equal((await addEmp(1)).status, 402);
  assert.equal((await api('/employees')).status, 402); // full lock: viewing is locked too
  assert.equal((await api('/payroll?month=2026-05')).status, 402);
});

test('locked: punches, scheduled backup and the allowed routes keep working', async () => {
  clock = T0 + 16 * DAY;
  assert.equal(license.status().blocked, true);
  const before = db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c;
  db.prepare(`INSERT OR IGNORE INTO employees (employee_code, name, department, designation, current_salary) VALUES ('EMP001','Punch Person','Ops','Staff',100)`).run();
  const r = await fetch(`${base}/iclock/cdata?SN=LICSN&table=ATTLOG&Stamp=1`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '1\t2026-06-02 09:00:00\t0\t1\t0\t0\n' });
  await whenJobsIdle();
  assert.equal(r.status, 200); assert.equal(await r.text(), 'OK');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, before + 1);
  assert.equal((await api('/backups/run', 'POST', {})).status, 402); // manual route is locked...
  assert.equal((await runDailyBackup({ reason: 'scheduled' })).ok, true); // ...the scheduled backup does not depend on the license
  assert.equal((await api('/admin/update/status')).status, 200);
  assert.equal((await api('/auth/me')).status, 200);
  const up = await api('/admin/update/upload?version=9.9.9&sha256=' + 'a'.repeat(64) + '&signature=AAAA', 'POST');
  assert.notEqual(up.status, 402); // reaches the update handler (rejects the fake signature itself)
  assert.equal((await api('/license')).status, 200);
});

test('import via API: bad file rejected, valid file activates; there is no employee limit', async () => {
  resetLicenseState(); clock = T0; license.status(); clock = T0 + 16 * DAY;
  let r = await api('/license/import', 'POST', { text: mkLic({ machineCode: OTHER }) });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /different PC/);
  const t = JSON.parse(mkLic()); t.license.plan = 'Pro';
  assert.equal((await api('/license/import', 'POST', { text: JSON.stringify(t) })).status, 400);
  r = await api('/license/import', 'POST', { text: mkLic({ plan: 'Basic', extras: [] }) });
  assert.equal(r.status, 200);
  const st = await r.json();
  assert.equal(st.state, 'licensed'); assert.equal(st.blocked, false); assert.equal(st.maxEmployees, undefined);
  for (let i = 0; i < 6; i++) { const x = await addEmp(100 + i); assert.ok(x.status === 200 || x.status === 201, 'employee ' + i); }
  assert.equal((await api('/employees')).status, 200);
  assert.equal((await api('/payroll/generate', 'POST', { month: '' })).status, 400); // reaches the handler: licensed, not 402
});

test('perpetual (older-format) license survives years of clock', () => {
  resetLicenseState(); clock = T0;
  license.importLicense(mkLic());
  clock = T0 + 5 * 365 * DAY;
  assert.equal(license.status().state, 'licensed');
});

test('stored license for another PC (e.g. after a disk change) is invalid and locks', () => {
  resetLicenseState(); clock = T0; license.status();
  db.prepare(`INSERT INTO app_state (key, value) VALUES ('license_file', ?)`).run(mkLic({ machineCode: OTHER }));
  const st = license.status();
  assert.equal(st.state, 'invalid'); assert.equal(st.locked, true); assert.match(st.invalidReason, /different PC/);
  resetLicenseState();
});

test('developer override only works in non-packaged runs', () => {
  resetLicenseState(); clock = T0 + 30 * DAY; license.status();
  process.env.NEXSTAFF_LICENSE_DEV = '1';
  assert.equal(license.status().dev, true);
  process.env.NEXSTAFF_PROD = '1';
  assert.notEqual(license.status().dev, true);
  process.env.NEXSTAFF_PROD = '';
  delete process.env.NEXSTAFF_LICENSE_DEV;
  clock = T0;
});


// ---------------------------------------------------------------------------------------------
// Yearly subscription: warning window, full lock, exports, clock rollback, unlock
// ---------------------------------------------------------------------------------------------
const at = (dateStr, hour = 10, min = 0) => { const [y, m, d] = dateStr.split('-').map(Number); return new Date(y, m - 1, d, hour, min).getTime(); };
const HOURMS = 3600000;
const fresh = (lic) => { resetLicenseState(); clock = T0; license.status(); license.importLicense(lic); };

test('warning window: banner text from 30 days before the end date, everything still works', async () => {
  fresh(mkLic({ expiresAt: '2026-07-02' })); // 31 days away
  let st = license.status();
  assert.equal(st.state, 'licensed'); assert.equal(st.daysLeft, 31); assert.equal(st.warning, false); assert.equal(st.warningMessage, '');
  clock = at('2026-06-02'); st = license.status(); // 30 days away
  assert.equal(st.warning, true); assert.equal(st.locked, false);
  assert.equal(st.warningMessage, 'Your subscription ends on 2 Jul 2026 — renew before this date. Contact 86694 39226.');
  assert.equal(L.SUPPORT_PHONE, '86694 39226');
  clock = at('2026-07-01'); st = license.status();
  assert.equal(st.warning, true); assert.equal(st.daysLeft, 1);
  assert.equal((await api('/employees')).status, 200);
  assert.equal((await addEmp(300)).status < 300, true);
  clock = T0;
});

test('lock on the end date (not before): lock message, API answers 402 license_locked', async () => {
  fresh(mkLic({ expiresAt: '2026-06-10' }));
  clock = at('2026-06-09', 23, 59);
  assert.equal(license.status().locked, false);
  assert.equal((await api('/employees')).status, 200);
  clock = at('2026-06-10', 0, 1);
  const st = license.status();
  assert.equal(st.state, 'expired'); assert.equal(st.locked, true); assert.equal(st.blocked, true);
  assert.equal(st.message, 'Your subscription ended on 10 Jun 2026. Contact 86694 39226 to renew.');
  const r = await api('/employees');
  assert.equal(r.status, 402);
  const j = await r.json();
  assert.equal(j.code, 'license_locked'); assert.equal(j.machineCode, CODE);
  clock = T0;
});

test('trial end locks everything except the allowed routes', async () => {
  resetLicenseState(); clock = T0; license.status(); clock = T0 + 16 * DAY;
  assert.equal(license.status().state, 'trial-expired');
  for (const [p, m] of [['/employees', 'GET'], ['/payroll?month=2026-05', 'GET'], ['/attendance/today', 'GET'], ['/configurations', 'GET'], ['/loans', 'GET'], ['/backups', 'GET'], ['/backups/run', 'POST'], ['/restore', 'POST'], ['/audit', 'GET']]) {
    const r = await api(p, m, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 402, p);
    assert.equal((await r.json()).code, 'license_locked', p);
  }
  for (const p of ['/license', '/auth/me', '/admin/update/status', '/license/export/data?kind=employees']) assert.equal((await api(p)).status, 200, p);
  for (const p of ['/health', '/health/details', '/auth/login', '/license/import', '/admin/update/upload', '/admin/backups/upload']) assert.equal(isLockAllowedPath(p), true, p);
  for (const p of ['/employees', '/payroll', '/backups/run', '/healthx', '/licensefoo']) assert.equal(isLockAllowedPath(p), false, p);
  clock = T0;
});

test('export works during the lock: backup file + employee/attendance/punch CSV; non-admin refused', async () => {
  resetLicenseState(); clock = T0; license.status(); clock = T0 + 16 * DAY;
  db.prepare(`INSERT OR IGNORE INTO employees (employee_code, name, department, designation, current_salary) VALUES ('EXP1','Export, "Quoted" Person','Ops','Staff',1234500)`).run();
  const b = await api('/license/export/backup');
  assert.equal(b.status, 200);
  assert.match(b.headers.get('content-disposition') || '', /nexstaff_backup_.*\.sqlite\.gz/);
  const buf = Buffer.from(await b.arrayBuffer());
  assert.ok(buf.length > 100); assert.equal(buf[0], 0x1f); assert.equal(buf[1], 0x8b); // gzip of the whole database
  const emp = await api('/license/export/data?kind=employees');
  assert.equal(emp.status, 200); assert.match(emp.headers.get('content-type'), /text\/csv/);
  const csv = await emp.text();
  assert.ok(csv.startsWith('Employee code,Name')); // (fetch strips the leading BOM)
  assert.match(csv, /EXP1,"Export, ""Quoted"" Person",Ops,Staff,Staff,Active,,,,12345\.00/);
  const pun = await (await api('/license/export/data?kind=punches')).text();
  assert.match(pun, /^Timestamp,Employee code,Name,Direction/);
  assert.equal((await api('/license/export/data?kind=attendance')).status, 200);
  assert.equal((await api('/license/export/data?kind=nope')).status, 400);
  const uid = db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES ('licstaff', ?, 'Viewer', 0)`).run(hashPassword('pw-123456')).lastInsertRowid;
  const tok = createSession(uid, BIND).token;
  const r = await fetch(`${base}/api/license/export/data?kind=employees`, { headers: { Authorization: `Bearer ${tok}`, 'X-Client-Binding': BIND } });
  assert.equal(r.status, 403);
  clock = T0;
});

test('clock rollback on a paid license: >48 h behind locks ("PC date looks wrong"), jitter and exactly 48 h do not', async () => {
  fresh(mkLic({ expiresAt: '2027-06-01' }));
  clock = T0 + 10 * DAY; assert.equal(license.status().state, 'licensed'); // latest time seen = T0 + 10 d
  for (const behind of [30 * 1000, 5 * 60000, 2 * HOURMS, 47 * HOURMS, 48 * HOURMS]) {
    clock = T0 + 10 * DAY - behind;
    const st = license.status();
    assert.equal(st.state, 'licensed', `${behind} ms behind`); assert.equal(st.locked, false);
  }
  clock = T0 + 10 * DAY - 48 * HOURMS - 60000;
  let st = license.status();
  assert.equal(st.state, 'clock-wrong'); assert.equal(st.locked, true);
  assert.match(st.message, /PC date looks wrong/);
  assert.equal((await api('/employees')).status, 402);
  assert.equal((await api('/license')).status, 200); // lock screen can still read the status
  // winding the clock back never extends a subscription either
  fresh(mkLic({ expiresAt: '2026-06-10' })); clock = at('2026-06-12'); assert.equal(license.status().state, 'expired');
  clock = at('2026-06-09'); assert.notEqual(license.status().state, 'licensed');
  // correct date again (within tolerance of what was seen) -> back to normal
  fresh(mkLic({ expiresAt: '2027-06-01' })); clock = T0 + 10 * DAY; license.status();
  clock = T0 + 10 * DAY + 3 * HOURMS; assert.equal(license.status().state, 'licensed');
  clock = T0;
});

test('rollback record survives losing the database copy (hidden marker keeps it) and vice versa', () => {
  fresh(mkLic({ expiresAt: '2027-06-01' }));
  clock = T0 + 20 * DAY; license.status();
  const file = db.prepare(`SELECT value FROM app_state WHERE key = 'license_file'`).get().value;
  db.prepare(`DELETE FROM app_state WHERE key IN ('license_first_run', 'license_last_seen')`).run();
  clock = T0 + 10 * DAY;
  assert.equal(license.status().state, 'clock-wrong'); // marker still knows T0 + 20 d
  db.prepare(`DELETE FROM app_state WHERE key IN ('license_first_run', 'license_last_seen')`).run();
  fs.rmSync(process.env.NEXSTAFF_LICENSE_MARKER, { force: true });
  clock = T0 + 30 * DAY; license.status(); // both re-created at T0 + 30 d
  fs.rmSync(process.env.NEXSTAFF_LICENSE_MARKER, { force: true });
  clock = T0 + 5 * DAY;
  assert.equal(license.status().state, 'clock-wrong'); // database still knows
  assert.ok(file);
  clock = T0;
});

test('import unlocks immediately (no restart): expired, trial-ended and wrong-date states', async () => {
  // expired subscription -> renewal
  fresh(mkLic({ expiresAt: '2026-06-10', licenseId: 'NX-OLD' }));
  clock = at('2026-06-11'); assert.equal(license.status().locked, true);
  assert.equal((await api('/employees')).status, 402);
  let r = await api('/license/import', 'POST', { text: mkLic({ expiresAt: '2026-06-10', licenseId: 'NX-OLD' }) });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /expired/); // the old file cannot be re-imported
  r = await api('/license/import', 'POST', { text: mkLic({ expiresAt: '2027-06-10', licenseId: 'NX-NEW' }) });
  assert.equal(r.status, 200);
  const st = await r.json();
  assert.equal(st.state, 'licensed'); assert.equal(st.locked, false); assert.equal(st.expiresAt, '2027-06-10');
  assert.equal((await api('/employees')).status, 200);
  // trial ended -> license
  resetLicenseState(); clock = T0; license.status(); clock = T0 + 20 * DAY;
  assert.equal((await api('/employees')).status, 402);
  assert.equal((await api('/license/import', 'POST', { text: mkLic({ expiresAt: '2027-06-10' }) })).status, 200);
  assert.equal((await api('/employees')).status, 200);
  // PC date was wrong (clock far ahead for a while, then fixed): re-issued license rebases the clock; the same old file does not
  fresh(mkLic({ expiresAt: '2027-06-01', licenseId: 'NX-A' }));
  clock = T0 + 200 * DAY; license.status(); clock = T0 + 5 * DAY;
  assert.equal(license.status().state, 'clock-wrong');
  assert.equal((await api('/license/import', 'POST', { text: mkLic({ expiresAt: '2027-06-01', licenseId: 'NX-A' }) })).status, 200);
  assert.equal(license.status().state, 'clock-wrong'); // same license id: not a way around the rollback check
  assert.equal((await api('/license/import', 'POST', { text: mkLic({ expiresAt: '2027-06-01', licenseId: 'NX-B' }) })).status, 200);
  assert.equal(license.status().state, 'licensed');
  assert.equal((await api('/employees')).status, 200);
  clock = T0;
});

test('no employee limit: legacy limit ignored; re-activating and device import are unrestricted', async () => {
  fresh(mkLic({ plan: 'Business', maxEmployees: 3, expiresAt: '2027-06-01' })); // older file that still carries a limit
  const mk = (code, status) => db.prepare(`INSERT INTO employees (employee_code, name, department, designation, current_salary, status) VALUES (?, ?, 'Ops', 'Staff', 100, ?)`).run(code, `Lim ${code}`, status).lastInsertRowid;
  for (let i = 0; i < 6; i++) mk(`NL${i}`, 'Active');
  const inactive = mk('NLI', 'Inactive');
  let r = await api(`/employees/${inactive}`, 'PUT', { status: 'Active' });
  assert.equal(r.status, 200);
  const imp = importDeviceUsers([{ pin: '7001', name: 'Dev One', pri: 0 }, { pin: '7002', name: 'Dev Two', pri: 0 }], { sn: 'LIMSN' });
  assert.equal(imp.created, 2);
  assert.equal((await addEmp(500)).status < 300, true);
  assert.equal(license.status().state, 'licensed');
  clock = T0;
});

// ---------------------------------------------------------------------------------------------
// Plans / features (shared module server/licenseFeatures.js)
// ---------------------------------------------------------------------------------------------
const FE = await import('../server/licenseFeatures.js');
const CORE = ['employees', 'attendance_machine', 'live_punches', 'calendar', 'dashboard'];
const issue = (o) => L.issueLicense({ customerName: 'X', machineCode: CODE, expiresAt: '2027-01-01', ...o }, privPem);

test('plan defaults: Basic < Standard < Pro; the trial (no license) gets Pro', () => {
  const basic = FE.enabledFeatures({ plan: 'Basic' }), std = FE.enabledFeatures({ plan: 'Standard' }), pro = FE.enabledFeatures({ plan: 'Pro' });
  assert.deepEqual(basic, CORE);
  for (const f of ['payroll', 'payslips', 'leave']) assert.ok(std.includes(f), f);
  for (const f of ['loans', 'remote_access', 'multi_desk', 'export_excel', 'export_pdf']) assert.ok(!std.includes(f) && pro.includes(f), f);
  assert.deepEqual(pro, FE.FEATURE_IDS);
  assert.ok(basic.every((f) => std.includes(f)) && std.every((f) => pro.includes(f)));
  assert.deepEqual(FE.enabledFeatures(null), FE.FEATURE_IDS);
  assert.equal(license.status().enabledFeatures.length, FE.FEATURE_IDS.length); // trial status = Pro
});

test('explicit features array wins over the plan: any combination, core always on, unknown ids ignored', () => {
  const sl = FE.enabledFeatures({ plan: 'Standard', features: [...CORE, 'payroll', 'payslips', 'leave', 'loans'] });
  assert.ok(sl.includes('loans') && sl.includes('payroll') && !sl.includes('export_pdf')); // Standard + loans
  const be = FE.enabledFeatures({ plan: 'Custom', basedOn: 'Basic', features: ['export_excel', 'export_pdf', 'bogus'] });
  assert.deepEqual(be, [...CORE, 'export_excel', 'export_pdf']); // Basic + exports (core added though missing from the list)
  const noLeave = FE.enabledFeatures({ plan: 'Custom', features: FE.PLAN_FEATURES.Standard.filter((x) => x !== 'leave') });
  assert.ok(!noLeave.includes('leave') && noLeave.includes('payroll')); // a plan with a feature removed
  assert.deepEqual(FE.enabledFeatures({ plan: 'Pro', features: [] }), CORE); // nothing can remove the core
  for (const c of CORE) assert.ok(FE.enabledFeatures({ plan: 'Custom', features: ['loans'] }).includes(c), c);
});

test('labels: matching ticks keep the plan name, others become "Custom (based on X)"', () => {
  assert.deepEqual(FE.labelForFeatures(FE.PLAN_FEATURES.Standard), { plan: 'Standard', basedOn: null });
  assert.deepEqual(FE.labelForFeatures(CORE), { plan: 'Basic', basedOn: null });
  const std = [...FE.PLAN_FEATURES.Standard, 'loans'];
  assert.deepEqual(FE.labelForFeatures(std, 'Standard'), { plan: 'Custom', basedOn: 'Standard' });
  assert.equal(FE.planLabel({ plan: 'Custom', basedOn: 'Standard' }), 'Custom (based on Standard)');
  assert.equal(FE.planLabel({ plan: 'Basic' }), 'Basic');
  assert.equal(FE.labelForFeatures(FE.PLAN_FEATURES.Pro.filter((x) => x !== 'leave'), 'Pro').basedOn, 'Pro');
});

test('issuing: defaults to the plan, stores the final features array and the label; verifies', () => {
  let p = issue({ plan: 'Standard' }).payload;
  assert.equal(p.plan, 'Standard'); assert.deepEqual(p.features, FE.planDefaults('Standard')); assert.equal(p.basedOn, undefined); assert.equal(p.maxEmployees, undefined);
  p = issue({ plan: 'Standard', features: ['payroll', 'payslips', 'leave', 'loans'] }).payload; // core filled in automatically
  assert.equal(p.plan, 'Custom'); assert.equal(p.basedOn, 'Standard'); assert.ok(p.features.includes('loans')); assert.ok(CORE.every((c) => p.features.includes(c)));
  p = issue({ plan: 'Basic', features: ['export_excel', 'export_pdf'] }).payload;
  assert.equal(p.plan, 'Custom'); assert.equal(p.basedOn, 'Basic');
  assert.equal(issue({ plan: 'Pro', features: FE.PLAN_FEATURES.Pro }).payload.plan, 'Pro');
  assert.equal(verify(JSON.stringify(issue({ plan: 'Basic', features: ['loans'] }).file)).ok, true);
  assert.throws(() => issue({ plan: 'Business' }), /Plan must be/);
  assert.throws(() => issue({ plan: 'Custom' }), /Plan must be/);
  assert.throws(() => issue({ plan: 'Basic', features: ['bogus'] }), /Unknown feature/);
});

test('older files (no features array) still verify and keep working; their limit is ignored', () => {
  for (const [plan, expected] of [['Starter', FE.FEATURE_IDS], ['Business', FE.FEATURE_IDS], ['Pro', FE.FEATURE_IDS], ['Basic', CORE], ['Standard', FE.planDefaults('Standard')]]) {
    const old = mkLic({ plan, maxEmployees: 40, expiresAt: null });
    assert.equal(JSON.parse(old).license.features, undefined);
    assert.equal(verify(old).ok, true, plan);
    assert.deepEqual(FE.enabledFeatures(JSON.parse(old).license), expected, plan);
  }
  resetLicenseState(); clock = T0; license.status();
  const st = license.importLicense(mkLic({ plan: 'Business', maxEmployees: 3 }));
  assert.equal(st.plan, 'Business'); assert.equal(st.maxEmployees, undefined); assert.deepEqual(st.enabledFeatures, FE.FEATURE_IDS);
  assert.equal(verify(mkLic({ plan: 'Gold' })).ok, false); // unknown plan names are still rejected
  assert.equal(verify(mkLic({ features: 'loans' })).ok, false); // malformed features
});

test('status API exposes plan label and enabledFeatures; routes are NOT blocked by plan yet', async () => {
  resetLicenseState(); clock = T0; license.status();
  const f = issue({ plan: 'Basic', features: ['loans'], expiresAt: '2027-06-01' }).file;
  license.importLicense(JSON.stringify(f));
  const j = await (await api('/license')).json();
  assert.equal(j.plan, 'Custom'); assert.equal(j.planLabel, 'Custom (based on Basic)'); assert.equal(j.maxEmployees, undefined);
  assert.deepEqual(j.enabledFeatures, [...CORE, 'loans']);
  assert.equal((await api('/payroll/generate', 'POST', { month: '' })).status, 400); // payroll not in plan, still reaches its handler
  resetLicenseState();
});


// ---- configurable trial length, trial licenses, custom periods ----

test('default trial length is one build-time setting (licenseConfig.js) used by the trial clock and status', () => {
  const C = L.TRIAL_DAYS;
  assert.equal(C, 0); // shipped default (client edition): NO automatic trial; trials are trial licenses
  assert.equal(L.computeTrial({ firstRuns: [T0], lastSeens: [T0], now: T0 }).expired, true);
  const t = L.computeTrial({ firstRuns: [T0], lastSeens: [T0], now: T0 + 3 * DAY, trialDays: 15 });
  assert.equal(t.daysLeft, 12); assert.equal(t.endsAt, T0 + 15 * DAY);
  assert.equal(L.computeTrial({ firstRuns: [T0], now: T0, trialDays: 30 }).daysLeft, 30);
  assert.equal(L.computeTrial({ firstRuns: [T0], now: T0 + 7 * DAY, trialDays: 7 }).expired, true);
  // the service takes the same value: change it and the whole trial (status, lock, rollback) follows
  const keep = license.d.trialDays;
  try {
    license.d.trialDays = 7; resetLicenseState(); clock = T0;
    let st = license.status();
    assert.equal(st.state, 'trial'); assert.equal(st.trialDaysLeft, 7); assert.equal(st.trialDays, 7);
    clock = T0 + 6 * DAY; assert.equal(license.status().trialDaysLeft, 1);
    clock = T0 + 7 * DAY; assert.equal(license.status().state, 'trial-expired');
    clock = T0 + 1 * DAY; assert.equal(license.status().state, 'trial-expired'); // rollback does not revive it
  } finally { license.d.trialDays = keep; resetLicenseState(); clock = T0; }
});

test('trial license: verifies, shows trial wording, warns in the last 3 days, locks on the end date', () => {
  const lic = (over = {}) => JSON.stringify(issue({ plan: 'Pro', features: undefined, expiresAt: '2026-06-11', type: 'trial', ...over }).file);
  assert.equal(JSON.parse(lic()).license.type, 'trial');
  assert.equal(verify(lic()).ok, true);
  fresh(lic());
  clock = at('2026-06-02'); let st = license.status();
  assert.equal(st.state, 'licensed'); assert.equal(st.licenseType, 'trial'); assert.equal(st.daysLeft, 9); assert.equal(st.warning, false);
  clock = at('2026-06-08'); st = license.status(); // 3 days left
  assert.equal(st.warning, true); assert.match(st.warningMessage, /Trial: 3 days left/); assert.doesNotMatch(st.warningMessage, /subscription/i);
  clock = at('2026-06-10'); st = license.status();
  assert.match(st.warningMessage, /Trial: 1 day left/); assert.equal(st.locked, false);
  clock = at('2026-06-11'); st = license.status();
  assert.equal(st.state, 'expired'); assert.equal(st.locked, true); assert.equal(st.licenseType, 'trial');
  assert.match(st.message, /Your trial ended on 11 Jun 2026/); assert.doesNotMatch(st.message, /subscription/i);
  // a subscription keeps its own wording and the 30-day warning
  fresh(JSON.stringify(issue({ plan: 'Pro', expiresAt: '2026-06-11' }).file));
  clock = at('2026-06-02'); st = license.status();
  assert.equal(st.licenseType, 'subscription'); assert.equal(st.warning, true); assert.match(st.warningMessage, /subscription ends on 11 Jun 2026/);
  clock = at('2026-06-11'); assert.match(license.status().message, /subscription ended/);
  resetLicenseState(); clock = T0;
});

test('trial license: needs an end date, any feature set, tamper-proof type; older files without type are subscriptions', () => {
  assert.throws(() => issue({ plan: 'Pro', expiresAt: null, type: 'trial' }), /end date/);
  assert.throws(() => issue({ plan: 'Pro', expiresAt: '2026-07-01', type: 'weekly' }), /type/);
  const some = issue({ plan: 'Pro', features: ['payroll'], expiresAt: '2026-07-01', type: 'trial' }).payload;
  assert.equal(some.type, 'trial'); assert.equal(some.plan, 'Custom'); assert.ok(some.features.includes('payroll') && !some.features.includes('loans'));
  const t = JSON.parse(mkLic({ expiresAt: '2026-07-01', type: 'trial' }));
  t.license.type = 'subscription'; // flipping the type invalidates the signature
  assert.equal(verify(JSON.stringify(t)).ok, false);
  const raw = (over) => JSON.stringify(L.signLicense({ ...JSON.parse(mkLic({ expiresAt: '2026-07-01' })).license, ...over }, privPem));
  assert.equal(verify(raw({ type: 'weekly' })).ok, false); // unknown type
  assert.equal(verify(raw({ type: 'trial', expiresAt: null })).ok, false); // a trial has an end
  const old = issue({ plan: 'Pro', expiresAt: '2026-07-01' }).payload;
  assert.equal('type' in old, false); assert.equal(L.licenseType(old), 'subscription'); // no type key = unchanged file format
  assert.equal(L.licenseType({ type: 'trial' }), 'trial');
  fresh(mkLic({ expiresAt: '2027-06-01' })); // hand-made old-style file (no type)
  assert.equal(license.status().licenseType, 'subscription');
  resetLicenseState();
});

test('periods: presets, days / months / years, month-end clamping, renew from the later of old end and today', () => {
  assert.deepEqual(L.PERIOD_PRESETS.map((p) => p.label), ['7 days', '1 month', '3 months', '6 months', '1 year', '2 years']);
  const end = (id, from = '2026-01-31') => L.addPeriod(from, L.PERIOD_PRESETS.find((p) => p.id === id));
  assert.equal(end('7d'), '2026-02-07'); assert.equal(end('1m'), '2026-02-28'); assert.equal(end('3m'), '2026-04-30');
  assert.equal(end('6m'), '2026-07-31'); assert.equal(end('1y'), '2027-01-31'); assert.equal(end('2y'), '2028-01-31');
  assert.equal(L.addMonths('2026-11-15', 3), '2027-02-15'); assert.equal(L.addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(L.addDays('2026-12-25', 10), '2027-01-04'); assert.equal(L.addPeriod('2026-06-01', { months: 1, days: 10 }), '2026-07-11');
  assert.equal(L.addYears('2024-02-29', 1), '2025-02-28');
});

test('CLI: --days / --months / --years / --trial make licenses with the right end date and type', async () => {
  const { spawnSync } = await import('node:child_process');
  const keyFile = path.join(markerDir, 'cli-key.pem');
  fs.writeFileSync(keyFile, privPem);
  const run = (...a) => spawnSync(process.execPath, ['scripts/license.mjs', '--code', CODE, '--name', 'Cli Shop', '--out', markerDir, ...a],
    { encoding: 'utf8', env: { ...process.env, NEXSTAFF_LICENSE_KEY: keyFile } });
  const read = () => JSON.parse(fs.readFileSync(path.join(markerDir, L.licenseFileName('Cli Shop', CODE)), 'utf8')).license;
  const today = L.localDate(Date.now());
  let r = run('--plan', 'Standard', '--days', '10'); assert.equal(r.status, 0, r.stderr);
  assert.equal(read().expiresAt, L.addDays(today, 10)); assert.equal(read().type, undefined);
  r = run('--plan', 'Standard', '--months', '6'); assert.equal(r.status, 0, r.stderr); assert.equal(read().expiresAt, L.addMonths(today, 6));
  r = run('--plan', 'Standard', '--years', '2'); assert.equal(r.status, 0, r.stderr); assert.equal(read().expiresAt, L.addYears(today, 2));
  r = run('--trial', '--days', '5'); assert.equal(r.status, 0, r.stderr); // trial: all features by default
  assert.equal(read().type, 'trial'); assert.equal(read().expiresAt, L.addDays(today, 5)); assert.equal(read().features.length, FE.FEATURE_IDS.length);
  assert.notEqual(run('--trial', '--plan', 'Pro', '--perpetual').status, 0); // a trial needs an end
  assert.notEqual(run('--plan', 'Pro', '--days', '0').status, 0);
});
