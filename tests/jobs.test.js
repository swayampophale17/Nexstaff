import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { whenJobsIdle, listJobs, getJob } = await import('../server/jobs.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { reprocessUnmatchedPunchesAsync } = await import('../features/attendance/backend/attendanceLogic.js');
const { resumePendingJobs } = await import('../features/attendance/backend/punchJobs.js');
const { getReceivedPunchSummary, bumpPunchSummary } = await import('../features/attendance/backend/deviceStateService.js');

let server, base;
const o = { log: console.log, warn: console.warn, err: console.error };
const SRC = 'eSSL MB160 ADMS Push';
const stampAt = (i) => new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString().slice(0, 19).replace('T', ' ');
const ts = (day, sec) => `2025-01-${String(1 + (day % 28)).padStart(2, '0')} 09:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

before(async () => {
  for (const sn of ['SNY0001']) db.prepare(`INSERT INTO attendance_devices (device_name, device_type, ip_address, port, serial_number) VALUES (?, 'ADMS Push', '', 8888, ?)`).run('Test ' + sn, sn);
  console.log = console.warn = console.error = () => {};
  const app = express();
  app.use('/iclock', admsRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = o.log; console.warn = o.warn; console.error = o.err;
  await new Promise(r => server.close(r));
});

const addEmployee = (code) => db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary)
  VALUES (?, ?, 'Ops', 'Staff', '2024-01-01', 3000000)`).run(code, `Emp ${code}`);

test('chunked reprocess of 20k unmatched punches links everything and reports progress', async () => {
  const ins = db.prepare(`INSERT INTO unmatched_punches (device_sn, device_id, pin, mapped_code, timestamp, status, raw_line, source)
    VALUES ('SNX', NULL, ?, NULL, ?, 'IN', 'raw', ?)`);
  db.transaction(() => {
    for (let i = 0; i < 20000; i++) ins.run(String(1 + (i % 100)), stampAt(Math.floor(i / 100) * 7 + (i % 7)), SRC);
  })();
  bumpPunchSummary(20000); // what the ATTLOG job does as it stores unmatched rows
  for (let p = 1; p <= 100; p++) addEmployee(`EMP${String(p).padStart(3, '0')}`);

  const events = [];
  const res = await reprocessUnmatchedPunchesAsync({ chunkSize: 1000, onProgress: (e) => events.push(e) });
  assert.equal(res.examined, 20000);
  assert.equal(res.resolved, 20000);
  assert.equal(res.remaining, 0);
  assert.ok(events.length >= 20, `expected >= 20 progress events, got ${events.length}`);
  assert.equal(events.at(-1).done, 20000);
  assert.equal(events.at(-1).total, 20000);
  assert.ok(events.every((e, i) => i === 0 || e.done >= events[i - 1].done));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 20000);
  // one attendance row per (employee, date), computed once from the stored punches
  const days = db.prepare(`SELECT COUNT(DISTINCT employee_id || '|' || substr(timestamp,1,10)) c FROM attendance_punches`).get().c;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance').get().c, days);
  assert.equal(getReceivedPunchSummary().receivedCount, 20000); // moved from unmatched to matched, total unchanged
});

test('ATTLOG ack is fast while the recompute is queued, and the work completes in the background', async () => {
  addEmployee('EMP500');
  const lines = [];
  for (let i = 0; i < 20000; i++) lines.push(`500\t${stampAt(i)}\t0\t1\t0\t0`);
  const t0 = performance.now();
  const r = await fetch(`${base}/iclock/cdata?SN=SNY0001&table=ATTLOG&Stamp=77`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: lines.join('\n') });
  const ackMs = performance.now() - t0;
  assert.equal(await r.text(), 'OK');
  assert.ok(ackMs < 1500, `ack took ${ackMs} ms`);
  assert.equal(db.prepare('SELECT attlog_stamp s FROM adms_device_state WHERE sn = ?').get('SNY0001').s, '77');
  // raw batch is durable until the job is done
  const active = listJobs({ active: true });
  assert.ok(active.length >= 1 && active[0].type === 'attlog');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM pending_jobs').get().c, 1);
  assert.equal(getJob(active[0].id).id, active[0].id);
  await whenJobsIdle();
  const job = listJobs().find(j => j.type === 'attlog');
  assert.equal(job.status, 'done');
  assert.equal(job.percent, 100);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM pending_jobs').get().c, 0);
  assert.ok(db.prepare(`SELECT COUNT(*) c FROM attendance_punches WHERE employee_id = (SELECT id FROM employees WHERE employee_code='EMP500')`).get().c > 0);
});

test('restart re-runs a pending recompute (raw rows stored, work not finished)', async () => {
  addEmployee('EMP600');
  const body = '600\t2025-02-03 09:00:00\t0\t1\t0\t0\n600\t2025-02-03 18:00:00\t1\t1\t0\t0\n';
  db.prepare(`INSERT INTO pending_jobs (type, payload) VALUES ('attlog', ?)`)
    .run(JSON.stringify({ sn: 'SNZ', deviceId: null, query: { SN: 'SNZ', table: 'ATTLOG' }, body }));
  const emp = db.prepare(`SELECT id FROM employees WHERE employee_code='EMP600'`).get().id;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance WHERE employee_id = ?').get(emp).c, 0);
  assert.equal(resumePendingJobs(), 1);
  await whenJobsIdle();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE employee_id = ?').get(emp).c, 2);
  const att = db.prepare('SELECT * FROM attendance WHERE employee_id = ?').get(emp);
  assert.ok(att && att.check_in && att.check_out);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM pending_jobs').get().c, 0);
  // running it again is harmless (idempotent)
  db.prepare(`INSERT INTO pending_jobs (type, payload) VALUES ('attlog', ?)`)
    .run(JSON.stringify({ sn: 'SNZ', deviceId: null, query: { SN: 'SNZ', table: 'ATTLOG' }, body }));
  resumePendingJobs();
  await whenJobsIdle();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE employee_id = ?').get(emp).c, 2);
});