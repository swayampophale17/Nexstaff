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
  console.log = console.warn = console.error = () => {};
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary)
              VALUES ('1', 'Known Person', 'Ops', 'Staff', '2024-01-01', 3000000)`).run();
  const app = express();
  app.use('/iclock', admsRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = origLog; console.warn = origWarn; console.error = origErr;
  await new Promise(r => server.close(r));
});

const push = (qs, body, headers = {}) =>
  fetch(`${base}/iclock/cdata?${qs}`, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body })
    .then(async r => { const out = { status: r.status, text: await r.text() }; await whenJobsIdle(); return out; });
const punchCount = () => db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c + db.prepare('SELECT COUNT(*) c FROM unmatched_punches').get().c;
const line = (min) => `1\t2025-04-01 09:${String(min).padStart(2, '0')}:00\t0\t1\t0\t0\n`;

test('legacy install: device row without serial, first push binds that row and is stored', async () => {
  db.prepare(`INSERT INTO attendance_devices (device_name, device_type, ip_address, port) VALUES ('Shop X2008', 'ADMS Push', '127.0.0.1', 8888)`).run();
  const r = await push('SN=GOOD0001&table=ATTLOG&Stamp=1', line(0));
  assert.equal(r.text, 'OK');
  assert.equal(punchCount(), 1);
  const rows = db.prepare('SELECT * FROM attendance_devices').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serial_number, 'GOOD0001');
});

test('fresh install: first device auto-creates a bound row', async () => {
  db.prepare('DELETE FROM attendance_devices').run();
  const r = await push('SN=GOOD0001&table=ATTLOG&Stamp=2', line(1));
  assert.equal(r.text, 'OK');
  const rows = db.prepare('SELECT * FROM attendance_devices').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serial_number, 'GOOD0001');
  assert.equal(punchCount(), 2);
});

test('unknown SN after binding is rejected (OK reply, nothing stored, no status hijack)', async () => {
  const before = punchCount();
  const r = await push('SN=EVIL0001&table=ATTLOG&Stamp=3', line(2));
  assert.equal(r.status, 200);
  assert.equal(r.text, 'OK');
  assert.equal(punchCount(), before);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM adms_device_state WHERE sn = 'EVIL0001'`).get().c, 0);
  assert.ok(db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action = 'adms.rejected_sender'`).get().c >= 1);
});

test('missing SN is rejected', async () => {
  const before = punchCount();
  await push('table=ATTLOG&Stamp=4', line(3));
  await push('SN=&table=ATTLOG', line(4));
  assert.equal(punchCount(), before);
});

test('x-forwarded-for spoof does not bypass', async () => {
  const before = punchCount();
  await push('SN=EVIL0002&table=ATTLOG', line(5), { 'x-forwarded-for': '127.0.0.1' });
  assert.equal(punchCount(), before);
  // and a good SN's recorded IP is the socket address, not the header
  await push('SN=GOOD0001&table=ATTLOG&Stamp=5', line(6), { 'x-forwarded-for': '10.9.9.9' });
  assert.notEqual(db.prepare('SELECT ip FROM adms_device_state WHERE sn = ?').get('GOOD0001').ip, '10.9.9.9');
  assert.equal(punchCount(), before + 1);
});

test('GET handshake and getrequest from an untrusted SN get a bare OK', async () => {
  const hs = await fetch(`${base}/iclock/cdata?SN=EVIL0003&options=all`).then(r => r.text());
  assert.equal(hs, 'OK');
  const gr = await fetch(`${base}/iclock/getrequest?SN=EVIL0003`).then(r => r.text());
  assert.equal(gr, 'OK');
  const good = await fetch(`${base}/iclock/cdata?SN=GOOD0001&options=all`).then(r => r.text());
  assert.match(good, /GET OPTION FROM|Stamp|ErrorDelay/i);
});

test('bound SN from a new IP is accepted and the stored IP is updated', async () => {
  db.prepare(`UPDATE attendance_devices SET ip_address = '192.168.1.50' WHERE serial_number = 'GOOD0001'`).run();
  const before = punchCount();
  const r = await push('SN=GOOD0001&table=ATTLOG&Stamp=6', line(7));
  assert.equal(r.text, 'OK');
  assert.equal(punchCount(), before + 1);
  assert.equal(db.prepare(`SELECT ip_address FROM attendance_devices WHERE serial_number = 'GOOD0001'`).get().ip_address, '127.0.0.1');
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action = 'adms.device_ip_changed'`).get().c, 1);
});
