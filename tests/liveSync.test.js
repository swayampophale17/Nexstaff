import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { handleAttendanceEventsStream } = await import('../features/attendance/backend/attendanceEventService.js');
await import('../features/attendance/backend/dailyAttendance.js'); // registers the dashboard-list resolver

let server, base;
const origLog = console.log, origWarn = console.warn, origErr = console.error;

before(async () => {
  console.log = console.warn = console.error = () => {};
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule, half_day_min_hours) VALUES (2, 'Calendar Days', ?, 4)`)
    .run(JSON.stringify(Object.fromEntries(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      .map((d) => [d, { type: 'Full Day', start: '09:00', end: '18:00' }]))));
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary)
              VALUES ('EMP051', 'Live Person', 'Ops', 'Staff', '2024-01-01', 3000000)`).run();
  const app = express();
  app.get('/api/events', handleAttendanceEventsStream);
  app.use('/iclock', admsRoutes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = origLog; console.warn = origWarn; console.error = origErr;
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

/** Opens the SSE stream; resolves frames as they arrive. */
async function openStream() {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: ac.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const frames = [];
  const waiters = [];
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(raw)?.[1];
          const data = /^data: (.+)$/m.exec(raw)?.[1];
          if (!ev) continue;
          const frame = { ev, data: JSON.parse(data), at: performance.now() };
          frames.push(frame);
          for (const w of [...waiters]) if (w.test(frame)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(frame); }
        }
      }
    } catch { /* aborted */ }
  })();
  const waitFor = (test, ms = 2000) => new Promise((resolve, reject) => {
    const hit = frames.find(test);
    if (hit) return resolve(hit);
    const w = { test, resolve };
    waiters.push(w);
    setTimeout(() => reject(new Error('SSE frame not received')), ms).unref();
  });
  return { frames, waitFor, close: () => ac.abort() };
}

test('one ATTLOG punch: the finished day reaches an SSE client in under 300 ms, with the right fields', async () => {
  const s = await openStream();
  await s.waitFor((f) => f.ev === 'connected');
  const t0 = performance.now();
  const r = await fetch(`${base}/iclock/cdata?SN=LIVE1&table=ATTLOG&Stamp=1`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '51\t2026-11-03 09:07:00\t0\t15\t0\t0\n'
  });
  assert.equal(await r.text(), 'OK');
  const f = await s.waitFor((x) => x.ev === 'attendance:updated' && x.data.employee_id != null);
  const ms = f.at - t0;
  assert.ok(ms < 300, `took ${ms.toFixed(0)} ms`);
  const d = f.data;
  const empId = db.prepare(`SELECT id FROM employees WHERE employee_code = 'EMP051'`).get().id;
  assert.equal(d.employee_id, empId);
  assert.equal(d.date, '2026-11-03');
  assert.equal(d.status, 'Present');
  assert.equal(d.check_in, '09:07');
  assert.equal(d.check_out, null);
  assert.equal(d.missing_punch, 1);
  assert.equal(d.late_minutes, 7);
  assert.equal(d.worked_hours, 0);
  assert.ok('verify_method' in d);
  assert.equal(d.punches.length, 1);
  // committed before it was announced
  assert.equal(db.prepare('SELECT check_in FROM attendance WHERE employee_id = ? AND date = ?').get(empId, '2026-11-03').check_in, '09:07');
  // the punch hint arrives only after the commit as well
  assert.ok(s.frames.some((x) => x.ev === 'attendance_punch'));
  s.close();
});
