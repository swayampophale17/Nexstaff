import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { db, clearDeviceJoiningDates } = await import('../server/db.js');
const { parseUserRecords, importDeviceUsers } = await import('../features/attendance/backend/admsCommandService.js');
const { getEmployeeDayBreakdown } = await import('../features/payroll/backend/payrollLogic.js');
const { kindOfStatus } = await import('../features/payroll/frontend/reviewCore.js');
const { plural } = await import('../src/utils/plural.js');

const emp = (code) => db.prepare('SELECT * FROM employees WHERE employee_code = ?').get(code);
const today = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

test('employees.joining_date is nullable; device import leaves it NULL', () => {
  importDeviceUsers(parseUserRecords('USER PIN=EMP061\tName=Fresh\tPri=0'));
  assert.equal(emp('EMP061').joining_date, null);
});

test('startup clear: device rows with joining = creation date become NULL; manual / other sources untouched; idempotent; audited', () => {
  const ins = db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary, status, needs_setup, source, joining_date_manual)
    VALUES (?, ?, 'General', 'Staff', ?, 0, 'Active', 1, ?, ?)`);
  const a = ins.run('CL-A', 'A', today(), 'device', 0).lastInsertRowid;
  ins.run('CL-M', 'M', today(), 'device-edited', 1);
  ins.run('CL-K', 'K', today(), 'manual', 0);
  ins.run('CL-O', 'O', '2020-01-01', 'device', 0);
  assert.equal(clearDeviceJoiningDates(), 1);
  assert.equal(emp('CL-A').joining_date, null);
  assert.equal(emp('CL-M').joining_date, today());
  assert.equal(emp('CL-K').joining_date, today());
  assert.equal(emp('CL-O').joining_date, '2020-01-01');
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action = 'employee.joining_cleared' AND entity_id = ?`).get(String(a)).c, 1);
  assert.equal(clearDeviceJoiningDates(), 0);
});

test('calendar never says "Not Employed": null joining = normal days, after relieving = Left', () => {
  const id = db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, relieving_date, current_salary, status, needs_setup, source)
    VALUES ('CAL-1', 'Cal', 'General', 'Staff', NULL, '2026-03-20', 3000000, 'Active', 0, 'manual')`).run().lastInsertRowid;
  const b = getEmployeeDayBreakdown('2026-03', id);
  const st = (d) => b.days.find(x => x.date === d).effective_status;
  assert.notEqual(st('2026-03-02'), 'Left');
  assert.equal(st('2026-03-25'), 'Left');
  assert.ok(!b.days.some(x => x.effective_status === 'Not Employed'));
  assert.equal(kindOfStatus('Left'), 'left');
});

test('plural helper', () => {
  assert.equal(plural(1, 'day'), '1 day');
  assert.equal(plural(2, 'day'), '2 days');
});

test('installed state: NOT NULL joining_date is repaired by migration helper, then device rows are cleared + audited', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { makeJoiningDateNullable } = await import('../server/db.js');
  const d = new Database(':memory:');
  d.exec(`CREATE TABLE employees (id INTEGER PRIMARY KEY, employee_code TEXT, joining_date TEXT NOT NULL, created_at TEXT)`);
  assert.throws(() => d.prepare(`INSERT INTO employees (employee_code, joining_date) VALUES ('X', NULL)`).run());
  assert.equal(makeJoiningDateNullable(d), true);
  d.prepare(`INSERT INTO employees (employee_code, joining_date) VALUES ('X', NULL)`).run();
  assert.equal(makeJoiningDateNullable(d), false);
  assert.equal(d.pragma('integrity_check', { simple: true }), 'ok');
  d.close();

  const ins = db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary, status, needs_setup, source, joining_date_manual, created_at)
    VALUES (?, ?, 'General', 'Staff', ?, 0, 'Active', ?, ?, 0, ?)`);
  ins.run('IS-A', 'A', '2026-11-08', 1, 'device', '2026-11-08 09:00:00');
  ins.run('IS-B', 'B', '2026-11-08', 1, null, '2026-10-01 09:00:00');
  ins.run('IS-C', 'C', '2026-11-08', 0, 'device-edited', '2026-11-08 09:00:00');
  ins.run('IS-D', 'D', '2026-05-01', 0, 'device', '2026-11-08 09:00:00');
  clearDeviceJoiningDates();
  assert.equal(emp('IS-A').joining_date, null);
  assert.equal(emp('IS-B').joining_date, null);   // needs_setup=1 and the import date
  assert.equal(emp('IS-C').joining_date, null);
  assert.equal(emp('IS-D').joining_date, '2026-05-01');
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM audit_log WHERE action = 'employee.joining_cleared' AND entity_id IN (?, ?)`).get(String(emp('IS-A').id), String(emp('IS-B').id)).c, 2);
});
