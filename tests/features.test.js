import './helpers.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { default: attendanceRoutes } = await import('../features/attendance/backend/attendanceRoutes.js');
const { default: payrollRoutes } = await import('../features/payroll/backend/payrollRoutes.js');
const { default: configurationRoutes } = await import('../features/configuration/backend/configurationRoutes.js');
const { default: employeeRoutes } = await import('../features/employees/backend/employeeRoutes.js');
const { default: auditRoutes } = await import('../features/audit/backend/auditRoutes.js');
const { processRawPunches } = await import('../features/attendance/backend/attendanceLogic.js');
const { generateMonthlyPayrollBackend, finalizePayrollRun } = await import('../features/payroll/backend/payrollLogic.js');

const MONTH = '2025-03'; // 31 days; Sundays 2,9,16,23,30 -> 26 Mon-Sat working days
const SALARY = 3100000;  // daily rate 100000 paise on Calendar Days (31)

let server, base, adminToken, staffToken;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.use('/api/employees', employeeRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/payroll', payrollRoutes);
  app.use('/api/configurations', configurationRoutes);
  app.use('/api/audit', auditRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const mk = (name, role) => {
    const id = Number(db.prepare(
      `INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, 'x:y', ?, 0)`
    ).run(name, role).lastInsertRowid);
    return createSession(id).token;
  };
  adminToken = mk('boss', 'Administrator');
  staffToken = mk('clerk', 'Staff');
});
after(() => new Promise(r => server.close(r)));

