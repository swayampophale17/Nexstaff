import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { whenJobsIdle, listJobs } = await import('../server/jobs.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { resumePendingJobs } = await import('../features/attendance/backend/punchJobs.js');

let server, base;
const o = { log: console.log, warn: console.warn, err: console.error };
before(async () => {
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

// Live case: 70,931 unmatched punches, then the device's 30 users arrive. The old synchronous reprocess
// rescanned every punch for every (employee, day) and pegged the CPU for 15+ minutes.
test('startup resumes linking 70k unmatched punches for 30 employees: < 60 s, HTTP stays responsive', async () => {
  const ins = db.prepare(`INSERT INTO unmatched_punches (device_sn, device_id, pin, mapped_code, timestamp, status, raw_line, source)
    VALUES ('SNBIG', NULL, ?, NULL, ?, 'IN', 'raw', 'eSSL MB160 ADMS Push')`);
  db.transaction(() => {
    for (let i = 0; i < 70931; i++) {
      ins.run(String(1 + (i % 30)), new Date(Date.UTC(2025, 0, 1) + i * 45000).toISOString().slice(0, 19).replace('T', ' '));
    }
  })();
  for (let p = 1; p <= 30; p++) {
    db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary, source, needs_setup)
      VALUES (?, ?, 'General', 'Staff', '2025-01-01', 0, 'device', 1)`).run(`EMP${String(p).padStart(3, '0')}`, `Employee ${p}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) c FROM pending_jobs').get().c, 0); // pre-job-system install

  await (await fetch(base + "/iclock/ping")).text(); // warm up the HTTP client
  const t0 = performance.now();
  resumePendingJobs();
  assert.ok(listJobs({ active: true }).some(j => j.type === 'reprocess'));
  // HTTP keeps answering while the job runs
  let worst = 0;
  let probes = 0;
  let idle = false;
  const idlePromise = whenJobsIdle().then(() => { idle = true; });
  while (!idle) {
    const t = performance.now();
    await (await fetch(`${base}/iclock/ping`)).text();
    worst = Math.max(worst, performance.now() - t);
    probes++;
    await new Promise(r => setTimeout(r, 20));
  }
  await idlePromise;
  const total = performance.now() - t0;
  assert.ok(total < 60000, `reprocess took ${total} ms`);
  assert.ok(probes >= 3, `only ${probes} probes`);
  assert.ok(worst < 250, `slowest request during the job: ${worst.toFixed(0)} ms`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 70931);
  const days = db.prepare(`SELECT COUNT(DISTINCT employee_id || '|' || substr(timestamp,1,10)) c FROM attendance_punches`).get().c;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance').get().c, days);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM pending_jobs').get().c, 0);
  assert.equal(listJobs().find(j => j.type === 'reprocess').status, 'done');
});