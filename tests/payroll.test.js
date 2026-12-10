import { testDbPath } from './helpers.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { db, dbPath } = await import('../server/db.js');
const {
  generateMonthlyPayrollBackend, finalizePayrollRun, PayrollValidationError,
  parseWorkingSchedule, getWorkingDaysInMonth
} = await import('../features/payroll/backend/payrollLogic.js');

assert.equal(dbPath, testDbPath, 'tests must use the temp database');

const MONTH = '2025-03'; // 31 days, Sundays: 2,9,16,23,30 -> 26 Mon-Sat working days
const SALARY = 3100000;   // Rs 31,000 -> daily rate 100000 paise on Calendar Days (31)

const sched = (off = ['Sunday']) => JSON.stringify(Object.fromEntries(
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    .map(d => [d, { type: off.includes(d) ? 'Weekly Off' : 'Full Day' }])
));

function setConfig({ method = 'Calendar Days', quota = 2, off = ['Sunday'] } = {}) {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule)
              VALUES (?, ?, ?)`).run(quota, method, sched(off));
}

function addEmp(code, o = {}) {
  return Number(db.prepare(
    `INSERT INTO employees (employee_code, name, department, designation, joining_date, status, current_salary, relieving_date)
     VALUES (?, ?, 'Ops', 'Staff', ?, ?, ?, ?)`
  ).run(code, `Emp ${code}`, o.joining || '2024-01-01', o.status || 'Active', o.salary ?? SALARY, o.relieving || null).lastInsertRowid);
}

function dates(month, filter = () => true) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= n; d++) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    const ds = `${month}-${String(d).padStart(2, '0')}`;
    if (filter(ds, dt.getUTCDay())) out.push(ds);
  }
  return out;
}
const workDates = (month, offDays = [0]) => dates(month, (_, dow) => !offDays.includes(dow));

/** Fill attendance for the given dates: default Present, `over` = {date|index: status}. */
function fill(empId, ds, status = 'Present', over = {}) {
  const ins = db.prepare('INSERT INTO attendance (employee_id, date, status) VALUES (?, ?, ?)');
  ds.forEach((d, i) => ins.run(empId, d, over[i] ?? over[d] ?? status));
}

function addLoan(empId, no, orig, monthly, created) {
  return Number(db.prepare(
    `INSERT INTO loans (loan_number, employee_id, original_amount, monthly_deduction, start_date, status, created_at)
     VALUES (?, ?, ?, ?, '2025-01-01', 'Active', ?)`
  ).run(no, empId, orig, monthly, created).lastInsertRowid);
}

const item = (res, code) => res.items.find(i => i.employee_code === code);

beforeEach(() => {
  for (const t of ['loan_repayments', 'payroll_items', 'payrolls', 'loans', 'leaves', 'attendance', 'employees', 'configurations']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  setConfig();
});

test('full attendance -> no deduction, no warnings', () => {
  const e = addEmp('E1');
  fill(e, workDates(MONTH));
  const res = generateMonthlyPayrollBackend(MONTH);
  const it = item(res, 'E1');
  assert.equal(it.gross_salary, SALARY);
  assert.equal(it.attendance_deduction, 0);
  assert.equal(it.total_deduction, 0);
  assert.equal(it.net_salary, SALARY);
  assert.equal(res.warnings.totalMissingDays, 0);
});

test('zero attendance rows -> missing days counted absent minus quota, with warnings', () => {
  addEmp('E1');
  const res = generateMonthlyPayrollBackend(MONTH);
  const it = item(res, 'E1');
  // 26 working days absent, 2 free -> 24 x 100000
  assert.equal(it.attendance_deduction, 24 * 100000);
  assert.equal(it.net_salary, SALARY - 2400000);
  assert.equal(res.warnings.totalMissingDays, 26);
  assert.equal(res.warnings.employeesWithMissingDays, 1);
  const d = JSON.parse(it.calculation_details);
  assert.equal(d.missingDays, 26);
  assert.ok(d.warnings.some(w => /no attendance record/.test(w)));
});

test('Paid Leave is never deducted', () => {
  const e = addEmp('E1');
  fill(e, workDates(MONTH), 'Present', { 0: 'Paid Leave', 1: 'Paid Leave', 2: 'Paid Leave', 3: 'Paid Leave', 4: 'Paid Leave' });
  const it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.attendance_deduction, 0);
  assert.equal(it.net_salary, SALARY);
});

test('Leave consumes the monthly quota; only overflow is deducted', () => {
  const e = addEmp('E1');
  fill(e, workDates(MONTH), 'Present', { 0: 'Leave', 1: 'Leave' });
  assert.equal(item(generateMonthlyPayrollBackend(MONTH), 'E1').attendance_deduction, 0);

  db.prepare('DELETE FROM attendance').run();
  fill(e, workDates(MONTH), 'Present', { 0: 'Leave', 1: 'Leave', 2: 'Leave' });
  assert.equal(item(generateMonthlyPayrollBackend(MONTH), 'E1').attendance_deduction, 100000);
});

test('Unpaid Leave is always deducted, even within quota', () => {
  const e = addEmp('E1');
  fill(e, workDates(MONTH), 'Present', { 0: 'Unpaid Leave', 1: 'Leave' });
  const it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.attendance_deduction, 100000); // quota unused by the 1 Leave, unpaid still charged
});

test('joiner mid-month is paid pro-rata', () => {
  const e = addEmp('E1', { joining: '2025-03-16' });
  fill(e, workDates(MONTH).filter(d => d >= '2025-03-16'));
  const it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.gross_salary, Math.round(SALARY * 16 / 31));
  assert.equal(it.attendance_deduction, 0);
  assert.equal(JSON.parse(it.calculation_details).proRata, true);
});

test('leaver with relieving_date is paid pro-rata up to that day', () => {
  const e = addEmp('E1', { status: 'Inactive', relieving: '2025-03-10' });
  fill(e, workDates(MONTH).filter(d => d <= '2025-03-10'));
  const res = generateMonthlyPayrollBackend(MONTH);
  const it = item(res, 'E1');
  assert.ok(it, 'inactive employee with relieving date is included');
  assert.equal(it.gross_salary, Math.round(SALARY * 10 / 31));
  assert.equal(it.attendance_deduction, 0);
});

test('inactive employee without relieving_date is not paid', () => {
  addEmp('E1', { status: 'Inactive' });
  const res = generateMonthlyPayrollBackend(MONTH);
  assert.equal(res.items.length, 0);
});

test('Saturday weekly off: Saturdays are not working days', () => {
  setConfig({ method: 'Working Days', off: ['Sunday', 'Saturday'] });
  const e = addEmp('E1', { salary: 2100000 }); // 21 working days -> 100000/day
  const wd = workDates(MONTH, [0, 6]);
  assert.equal(wd.length, 21);
  fill(e, wd);
  let res = generateMonthlyPayrollBackend(MONTH);
  let it = item(res, 'E1');
  assert.equal(it.working_days, 21);
  assert.equal(it.attendance_deduction, 0);
  assert.equal(res.warnings.dayBasisDenominator, 21);

  // 3 absences with quota 2 -> 1 day charged at salary/21
  db.prepare('DELETE FROM attendance').run();
  fill(e, wd, 'Present', { 0: 'Absent', 1: 'Absent', 2: 'Absent' });
  it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.attendance_deduction, 100000);
});

test('two loans are deducted together and finalize repays exactly', () => {
  const e = addEmp('E1');
  fill(e, workDates(MONTH));
  const a = addLoan(e, 'L-A', 1000000, 300000, '2025-01-01 10:00:00');
  const b = addLoan(e, 'L-B', 500000, 200000, '2025-01-02 10:00:00');
  const c = addLoan(e, 'L-C', 200000, 300000, '2025-01-03 10:00:00'); // monthly > outstanding

  const res = generateMonthlyPayrollBackend(MONTH);
  const it = item(res, 'E1');
  assert.equal(it.loan_deduction, 300000 + 200000 + 200000);
  assert.equal(it.net_salary, SALARY - 700000);
  assert.equal(res.header.loan_deductions, 700000);

  const out = finalizePayrollRun(res.header.id, 'tester');
  assert.equal(out.success, true);
  const loan = (id) => db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
  assert.equal(loan(a).amount_repaid, 300000);
  assert.equal(loan(a).status, 'Active');
  assert.equal(loan(b).amount_repaid, 200000);
  assert.equal(loan(c).amount_repaid, 200000);
  assert.equal(loan(c).status, 'Completed');
  const reps = db.prepare('SELECT * FROM loan_repayments ORDER BY loan_id').all();
  assert.equal(reps.length, 3);
  assert.deepEqual(reps.map(r => r.deduction_amount), [300000, 200000, 200000]);
  assert.equal(reps[2].balance_after, 0);
  assert.equal(db.prepare('SELECT status FROM payrolls WHERE id = ?').get(res.header.id).status, 'Finalized');
});

test('regenerating a finalized month throws; finalizing twice throws', () => {
  const e = addEmp('E1');
  fill(e, workDates(MONTH));
  const res = generateMonthlyPayrollBackend(MONTH);
  finalizePayrollRun(res.header.id);
  assert.throws(() => generateMonthlyPayrollBackend(MONTH), PayrollValidationError);
  assert.throws(() => finalizePayrollRun(res.header.id), PayrollValidationError);
});

test('invalid month format throws', () => {
  assert.throws(() => generateMonthlyPayrollBackend('2025-13'), PayrollValidationError);
});

test('header totals equal the sum of line items; regenerate replaces items', () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2', { salary: 2500000 });
  addEmp('E3', { joining: '2025-03-20', salary: 1800000 });
  fill(e1, workDates(MONTH), 'Present', { 0: 'Absent', 1: 'Absent', 2: 'Absent', 3: 'Unpaid Leave' });
  fill(e2, workDates(MONTH), 'Present', { 0: 'Half Day' });
  addLoan(e1, 'L-1', 900000, 150000, '2025-01-01 00:00:00');

  generateMonthlyPayrollBackend(MONTH);
  const res = generateMonthlyPayrollBackend(MONTH); // regenerate a Draft
  const sum = (k) => res.items.reduce((a, i) => a + i[k], 0);
  assert.equal(res.items.length, 3);
  assert.equal(res.header.total_employees, 3);
  assert.equal(res.header.gross_salary, sum('gross_salary'));
  assert.equal(res.header.total_deductions, sum('total_deduction'));
  assert.equal(res.header.loan_deductions, sum('loan_deduction'));
  assert.equal(res.header.net_salary, sum('net_salary'));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payroll_items').get().c, 3);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payrolls').get().c, 1);
  for (const i of res.items) assert.ok(Math.abs(i.net_salary - (i.gross_salary - i.total_deduction)) <= 50 && i.net_salary % 100 === 0);
});

test('fresh DB: default config seeded by the route -> no fallback note, working days <= days in month', async () => {
  db.prepare('DELETE FROM configurations').run();
  const { default: router } = await import('../features/configuration/backend/configurationRoutes.js');
  await new Promise((resolve, reject) => {
    const res = { json: resolve, status: () => ({ json: reject }) };
    router.handle({ method: 'GET', url: '/', originalUrl: '/', headers: {} }, res, reject);
  });
  const cfg = db.prepare('SELECT * FROM configurations').get();
  assert.ok(parseWorkingSchedule(cfg), 'seeded schedule must parse');
  // Default: every day is a working day (Tuesday half day, Sunday custom hours) -> 31 in March.
  assert.equal(getWorkingDaysInMonth(MONTH, cfg), 31);
  addEmp('F1');
  const res = generateMonthlyPayrollBackend(MONTH);
  assert.ok(!JSON.stringify(res.warnings ?? []).includes('fallback'), 'no fallback note');
  // Also with no configuration row at all
  db.prepare('DELETE FROM configurations').run();
  const res2 = generateMonthlyPayrollBackend(MONTH);
  assert.ok(!JSON.stringify(res2.warnings ?? []).includes('fallback'), 'no fallback note without config row');
});

test('schedule parser accepts UI, {enabled,mode}, short-name and partial shapes', () => {
  const p = (v) => parseWorkingSchedule({ working_schedule: typeof v === 'string' ? v : JSON.stringify(v) });
  assert.equal(p({ Sunday: { type: 'Weekly Off', time: 'x' }, Monday: { type: 'Full Day' } }).Sunday.type, 'Weekly Off');
  assert.equal(p({ Sunday: { enabled: false, mode: 'Off' } }).Sunday.type, 'Weekly Off');
  assert.equal(p({ Sat: 'Weekly Off' }).Saturday.type, 'Weekly Off');
  assert.equal(p({ Monday: { type: 'Full Day' } }).Sunday.type, 'Weekly Off'); // partial: missing Sunday off
  assert.equal(p('not json'), null);
  assert.equal(parseWorkingSchedule({}), null);
});

// ---- Half days share the monthly paid-leave allowance (each = 0.5) ----
const setHalfDayCfg = (on, extra = {}) => {
  setConfig({ quota: 2 });
  db.prepare('UPDATE configurations SET half_day_uses_paid_leave = ?').run(on ? 1 : 0);
  for (const [k, v] of Object.entries(extra)) db.prepare(`UPDATE configurations SET ${k} = ?`).run(v);
};

test('half days use the allowance: quota 2 fully covers 4 half days', () => {
  setHalfDayCfg(true);
  const e = addEmp('E1');
  fill(e, workDates(MONTH), 'Present', { 0: 'Half Day', 1: 'Half Day', 2: 'Half Day', 3: 'Half Day' });
  const it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.half_day_deduction, 0);
  assert.equal(it.attendance_deduction, 0);
  assert.equal(it.net_salary, SALARY);
  const d = JSON.parse(it.calculation_details);
  assert.equal(d.quotaDaysUsed, 2);
  assert.equal(d.paidLeaveAllowance, 2);
});

test('half days use the allowance: 1 absent + 3 half days -> 0.5 day charged', () => {
  setHalfDayCfg(true);
  const e = addEmp('E1');
  fill(e, workDates(MONTH), 'Present', { 0: 'Absent', 1: 'Half Day', 2: 'Half Day', 3: 'Half Day' });
  const it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.attendance_deduction, 0);
  assert.equal(it.half_day_deduction, 50000); // 0.5 day at 100000/day
  assert.equal(it.net_salary, SALARY - 50000);
});

test('half_day_uses_paid_leave off: every half day is deducted as before', () => {
  setHalfDayCfg(false);
  const e = addEmp('E1');
  fill(e, workDates(MONTH), 'Present', { 0: 'Half Day', 1: 'Half Day', 2: 'Half Day', 3: 'Half Day' });
  const it = item(generateMonthlyPayrollBackend(MONTH), 'E1');
  assert.equal(it.half_day_deduction, 4 * 50000);
  assert.equal(it.net_salary, SALARY - 200000);
});

test('paid leave carry-forward: unused 2 in Aug -> Sept allowance 4 (finalized Aug only)', () => {
  setHalfDayCfg(true, { paid_leave_carry_forward: 1 });
  const e = addEmp('E1');
  fill(e, workDates('2025-08'));
  const aug = generateMonthlyPayrollBackend('2025-08');
  finalizePayrollRun(aug.header.id, 'tester');
  fill(e, workDates('2025-09'), 'Present', { 0: 'Leave', 1: 'Leave', 2: 'Leave', 3: 'Leave', 4: 'Leave' });
  const it = item(generateMonthlyPayrollBackend('2025-09'), 'E1');
  const d = JSON.parse(it.calculation_details);
  assert.equal(d.paidLeaveAllowance, 4);
  assert.equal(d.paidLeaveOpening, 2);
  assert.equal(it.attendance_deduction, Math.round(SALARY / 30)); // 5 leaves - 4 allowance = 1 day (Sept = 30 days)
  // carry-forward off: allowance stays 2 -> 3 days charged
  db.prepare('UPDATE configurations SET paid_leave_carry_forward = 0').run();
  db.prepare("DELETE FROM payroll_items WHERE month = '2025-09'").run();
  db.prepare("DELETE FROM payrolls WHERE month = '2025-09'").run();
  const off = item(generateMonthlyPayrollBackend('2025-09'), 'E1');
  assert.equal(off.attendance_deduction, Math.round(3 * SALARY / 30));
});