const call = async (method, path, { token = adminToken, body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json };
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const sched = () => JSON.stringify(Object.fromEntries(DAYS.map(d => [d, d === 'Sunday'
  ? { type: 'Weekly Off' }
  : { type: 'Full Day', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' }])));

function setConfig(extra = {}) {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule) VALUES (2, 'Calendar Days', ?)`).run(sched());
  for (const [k, v] of Object.entries(extra)) db.prepare(`UPDATE configurations SET ${k} = ?`).run(v);
}

function addEmp(code, salary = SALARY) {
  return Number(db.prepare(
    `INSERT INTO employees (employee_code, name, department, designation, joining_date, status, current_salary)
     VALUES (?, ?, 'Ops', 'Staff', '2024-01-01', 'Active', ?)`
  ).run(code, `Emp ${code}`, salary).lastInsertRowid);
}

function workDates(month) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= n; d++) {
    if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 0) out.push(`${month}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

/** Present on every working day (full 09:00-19:00 punches) except the overrides {date: status | {status, in, out}}. */
function fillMonth(empId, month, over = {}) {
  const ins = db.prepare(`INSERT INTO attendance (employee_id, date, status, check_in, check_out) VALUES (?, ?, ?, ?, ?)`);
  for (const d of workDates(month)) {
    const o = over[d];
    if (o === null) continue; // no record
    if (o && typeof o === 'object') ins.run(empId, d, o.status || 'Present', o.in ?? null, o.out ?? null);
    else ins.run(empId, d, o || 'Present', null, null);
  }
}

const item = (res, code) => res.items.find(i => i.employee_code === code);
const gen = (m = MONTH) => generateMonthlyPayrollBackend(m);

beforeEach(() => {
  for (const t of ['audit_log', 'attendance_adjustments', 'leave_balances', 'loan_repayments', 'payroll_items', 'payrolls', 'loans',
    'leaves', 'attendance_punches', 'attendance', 'salary_history', 'employees', 'holidays', 'configurations']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  db.prepare(`DELETE FROM leave_types WHERE name != 'Paid Leave'`).run();
  setConfig();
});

test('migration 8: Paid Leave type seeded, new config columns are neutral', () => {
  const lt = db.prepare('SELECT * FROM leave_types').all();
  assert.equal(lt.length, 1);
  assert.equal(lt[0].name, 'Paid Leave');
  assert.equal(lt[0].paid, 1);
  const cfg = db.prepare('SELECT * FROM configurations').get();
  assert.equal(cfg.late_rule_enabled, 0);
  assert.equal(cfg.overtime_enabled, 0);
  assert.equal(cfg.late_grace_minutes, 0);
  assert.equal(cfg.late_count_per_half_day, 3);
  assert.equal(cfg.half_day_min_hours, null); // raw row; the API / migration 22 default it to 4
  assert.equal(cfg.absent_below_hours, null);
  assert.equal(cfg.overtime_rate_multiplier, 1);
});

test('lunch break overlap is excluded from worked hours and late minutes are stored', () => {
  addEmp('L1');
  // Monday 2025-03-03: 09:20 -> 18:00 = 8h40 minus 1h30 lunch = 7.17h, 20 min late
  processRawPunches([
    { employeeCode: 'L1', timestamp: '2025-03-03 09:20:00', direction: 'IN' },
    { employeeCode: 'L1', timestamp: '2025-03-03 18:00:00', direction: 'OUT' }
  ]);
  let row = db.prepare(`SELECT * FROM attendance WHERE date = '2025-03-03'`).get();
  assert.equal(row.check_in, '09:20');
  assert.equal(row.total_hours, 7.17);
  assert.equal(row.late_minutes, 20);
  // Wednesday: 14:00 -> 19:00 overlaps lunch for 1h => 4h, on time (not late) => 0 late
  processRawPunches([
    { employeeCode: 'L1', timestamp: '2025-03-05 08:55:00', direction: 'IN' },
    { employeeCode: 'L1', timestamp: '2025-03-05 19:00:00', direction: 'OUT' }
  ]);
  row = db.prepare(`SELECT * FROM attendance WHERE date = '2025-03-05'`).get();
  assert.equal(row.total_hours, 8.58); // 10h05 - 1h30
  assert.equal(row.late_minutes, 0);
});

test('legacy time string "09:00 -> 13:30 | 15:00 -> 19:00" yields the same lunch break', () => {
  db.prepare('UPDATE configurations SET working_schedule = ?').run(JSON.stringify({
    Monday: { type: 'Full Day', time: '09:00 AM → 01:30 PM | 03:00 PM → 07:00 PM' }
  }));
  addEmp('L2');
  processRawPunches([
    { employeeCode: 'L2', timestamp: '2025-03-03 09:00:00', direction: 'IN' },
    { employeeCode: 'L2', timestamp: '2025-03-03 19:00:00', direction: 'OUT' }
  ]);
  assert.equal(db.prepare(`SELECT total_hours FROM attendance`).get().total_hours, 8.5);
});

test('defaults do not change payroll: late/OT/hours rules are inert unless enabled', () => {
  const e = addEmp('D1');
  fillMonth(e, MONTH, { '2025-03-03': { in: '10:30', out: '12:00' } }); // very late, very short
  const res = gen();
  assert.equal(item(res, 'D1').total_deduction, 0);
  assert.equal(item(res, 'D1').net_salary, SALARY);
  assert.equal(item(res, 'D1').overtime_pay, 0);
});

test('late rule: every N late arrivals beyond grace costs a half day', () => {
  setConfig({ late_rule_enabled: 1, late_grace_minutes: 10, late_count_per_half_day: 3 });
  const e = addEmp('LT');
  fillMonth(e, MONTH, {
    '2025-03-03': { in: '09:30', out: '19:00' }, // late 30
    '2025-03-04': { in: '09:11', out: '19:00' }, // late 11 (> grace 10)
    '2025-03-05': { in: '09:10', out: '19:00' }, // late 10 = within grace
    '2025-03-06': { in: '09:45', out: '19:00' }  // 3rd counted late
  });
  const res = gen();
  const it = item(res, 'LT');
  const d = JSON.parse(it.calculation_details);
  assert.equal(d.lateCount, 3);
  assert.equal(d.lateHalfDays, 1);
  assert.equal(it.half_day_deduction, 50000);
  assert.equal(it.net_salary, SALARY - 50000);
});

test('half_day_min_hours / absent_below_hours turn short days into Half Day / Absent', () => {
  setConfig({ half_day_min_hours: 5, absent_below_hours: 2, half_day_uses_paid_leave: 0 }); // old behaviour: half days never use the allowance
  const e = addEmp('HR');
  fillMonth(e, MONTH, {
    '2025-03-03': { in: '09:00', out: '12:00' }, // 3h -> Half Day
    '2025-03-04': { in: '09:00', out: '10:00' }, // 1h -> Absent (covered by 2-day quota)
    '2025-03-05': { in: '09:00', out: '19:00' }
  });
  const it = item(gen(), 'HR');
  assert.equal(it.half_day_deduction, 50000);
  assert.equal(it.attendance_deduction, 0); // 1 absence within quota of 2
  const d = JSON.parse(it.calculation_details);
  assert.equal(d.hoursRuleHalfDays, 1);
  assert.equal(d.hoursRuleAbsentDays, 1);
});

test('overtime on/off: paid per hour beyond scheduled hours using daily rate / scheduled hours', () => {
  const e = addEmp('OT');
  fillMonth(e, MONTH, { '2025-03-03': { in: '09:00', out: '20:00' } }); // 11h - 1.5h lunch = 9.5h vs 8.5h scheduled
  assert.equal(item(gen(), 'OT').overtime_pay, 0);
  setConfig({ overtime_enabled: 1, overtime_rate_multiplier: 1.5 });
  const it = item(gen(), 'OT');
  assert.equal(it.overtime_hours, 1);
  assert.equal(it.overtime_pay, Math.round((1 / 8.5) * 100000 * 1.5)); // 17647
  assert.equal(it.net_salary, Math.floor((SALARY + it.overtime_pay + 50) / 100) * 100);
});

test('holidays: paid -> no deduction, unpaid -> one day deducted; CRUD validates', async () => {
  const e = addEmp('H1');
  fillMonth(e, MONTH, { '2025-03-14': null });
  let r = await call('POST', '/api/configurations/holidays', { body: { date: '2025-03-14', name: 'Holi' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.paid, 1);
  assert.equal(item(gen(), 'H1').total_deduction, 0);
  assert.equal((await call('POST', '/api/configurations/holidays', { body: { date: '2025-03-14', name: 'Dup' } })).status, 409);
  assert.equal((await call('POST', '/api/configurations/holidays', { body: { date: 'bad', name: 'x' } })).status, 400);
  r = await call('PUT', `/api/configurations/holidays/${r.json.id}`, { body: { paid: false } });
  assert.equal(r.json.paid, 0);
  const it = item(gen(), 'H1');
  assert.equal(it.attendance_deduction, 100000);
  assert.equal(it.net_salary, SALARY - 100000);
  assert.equal((await call('GET', '/api/configurations/holidays?month=2025-03')).json.length, 1);
  assert.equal((await call('DELETE', `/api/configurations/holidays/${r.json.id}`)).status, 200);
  assert.equal((await call('GET', '/api/configurations/holidays')).json.length, 0);
});

test('leave types: own quota, paid flag, over-quota days deducted; legacy statuses unchanged', async () => {
  let r = await call('POST', '/api/configurations/leave-types', { body: { name: 'Casual Leave', monthly_quota: 1, paid: true } });
  assert.equal(r.status, 201);
  assert.equal((await call('POST', '/api/configurations/leave-types', { body: { name: 'casual leave' } })).status, 409);
  assert.equal((await call('POST', '/api/configurations/leave-types', { body: { name: 'Absent' } })).status, 400);
  await call('POST', '/api/configurations/leave-types', { body: { name: 'Sabbatical', monthly_quota: 5, paid: false } });
  assert.equal((await call('GET', '/api/configurations/leave-types')).json.length, 3);

  const e = addEmp('LV');
  fillMonth(e, MONTH, {
    '2025-03-03': 'Casual Leave', '2025-03-04': 'Casual Leave', '2025-03-05': 'Casual Leave', // 1 free, 2 charged
    '2025-03-06': 'Sabbatical',                                                                 // unpaid type: charged
    '2025-03-07': 'Paid Leave'                                                                  // legacy: never deducted
  });
  const it = item(gen(), 'LV');
  assert.equal(it.attendance_deduction, 300000);
  const d = JSON.parse(it.calculation_details);
  assert.equal(d.customLeaveDays, 4);
  assert.equal(d.paidLeaveDays, 1);
});

test('leave carry-forward: balances written only at finalize and feed next month', async () => {
  await call('POST', '/api/configurations/leave-types', { body: { name: 'Earned Leave', monthly_quota: 1, carry_forward: true, paid: true } });
  const e = addEmp('CF');
  fillMonth(e, '2025-03');
  fillMonth(e, '2025-04', { '2025-04-01': 'Earned Leave', '2025-04-02': 'Earned Leave' });
  const mar = gen('2025-03');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM leave_balances').get().c, 0, 'draft must not write balances');
  finalizePayrollRun(mar.header.id, 'tester');
  const bal = db.prepare('SELECT * FROM leave_balances WHERE employee_id = ?').get(e);
  assert.deepEqual([bal.month, bal.opening, bal.used, bal.closing], ['2025-03', 0, 0, 1]);
  // April: quota 1 + carried 1 = 2 days free
  const apr = item(gen('2025-04'), 'CF');
  assert.equal(apr.attendance_deduction, 0);
  const d = JSON.parse(apr.calculation_details);
  assert.equal(d.leaveUsage[0].opening, 1);
  finalizePayrollRun(apr.payroll_id, 'tester');
  const aprBal = db.prepare(`SELECT * FROM leave_balances WHERE month = '2025-04'`).get();
  assert.deepEqual([aprBal.opening, aprBal.used, aprBal.closing], [1, 2, 0]);
});

test('adjustments: approved overrides the day, pending does not, On Duty is paid, finalized month -> 409', async () => {
  const e = addEmp('AJ');
  fillMonth(e, MONTH, { '2025-03-03': 'Unpaid Leave', '2025-03-04': 'Unpaid Leave', '2025-03-05': 'Unpaid Leave' });
  assert.equal(item(gen(), 'AJ').attendance_deduction, 300000);

  const mkAdj = (date, status) => call('POST', '/api/attendance/adjustments',
    { token: staffToken, body: { employee_id: e, date, status, reason: 'Forgot to punch' } });
  const a1 = await mkAdj('2025-03-03', 'Present');
  const a2 = await mkAdj('2025-03-04', 'On Duty');
  assert.equal(a1.status, 201);
  assert.equal(a1.json.approval_status, 'Pending');
  assert.equal(item(gen(), 'AJ').attendance_deduction, 300000, 'pending changes nothing');

  assert.equal((await call('POST', `/api/attendance/adjustments/${a1.json.id}/approve`)).status, 200);
  assert.equal((await call('POST', `/api/attendance/adjustments/${a2.json.id}/approve`)).status, 200);
  assert.equal(item(gen(), 'AJ').attendance_deduction, 100000);

  // a rejected one does not count and frees the date for a new request
  const a3 = await mkAdj('2025-03-05', 'Present');
  await call('POST', `/api/attendance/adjustments/${a3.json.id}/reject`);
  assert.equal(item(gen(), 'AJ').attendance_deduction, 100000);
  assert.equal((await mkAdj('2025-03-05', 'Present')).status, 201);

  // finalize March, then every change is refused
  const run = gen();
  finalizePayrollRun(run.header.id, 'tester');
  assert.equal((await mkAdj('2025-03-10', 'Present')).status, 409);
  const pending = db.prepare(`SELECT id FROM attendance_adjustments WHERE approval_status = 'Pending'`).get();
  assert.equal((await call('POST', `/api/attendance/adjustments/${pending.id}/approve`)).status, 409);
  assert.equal((await call('DELETE', `/api/attendance/adjustments/${pending.id}`)).status, 409);
  // other month is still open
  assert.equal((await call('POST', '/api/attendance/adjustments',
    { body: { employee_id: e, date: '2025-04-02', status: 'Absent', reason: 'x' } })).status, 201);
});

test('adjustment approval roles, validation, filters and audit trail', async () => {
  const e = addEmp('AP');
  const post = (token, body) => call('POST', '/api/attendance/adjustments', { token, body });
  const ok = { employee_id: e, date: '2025-03-10', status: 'Half Day', reason: 'Doctor' };

  assert.equal((await post(staffToken, { ...ok, reason: ' ' })).status, 400);
  assert.equal((await post(staffToken, { ...ok, status: 'Nonsense' })).status, 400);
  assert.equal((await post(staffToken, { ...ok, check_in: '99:99' })).status, 400);
  assert.equal((await post(staffToken, { ...ok, approval_status: 'Approved' })).status, 403);
  assert.equal((await call('POST', '/api/attendance/adjustments', { token: null, body: ok })).status, 401);

  const p = await post(staffToken, ok);
  assert.equal(p.status, 201);
  assert.equal(p.json.requested_by, 'clerk');
  assert.equal((await post(staffToken, ok)).status, 409, 'one active adjustment per employee/date');
  assert.equal((await call('POST', `/api/attendance/adjustments/${p.json.id}/approve`, { token: staffToken })).status, 403);
  assert.equal((await call('POST', `/api/attendance/adjustments/${p.json.id}/reject`, { token: staffToken })).status, 403);

  const approved = await call('POST', `/api/attendance/adjustments/${p.json.id}/approve`);
  assert.equal(approved.json.approval_status, 'Approved');
  assert.equal(approved.json.approved_by, 'boss');
  assert.ok(approved.json.approved_at);
  assert.equal((await call('POST', `/api/attendance/adjustments/${p.json.id}/reject`)).status, 409);

  const direct = await post(adminToken, { ...ok, date: '2025-03-11', status: 'Absent', approval_status: 'Approved' });
  assert.equal(direct.status, 201);
  assert.equal(direct.json.approval_status, 'Approved');
  assert.equal(direct.json.approved_by, 'boss');

  const pend = await post(staffToken, { ...ok, date: '2025-03-12' });
  assert.equal((await call('DELETE', `/api/attendance/adjustments/${approved.json.id}`)).status, 409);
  assert.equal((await call('DELETE', `/api/attendance/adjustments/${pend.json.id}`, { token: staffToken })).status, 200);

  assert.equal((await call('GET', `/api/attendance/adjustments?month=2025-03&employee=${e}&status=Approved`)).json.length, 2);
  assert.equal((await call('GET', '/api/attendance/adjustments?status=Pending')).json.length, 0);

  const audit = await call('GET', '/api/audit?entity=attendance_adjustment');
  assert.equal(audit.status, 200);
  const actions = audit.json.map(a => a.action);
  for (const a of ['adjustment.create', 'adjustment.approve', 'adjustment.create_approved', 'adjustment.delete']) {
    assert.ok(actions.includes(a), `audit has ${a}`);
  }
  assert.equal(audit.json.find(a => a.action === 'adjustment.approve').user, 'boss');
  assert.equal((await call('GET', '/api/audit', { token: staffToken })).status, 403);
});

test('salary by effective date: mid-month revision is pro-rated by days; fallback to current_salary', async () => {
  const e = addEmp('SR', 6200000);
  fillMonth(e, MONTH);
  assert.equal(item(gen(), 'SR').salary_snapshot, 6200000, 'no history -> current_salary');

  const h = db.prepare('INSERT INTO salary_history (employee_id, effective_date, monthly_salary) VALUES (?, ?, ?)');
  h.run(e, '2025-01-01', 3100000);
  assert.equal(item(gen(), 'SR').salary_snapshot, 3100000, 'effective history row wins over current_salary');
  h.run(e, '2025-03-16', 6200000); // 15 days at 31,000 + 16 days at 62,000
  const it = item(gen(), 'SR');
  assert.equal(it.salary_snapshot, Math.round((15 * 3100000 + 16 * 6200000) / 31));
  assert.equal(it.gross_salary, it.salary_snapshot);
  assert.match(JSON.parse(it.calculation_details).warnings.join(' '), /revised/);
  // next month: fully on the new salary
  fillMonth(e, '2025-04');
  assert.equal(item(gen('2025-04'), 'SR').salary_snapshot, 6200000);
});

test('PUT employee salary + effective_date records dated history, audit, and current_salary follows today', async () => {
  const e = addEmp('PS', 3000000);
  let r = await call('PUT', `/api/employees/${e}`, { body: { salary: 4000000, effective_date: '2025-02-01' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.current_salary, 4000000);
  let h = db.prepare('SELECT * FROM salary_history WHERE employee_id = ?').all(e);
  assert.equal(h.length, 1);
  assert.equal(h[0].effective_date, '2025-02-01');

  // default date = today
  await call('PUT', `/api/employees/${e}`, { body: { current_salary: 4500000 } });
  h = db.prepare('SELECT * FROM salary_history WHERE employee_id = ? ORDER BY id').all(e);
  assert.ok(h[1].effective_date);
  assert.equal(h[1].monthly_salary, 4500000);

  // a future-dated revision is stored but does not change current_salary yet
  r = await call('PUT', `/api/employees/${e}`, { body: { salary: 9000000, effective_date: '2999-01-01' } });
  assert.equal(r.json.current_salary, 4500000);
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { salary: 1, effective_date: 'nope' } })).status, 400);

  const audit = (await call('GET', '/api/audit?entity=employee')).json.filter(a => a.action === 'employee.salary_change');
  assert.equal(audit.length, 3);
  assert.equal(audit[audit.length - 1].details.effectiveDate, '2025-02-01');
});

test('mark-paid: only when Finalized/Locked, once, unmark, audited', async () => {
  const e = addEmp('MP');
  fillMonth(e, MONTH);
  const run = gen();
  const itemId = item(run, 'MP').id;
  const url = `/api/payroll/${run.header.id}/items/${itemId}/mark-paid`;
  assert.equal((await call('POST', url, { body: { payment_mode: 'Cash' } })).status, 400, 'Draft payroll');
  finalizePayrollRun(run.header.id, 'tester');

  const r = await call('POST', url, { body: { payment_mode: 'UPI', payment_note: 'ref 123' } });
  assert.equal(r.status, 200);
  assert.ok(r.json.paid_at);
  assert.equal(r.json.payment_mode, 'UPI');
  assert.equal(r.json.payment_note, 'ref 123');
  assert.equal((await call('POST', url, { body: {} })).status, 409);
  assert.equal((await call('POST', `/api/payroll/${run.header.id}/items/999999/mark-paid`, { body: {} })).status, 404);

  const u = await call('POST', `/api/payroll/${run.header.id}/items/${itemId}/unmark-paid`);
  assert.equal(u.status, 200);
  assert.equal(u.json.paid_at, null);
  assert.equal(u.json.payment_mode, null);
  const acts = (await call('GET', '/api/audit?entity=payroll_item')).json.map(a => a.action);
  assert.deepEqual(acts.sort(), ['payroll.mark_paid', 'payroll.unmark_paid']);
});

test('per-employee day breakdown: schedule, punches, hours, late, adjustment, effective status, deduction', async () => {
  setConfig({ late_rule_enabled: 1, late_grace_minutes: 5 });
  const e = addEmp('BD');
  fillMonth(e, MONTH, {
    '2025-03-03': { in: '09:20', out: '18:00' },
    '2025-03-04': 'Absent',
    '2025-03-05': null
  });
  db.prepare(`INSERT INTO holidays (date, name, paid) VALUES ('2025-03-06', 'Fest', 0)`).run();
  db.prepare(`UPDATE attendance SET status = 'Absent' WHERE date = '2025-03-06'`).run();
  db.prepare(`INSERT INTO attendance_adjustments (employee_id, date, status, reason, approval_status, requested_by)
              VALUES (?, '2025-03-07', 'Absent', 'test', 'Pending', 'clerk')`).run(e);

  const r = await call('GET', `/api/payroll/${MONTH}/employee/${e}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.days.length, 31);
  const day = (d) => r.json.days.find(x => x.date === d);
  const d3 = day('2025-03-03');
  assert.deepEqual(d3.scheduled, { start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00', hours: 8.5 });
  assert.equal(d3.check_in, '09:20');
  assert.equal(d3.worked_hours, 7.17);
  assert.equal(d3.late_minutes, 20);
  assert.equal(d3.late_counted, true);
  assert.equal(d3.effective_status, 'Present');
  assert.equal(day('2025-03-02').effective_status, 'Weekly Off');
  assert.equal(day('2025-03-04').deduction_paise, 0); // first absence is inside the 2-day quota
  assert.equal(day('2025-03-05').source, 'missing');
  assert.equal(day('2025-03-05').effective_status, 'Absent');
  assert.equal(day('2025-03-06').effective_status, 'Holiday');
  assert.equal(day('2025-03-06').deduction_paise, 100000); // unpaid holiday
  assert.equal(day('2025-03-07').adjustment.approval_status, 'Pending');
  assert.equal(day('2025-03-07').attendance_status, 'Present');
  assert.equal(day('2025-03-07').effective_status, 'Present'); // pending does not apply
  assert.equal(r.json.dailyRatePaise, 100000);
  assert.equal((await call('GET', `/api/payroll/${MONTH}/employee/99999`)).status, 404);
  assert.equal((await call('GET', `/api/payroll/2025-13/employee/${e}`)).status, 400);
});

test('configuration route stores the new rule keys; blank clears nullable thresholds', async () => {
  let r = await call('PUT', '/api/configurations', {
    body: { late_rule_enabled: true, late_grace_minutes: 15, late_count_per_half_day: 4, half_day_min_hours: 4.5,
      absent_below_hours: 2, overtime_enabled: 1, overtime_rate_multiplier: 2 }
  });
  assert.equal(r.status, 200);
  assert.deepEqual(
    [r.json.late_rule_enabled, r.json.late_grace_minutes, r.json.late_count_per_half_day, r.json.half_day_min_hours,
      r.json.absent_below_hours, r.json.overtime_enabled, r.json.overtime_rate_multiplier],
    [1, 15, 4, 4.5, 2, 1, 2]
  );
  r = await call('PUT', '/api/configurations', { body: { half_day_min_hours: null, absent_below_hours: '' } });
  assert.equal(r.json.half_day_min_hours, null);
  assert.equal(r.json.absent_below_hours, null);
  assert.equal(r.json.late_grace_minutes, 15, 'untouched keys survive');
  assert.equal((await call('PUT', '/api/configurations', { body: { late_count_per_half_day: 0 } })).status, 400);
  assert.equal((await call('PUT', '/api/configurations', { body: { half_day_min_hours: 'abc' } })).status, 400);
});

test('PUT employee joining_date: validated (format, not future, <= relieving) and saved', async () => {
  const e = addEmp('JD', 3000000);
  let r = await call('PUT', `/api/employees/${e}`, { body: { joining_date: '2024-05-06' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.joining_date, '2024-05-06');
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { joining_date: '06/05/2024' } })).status, 400);
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { joining_date: '2024-02-31' } })).status, 400);
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { joining_date: '2999-01-01' } })).status, 400);
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { relieving_date: '2024-08-01' } })).status, 200);
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { joining_date: '2024-09-01' } })).status, 400);
  assert.equal((await call('PUT', `/api/employees/${e}`, { body: { joining_date: '2024-07-01' } })).status, 200);
  assert.equal(db.prepare('SELECT joining_date FROM employees WHERE id = ?').get(e).joining_date, '2024-07-01');
});

test('POST employee defaults department to General', async () => {
  const r = await call('POST', '/api/employees', { body: { employee_code: 'GEN1', name: 'Gen', current_salary: 100 } });
  assert.equal(r.status, 201);
  assert.equal(r.json.department, 'General');
});
