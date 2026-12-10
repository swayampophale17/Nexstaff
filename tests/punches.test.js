import './helpers.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { db } = await import('../server/db.js');
const { processRawPunches } = await import('../features/attendance/backend/attendanceLogic.js');
const { analyzePunches } = await import('../features/attendance/backend/scheduleUtils.js');
const { getEmployeeDayBreakdown, generateMonthlyPayrollBackend } = await import('../features/payroll/backend/payrollLogic.js');

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const sched = () => JSON.stringify(Object.fromEntries(DAYS.map(d => [d, d === 'Sunday'
  ? { type: 'Weekly Off' }
  : { type: 'Full Day', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' }])));

let empId;
const MON = '2025-03-03'; // Monday

function setConfig(extra = {}) {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule) VALUES (2, 'Calendar Days', ?)`).run(sched());
  for (const [k, v] of Object.entries(extra)) db.prepare(`UPDATE configurations SET ${k} = ?`).run(v);
}

beforeEach(() => {
  for (const t of ['payroll_items', 'payrolls', 'attendance_punches', 'attendance', 'employees', 'configurations']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  setConfig();
  empId = Number(db.prepare(
    `INSERT INTO employees (employee_code, name, department, designation, joining_date, status, current_salary)
     VALUES ('P1', 'Punch Person', 'Ops', 'Staff', '2024-01-01', 'Active', 3100000)`
  ).run().lastInsertRowid);
});

// direction is deliberately scrambled: the device IN/OUT state must be ignored
const punch = (time, direction = 'OUT', date = MON) => ({ employeeCode: 'P1', timestamp: `${date} ${time}`, direction });
const row = (date = MON) => db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(empId, date);

test('migration 10: debounce default and missing_punch column exist', () => {
  assert.equal(db.prepare('SELECT punch_debounce_minutes AS d FROM configurations').get().d, 2);
  assert.ok(db.prepare('PRAGMA table_info(attendance)').all().some(c => c.name === 'missing_punch'));
});

test('2 punches: IN/OUT pair, scheduled lunch overlap is still subtracted', () => {
  processRawPunches([punch('09:20:00', 'OUT'), punch('18:00:00', 'OUT')]);
  const r = row();
  assert.equal(r.check_in, '09:20');
  assert.equal(r.check_out, '18:00');
  assert.equal(r.worked_hours, 7.17); // 8h40 - 1h30 lunch
  assert.equal(r.late_minutes, 20);
  assert.equal(r.missing_punch, 0);
  assert.equal(r.status, 'Present');
});

test('4 punches: worked = sum of the two pairs, scheduled lunch is NOT subtracted', () => {
  processRawPunches([punch('09:00:00'), punch('13:00:00'), punch('14:00:00'), punch('19:00:00')]);
  const r = row();
  assert.equal(r.worked_hours, 9); // 4h + 5h (the real 1h break is measured)
  assert.equal(r.check_in, '09:00');
  assert.equal(r.check_out, '19:00');
  assert.equal(r.missing_punch, 0);
});

test('3 punches: missing punch, only the complete pair counts, status stays Present', () => {
  processRawPunches([punch('09:10:00'), punch('13:00:00'), punch('14:00:00')]);
  const r = row();
  assert.equal(r.missing_punch, 1);
  assert.equal(r.worked_hours, 3.83); // 09:10 -> 13:00
  assert.equal(r.check_in, '09:10');
  assert.equal(r.check_out, '13:00');
  assert.equal(r.late_minutes, 10);
  assert.equal(r.status, 'Present');
});

test('a single punch is a missing punch with zero hours', () => {
  processRawPunches([punch('09:30:00')]);
  const r = row();
  assert.equal(r.missing_punch, 1);
  assert.equal(r.worked_hours, 0);
  assert.equal(r.check_out, null);
  assert.equal(r.late_minutes, 30);
  assert.equal(r.status, 'Present');
});

test('double taps within the debounce window are ignored for calculation but stay stored', () => {
  processRawPunches([
    punch('09:00:00'), punch('09:01:30'), // double tap IN
    punch('18:00:00'), punch('18:02:00') // double tap OUT (exactly 2 min = within)
  ]);
  const r = row();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches').get().c, 4, 'raw punches are kept');
  assert.equal(r.missing_punch, 0);
  assert.equal(r.worked_hours, 7.5); // 09:00-18:00 minus 1h30 lunch (2 kept punches)
  assert.equal(r.check_out, '18:00');

  const a = analyzePunches(null, ['2025-03-03 09:00:00', '2025-03-03 09:01:30', '2025-03-03 18:00:00'], 2);
  assert.deepEqual(a.punches.map(p => [p.label, p.ignored]), [['IN', false], [null, true], ['OUT', false]]);
});

test('debounce window is configurable', () => {
  setConfig({ punch_debounce_minutes: 10 });
  processRawPunches([punch('09:00:00'), punch('09:08:00'), punch('18:00:00')]);
  assert.equal(row().missing_punch, 0);
  assert.equal(row().worked_hours, 7.5);
});

test('out-of-order arrival gives the same result as in-order (day recomputed from stored punches)', () => {
  processRawPunches([punch('19:00:00')]);
  assert.equal(row().missing_punch, 1);
  processRawPunches([punch('13:00:00')]);
  processRawPunches([punch('09:00:00')]);
  assert.equal(row().missing_punch, 1); // 3 punches
  processRawPunches([punch('14:00:00')]); // arrives last although it is in the middle
  const r = row();
  assert.equal(r.missing_punch, 0);
  assert.equal(r.check_in, '09:00');
  assert.equal(r.check_out, '19:00');
  assert.equal(r.worked_hours, 9);
});

test('day breakdown exposes derived IN/OUT labels, ignored taps and the missing flag; payroll warns', () => {
  processRawPunches([punch('09:00:00'), punch('09:01:00'), punch('13:00:00'), punch('14:00:00')]);
  const d = getEmployeeDayBreakdown('2025-03', empId).days.find(x => x.date === MON);
  assert.equal(d.missing_punch, true);
  assert.deepEqual(d.punches.map(p => [p.label, p.ignored]), [['IN', false], [null, true], ['OUT', false], ['IN', false]]);
  assert.equal(d.worked_hours, 4);
  assert.equal(d.effective_status, 'Present');

  const res = generateMonthlyPayrollBackend('2025-03');
  assert.equal(res.warnings.employeesWithMissingPunches, 1);
  assert.deepEqual(res.warnings.missingPunchEmployees[0].missingPunchDates, [MON]);
  assert.ok(JSON.parse(res.items[0].calculation_details).warnings.some(w => /missing punch/.test(w)));
});
