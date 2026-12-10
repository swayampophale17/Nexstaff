import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import path from 'node:path';

const { db, dbPath } = await import('../server/db.js');
const { createDataTransferRouter } = await import('../server/dataTransfer.js');
const { ingestHistoryRows } = await import('../features/attendance/backend/admsCommandService.js');
const { processAttlogNow } = await import('../features/attendance/backend/punchJobs.js');
const { parseADMSBody } = await import('../features/attendance/backend/deviceProtocol.js');

const SN = 'HISTDEDUPE1';
const DAY = '2026-10-05'; // Monday
let server, base;
const origLog = console.log;
before(async () => {
  console.log = () => {};
  db.prepare(`DELETE FROM attendance_punches`).run();
  db.prepare(`DELETE FROM attendance`).run();
  db.prepare(`DELETE FROM employees WHERE employee_code IN ('EMP771','EMP772')`).run();
  for (const c of ['EMP771', 'EMP772']) {
    db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary) VALUES (?, ?, 'Ops', 'Staff', '2024-01-01', 3000000)`).run(c, c);
  }
  db.prepare(`INSERT INTO adms_commands (sn, command, kind, status) VALUES (?, 'DATA QUERY ATTLOG', 'history', 'Sent')`).run(SN);
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { username: 'admin', role: 'Super Administrator' }; next(); });
  app.use('/api/admin', createDataTransferRouter({ dataDir: path.dirname(dbPath) }));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { console.log = origLog; return new Promise((r) => server.close(r)); });

const att = (code) => db.prepare(`SELECT a.* FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE e.employee_code = ? AND a.date = ?`).get(code, DAY);
const rows = (pin) => `${pin}\t${DAY} 09:00:00\t0\t1\t0\t0\n${pin}\t${DAY} 09:01:00\t1\t1\t0\t0\n${pin}\t${DAY} 18:00:00\t1\t1\t0\t0\n`;

test('history rows go through the same pipeline as a live push: a double tap gives the same day', () => {
  assert.equal(ingestHistoryRows(SN, 'ATTLOG ' + rows(771).split('\n').join('\nATTLOG ').replace(/ATTLOG $/, '')), 3);
  processAttlogNow({ sn: SN, deviceId: null, punches: parseADMSBody(rows(772), {}).map((p) => ({ ...p, deviceSn: SN })) });
  const a = att('EMP771'), b = att('EMP772');
  assert.equal(a.check_in, '09:00');
  assert.equal(a.check_out, '18:00');
  assert.equal(a.missing_punch, 0);
  for (const k of ['check_in', 'check_out', 'worked_hours', 'late_minutes', 'status', 'missing_punch']) assert.equal(a[k], b[k], k);
});

test('dedupe-and-repair: dry run counts, real run removes the 09:01 double tap, audits it and keeps the day', async () => {
  const post = (body) => fetch(`${base}/api/admin/punches/dedupe-and-repair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const before = db.prepare(`SELECT COUNT(*) c FROM attendance_punches`).get().c;
  assert.equal((await fetch(`${base}/api/admin/punches/dedupe-and-repair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"since":"x"}' })).status, 400);
  const dry = await post({ since: '2026-10-01', dryRun: true });
  assert.equal(dry.dryRun, true, JSON.stringify(dry));
  assert.equal(dry.duplicates, 2); // one per employee
  assert.equal(dry.affectedDays, 2);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM attendance_punches`).get().c, before);
  assert.equal((await post({ since: '2026-10-06', dryRun: true })).duplicates, 0);
  const real = await post({ since: '2026-10-01' });
  assert.equal(real.removed, 2);
  assert.equal(real.recomputed, 2);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM attendance_punches`).get().c, before - 2);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM attendance_punches WHERE timestamp LIKE '% 09:01:00'`).get().c, 0);
  const audit = db.prepare(`SELECT details FROM audit_log WHERE action = 'punches.dedupe'`).all().flatMap((r) => JSON.parse(r.details).removed);
  assert.equal(audit.length, 2);
  assert.ok(audit.every((r) => r.timestamp.endsWith('09:01:00') && r.id));
  assert.equal(att('EMP771').check_in, '09:00');
  assert.equal(att('EMP771').check_out, '18:00');
  assert.equal((await post({ since: '2026-10-01' })).removed, 0); // idempotent
});
