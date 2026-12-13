import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { whenJobsIdle } = await import('../server/jobs.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { default: admsAdminRoutes } = await import('../features/attendance/backend/admsAdminRoutes.js');
const { default: employeeRoutes } = await import('../features/employees/backend/employeeRoutes.js');
const { parseUserRecords } = await import('../features/attendance/backend/admsCommandService.js');
const { generateMonthlyPayrollBackend } = await import('../features/payroll/backend/payrollLogic.js');

let server, base;
const origLog = console.log, origWarn = console.warn, origErr = console.error;
const SN = 'ZKSN0001';

before(async () => {
  for (const sn of [SN, 'ZKSN0002', 'ZKSN0003', 'OTHER']) db.prepare(`INSERT INTO attendance_devices (device_name, device_type, ip_address, port, serial_number) VALUES (?, 'ADMS Push', '', 8888, ?)`).run('Test ' + sn, sn);
  console.log = console.warn = console.error = () => {};
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary)
              VALUES ('EMP001', 'Manual Person', 'Ops', 'Manager', '2024-01-01', 3100000)`).run();
  const app = express();
  app.use(express.json());
  app.use('/iclock', admsRoutes);
  app.use((req, res, next) => { req.user = { username: 'admin', role: 'Super Administrator' }; next(); });
  app.use('/api/devices/adms', admsAdminRoutes);
  app.use('/api/employees', employeeRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = origLog; console.warn = origWarn; console.error = origErr;
  await new Promise(r => server.close(r));
});

const txt = (url, init) => fetch(base + url, init).then(async r => ({ status: r.status, text: await r.text() }));
const post = async (url, body, ct = 'text/plain') => { const r = await txt(url, { method: 'POST', headers: { 'Content-Type': ct }, body }); await whenJobsIdle(); return r; };
const emp = (code) => db.prepare('SELECT * FROM employees WHERE employee_code = ?').get(code);

test('first handshake of a new SN auto-queues one import command (not again on later handshakes)', async () => {
  const h1 = await txt(`/iclock/cdata?SN=${SN}&options=all&pushver=2.4.1`);
  assert.equal(h1.status, 200);
  await txt(`/iclock/cdata?SN=${SN}&options=all`);
  const cmds = db.prepare('SELECT * FROM adms_commands WHERE sn = ?').all(SN);
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].command, 'DATA QUERY USERINFO');
  assert.equal(cmds[0].status, 'Pending');
  assert.ok(db.prepare('SELECT users_imported_at FROM adms_device_state WHERE sn = ?').get(SN).users_imported_at);
});

test('getrequest returns the pending command in ZK format, then OK', async () => {
  const r = await txt(`/iclock/getrequest?SN=${SN}`);
  assert.equal(r.text, 'C:1:DATA QUERY USERINFO');
  assert.equal(db.prepare('SELECT status FROM adms_commands WHERE id = 1').get().status, 'Sent');
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, 'OK');
  assert.equal((await txt(`/iclock/getrequest?SN=OTHER`)).text, 'OK');
});

test('devicecmd marks the command Done (or Failed on a negative return)', async () => {
  const r = await post(`/iclock/devicecmd?SN=${SN}`, 'ID=1&Return=0&CMD=DATA\r\n');
  assert.equal(r.text, 'OK');
  const row = db.prepare('SELECT * FROM adms_commands WHERE id = 1').get();
  assert.equal(row.status, 'Done');
  assert.equal(row.return_code, '0');
  assert.ok(row.done_at);

  const q = await fetch(`${base}/api/devices/adms/${SN}/import-users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(q.status, 202);
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, 'C:2:DATA QUERY USERINFO');
  await post(`/iclock/devicecmd?SN=${SN}`, 'ID=2&Return=-1002&CMD=DATA');
  assert.equal(db.prepare('SELECT status FROM adms_commands WHERE id = 2').get().status, 'Failed');
});

