import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { whenJobsIdle } = await import('../server/jobs.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');

let server, base;
const origLog = console.log, origWarn = console.warn, origErr = console.error;

before(async () => {
  for (const sn of ['SN100', 'SN200']) db.prepare(`INSERT INTO attendance_devices (device_name, device_type, ip_address, port, serial_number) VALUES (?, 'ADMS Push', '', 8888, ?)`).run('Test ' + sn, sn);
  console.log = console.warn = console.error = () => {}; // silence ADMS logging
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary)
              VALUES ('EMP001', 'Known Person', 'Ops', 'Staff', '2024-01-01', 3000000)`).run();
  const app = express();
  app.use('/iclock', admsRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = origLog; console.warn = origWarn; console.error = origErr;
  await new Promise(r => server.close(r));
});

const push = (sn, stamp, body, table = 'ATTLOG') =>
  fetch(`${base}/iclock/cdata?SN=${sn}&table=${table}&Stamp=${stamp}`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body
  }).then(async r => { const out = { status: r.status, text: await r.text() }; await whenJobsIdle(); return out; });

const stamp = (sn) => db.prepare('SELECT attlog_stamp FROM adms_device_state WHERE sn = ?').get(sn)?.attlog_stamp;

test('ATTLOG push with known + unknown PIN -> OK, matched stored, unmatched kept, stamp advances', async () => {
  const body = '1\t2025-03-03 09:00:00\t0\t1\t0\t0\n999\t2025-03-03 09:05:00\t0\t1\t0\t0\n';
  const r = await push('SN100', '111', body);
  assert.equal(r.status, 200);
  assert.equal(r.text, 'OK');

  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 1);
  assert.equal(db.prepare('SELECT status FROM attendance WHERE date = ?').get('2025-03-03').status, 'Present');

  const un = db.prepare('SELECT * FROM unmatched_punches').all();
  assert.equal(un.length, 1);
  assert.equal(un[0].pin, '999');
  assert.equal(un[0].device_sn, 'SN100');
  assert.equal(un[0].resolved_at, null);

  assert.equal(stamp('SN100'), '111');
});

test('replaying the same batch is acknowledged without duplicating data', async () => {
  const body = '1\t2025-03-03 09:00:00\t0\t1\t0\t0\n999\t2025-03-03 09:05:00\t0\t1\t0\t0\n';
  const r = await push('SN100', '222', body);
  assert.equal(r.text, 'OK');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches').get().c, 1);
  assert.equal(stamp('SN100'), '222');
});

test('unparsable batch is acknowledged but does not advance the stamp', async () => {
  const r = await push('SN100', '333', 'garbage-line-without-timestamp');
  assert.equal(r.status, 200);
  assert.equal(stamp('SN100'), '222');
});

test('storage failure -> HTTP 500 and stamp NOT advanced (device retries)', async () => {
  db.exec('ALTER TABLE attendance_punches RENAME TO attendance_punches_bak'); // punches cannot be stored (live path)
  try {
    const r = await push('SN200', '555', '1\t2025-03-04 09:00:00\t0\t1\t0\t0\n');
    assert.equal(r.status, 500);
    assert.equal(r.text, 'ERROR');
    assert.ok(!stamp('SN200'));
  } finally {
    db.exec('ALTER TABLE attendance_punches_bak RENAME TO attendance_punches');
  }
  const ok = await push('SN200', '555', '1\t2025-03-04 09:00:00\t0\t1\t0\t0\n');
  assert.equal(ok.status, 200);
  assert.equal(stamp('SN200'), '555');
});
