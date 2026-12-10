import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { db } = await import('../server/db.js');
const { parseUserRecords, importDeviceUsers } = await import('../features/attendance/backend/admsCommandService.js');
const { generateMonthlyPayrollBackend } = await import('../features/payroll/backend/payrollLogic.js');
const { processRawPunches } = await import('../features/attendance/backend/attendanceLogic.js');

const emp = (code) => db.prepare('SELECT * FROM employees WHERE employee_code = ?').get(code);

test('device Pri mapping: 14 = Admin, else Staff; re-import follows device until edited', () => {
  const users = parseUserRecords('USER PIN=51\tName=Boss\tPri=14\tPasswd=\r\nUSER PIN=52\tName=Worker\tPri=0\tPasswd=');
  assert.deepEqual(users.map(u => u.pri), [14, 0]);
  importDeviceUsers(users);
  assert.equal(emp('EMP051').employee_type, 'Admin');
  assert.equal(emp('EMP051').designation, 'Admin');
  assert.equal(emp('EMP052').employee_type, 'Staff');
  assert.equal(emp('EMP052').designation, 'Staff');
  // untouched import re-imported with a changed privilege follows the device
  importDeviceUsers(parseUserRecords('USER PIN=52\tName=Worker\tPri=14'));
  assert.equal(emp('EMP052').employee_type, 'Admin');
});

test('manually set type is not overwritten by re-import', () => {
  importDeviceUsers(parseUserRecords('USER PIN=53\tName=Manual\tPri=0'));
  db.prepare(`UPDATE employees SET employee_type = 'Owner', source = 'device-edited', needs_setup = 0 WHERE employee_code = 'EMP053'`).run();
  importDeviceUsers(parseUserRecords('USER PIN=53\tName=Manual\tPri=14'));
  assert.equal(emp('EMP053').employee_type, 'Owner');
  // setup-pending device row whose type was edited keeps it too
  importDeviceUsers(parseUserRecords('USER PIN=54\tName=Keep\tPri=0'));
  db.prepare(`UPDATE employees SET employee_type = 'Owner', source = 'device-edited' WHERE employee_code = 'EMP054'`).run();
  importDeviceUsers(parseUserRecords('USER PIN=54\tName=Keep\tPri=14'));
  assert.equal(emp('EMP054').employee_type, 'Owner');
});

test('owner is excluded from payroll and warnings, but attendance is still recorded', () => {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule) VALUES (2, 'Calendar Days', ?)`)
    .run(JSON.stringify(Object.fromEntries(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      .map(d => [d, { type: d === 'Sunday' ? 'Weekly Off' : 'Full Day' }]))));
  const ins = db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary, employee_type, needs_setup)
                          VALUES (?, ?, 'Ops', 'X', '2024-01-01', ?, ?, ?)`);
  ins.run('OWN1', 'Owner One', 0, 'Owner', 0);
  ins.run('OWN2', 'Owner Paid', 3000000, 'Owner', 0);
  ins.run('STF1', 'Staff One', 3000000, 'Staff', 0);
  processRawPunches([
    { employeeCode: 'OWN1', timestamp: '2025-04-02 09:00:00', direction: 'IN' },
    { employeeCode: 'OWN1', timestamp: '2025-04-02 18:00:00', direction: 'OUT' }
  ]);
  const att = db.prepare(`SELECT * FROM attendance WHERE employee_id = ?`).all(emp('OWN1').id);
  assert.equal(att.length, 1);

  const res = generateMonthlyPayrollBackend('2025-04');
  const codes = res.items.map(i => i.employee_code);
  assert.ok(codes.includes('STF1'));
  assert.ok(!codes.includes('OWN1') && !codes.includes('OWN2'));
  const w = JSON.stringify(res.warnings);
  assert.ok(!/OWN1|OWN2|Owner One|Owner Paid/.test(w));
});