test('admin endpoints: list known SNs, dedupe queued import, reject bad SN/command', async () => {
  const list = await fetch(`${base}/api/devices/adms/devices`).then(r => r.json());
  const d = list.find(x => x.sn === SN);
  assert.ok(d);
  assert.equal(d.lastCommand.status, 'Failed');

  const a = await fetch(`${base}/api/devices/adms/${SN}/import-users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json());
  const b = await fetch(`${base}/api/devices/adms/${SN}/import-users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json());
  assert.equal(a.alreadyQueued, false);
  assert.equal(b.alreadyQueued, true);
  assert.equal(b.command.id, a.command.id);
  // drain so later assertions are unaffected
  await txt(`/iclock/getrequest?SN=${SN}`);

  const bad = await fetch(`${base}/api/devices/adms/${SN}/import-users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'REBOOT' }) });
  assert.equal(bad.status, 400);
  const badSn = await fetch(`${base}/api/devices/adms/bad%20sn/import-users`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(badSn.status, 400);
});

test('parser handles USER/USERINFO/bare lines, ignores FP, keeps case', () => {
  const body = [
    'USER PIN=1\tName=Ann Lee\tPri=0\tPasswd=\tCard=\tGrp=1',
    'FP PIN=1\tFID=6\tSize=1000\tValid=1\tTMP=AAAA',
    'USERINFO PIN=22 Name=bob smith Pri=0',
    'PIN=3\tName=',
    'OPLOG 4\t0\t2025-03-03 09:00:00\t0\t0\t0\t0'
  ].join('\r\n');
  assert.deepEqual(parseUserRecords(body), [
    { pin: '1', name: 'Ann Lee', pri: 0 }, { pin: '22', name: 'bob smith', pri: 0 }, { pin: '3', name: '', pri: null }
  ]);
});

test('OPERLOG USER lines create needs_setup employees and attach earlier unmatched punches', async () => {
  // Punch arrives before the person exists -> unmatched
  await post(`/iclock/cdata?SN=${SN}&table=ATTLOG&Stamp=1`, '7\t2025-03-03 09:00:00\t0\t1\t0\t0\n');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 0);

  const body = [
    'USER PIN=7\tName=Ann Lee\tPri=0\tPasswd=\tCard=\tGrp=1',
    'USER PIN=8\tName=\tPri=0\tPasswd=\tCard=\tGrp=1',
    'FP PIN=7\tFID=0\tSize=10\tValid=1\tTMP=AAAA'
  ].join('\n');
  const r = await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=9`, body);
  assert.equal(r.text, 'OK');

  const a = emp('EMP007');
  assert.equal(a.name, 'Ann Lee');
  assert.equal(a.needs_setup, 1);
  assert.equal(a.source, 'device');
  assert.equal(a.current_salary, 0);
  assert.equal(a.status, 'Active');
  assert.equal(a.department, 'General');
  assert.equal(a.designation, 'Staff');
  assert.equal(a.joining_date, null); // joining date is optional for device imports
  assert.equal(emp('EMP008').name, 'Employee 8');

  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 1);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'employee.device_import'").get());
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'adms.import_users'").get());
});

test('USERINFO table: renames only untouched needs_setup employees, never manual ones', async () => {
  await post(`/iclock/cdata?SN=${SN}&table=USERINFO`, 'USER PIN=1\tName=Hacked Name\nUSER PIN=7\tName=Ann Marie Lee\n');
  assert.equal(emp('EMP001').name, 'Manual Person');
  assert.equal(emp('EMP001').needs_setup, 0);
  assert.equal(emp('EMP007').name, 'Ann Marie Lee');

  // A manual rename (via the API) protects the name from later device syncs
  const put = await fetch(`${base}/api/employees/${emp('EMP008').id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Bhavesh Patel' })
  });
  assert.equal(put.status, 200);
  await post(`/iclock/cdata?SN=${SN}&table=USERINFO`, 'USER PIN=8\tName=Device Says Other\n');
  assert.equal(emp('EMP008').name, 'Bhavesh Patel');
  assert.equal(emp('EMP008').needs_setup, 1); // still no salary
});

test('payroll skips needs_setup employees and warns; saving a salary clears needs_setup', async () => {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule) VALUES (2, 'Calendar Days', ?)`)
    .run(JSON.stringify(Object.fromEntries(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      .map(d => [d, { type: d === 'Sunday' ? 'Weekly Off' : 'Full Day' }]))));
  db.prepare("UPDATE employees SET joining_date = '2024-01-01'").run();

  let res = generateMonthlyPayrollBackend('2025-03');
  const codes = res.items.map(i => i.employee_code);
  assert.ok(codes.includes('EMP001'));
  assert.ok(!codes.includes('EMP007') && !codes.includes('EMP008'));
  assert.ok(res.warnings.notes.some(n => /^2 employees need setup \(salary missing\)/.test(n)));
  assert.deepEqual(res.warnings.skippedEmployees.map(e => e.employeeCode).sort(), ['EMP007', 'EMP008']);

  const id = emp('EMP007').id;
  const put = await fetch(`${base}/api/employees/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current_salary: 2500000 })
  });
  assert.equal(put.status, 200);
  assert.equal(emp('EMP007').needs_setup, 0);
  assert.equal(emp('EMP007').current_salary, 2500000);

  res = generateMonthlyPayrollBackend('2025-03');
  assert.ok(res.items.some(i => i.employee_code === 'EMP007'));
  assert.ok(res.warnings.notes.some(n => /^1 employees need setup/.test(n)));
});

test('options handshake carries the user-pushing TransFlag, Delay and TransInterval', async () => {
  const r = await txt(`/iclock/cdata?SN=ZKSN0003&options=all&pushver=2.4.1`);
  assert.ok(r.text.includes('TransFlag=TransData AttLog\tOpLog\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tFACE\tUserPic'));
  assert.match(r.text, /\r\nDelay=5\r\n/);
  assert.match(r.text, /\r\nTransInterval=1\r\n/);
});

test('OPERLOG stamp is held at 0 until device users are received', async () => {
  const sn = 'ZKSN0002';
  const opStamp = (t) => t.split('\r\n').find(l => l.startsWith('OPERLOGStamp='));
  await txt(`/iclock/cdata?SN=${sn}&options=all`);
  // device sends only an OPLOG line: stamp stays 0
  await post(`/iclock/cdata?SN=${sn}&table=OPERLOG&Stamp=500`, 'OPLOG 4 0 2026-11-08 09:32:47 0 0 0 0');
  assert.equal(opStamp((await txt(`/iclock/cdata?SN=${sn}&options=all`)).text), 'OPERLOGStamp=0');

  const body = [
    'USER PIN=31\tName=Mix One\tPri=0\tPasswd=\tCard=\tGrp=1',
    'FP PIN=31\tFID=0\tSize=10\tValid=1\tTMP=AAAA',
    'FACE PIN=31\tFID=0\tSIZE=10\tVALID=1\tTMP=BBBB',
    'USERPIC PIN=31\tFileName=31.jpg\tSize=4\tContent=AAAA',
    'BIOPHOTO PIN=31\tFileName=31.jpg\tType=9\tSize=4\tContent=AAAA',
    'OPLOG 4\t0\t2026-11-08 09:32:47\t0\t0\t0\t0',
    'USER PIN=32\tName=Mix Two',
    'USER PIN=31\tName=Mix One'
  ].join('\r\n');
  const r = await post(`/iclock/cdata?SN=${sn}&table=OPERLOG&Stamp=501`, body);
  assert.equal(r.text, 'OK');
  assert.equal(emp('EMP031').name, 'Mix One');
  assert.equal(emp('EMP032').name, 'Mix Two');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM employees WHERE employee_code IN ('EMP031','EMP032')").get().c, 2);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM employees WHERE name LIKE '%AAAA%' OR employee_code = 'EMP000'").get().c, 0);
  assert.equal(opStamp((await txt(`/iclock/cdata?SN=${sn}&options=all`)).text), 'OPERLOGStamp=501');
});

test('large OPERLOG body is imported and acknowledged OK', async () => {
  const lines = [];
  for (let i = 1; i <= 3000; i++) lines.push(`USER PIN=${5000 + i}\tName=Bulk ${i}`, `FP PIN=${5000 + i}\tFID=0\tTMP=${'A'.repeat(500)}`);
  const r = await post(`/iclock/cdata?SN=ZKSN0002&table=OPERLOG&Stamp=600`, lines.join('\n'));
  assert.equal(r.text, 'OK');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM employees WHERE name LIKE 'Bulk %'").get().c, 3000);
});
