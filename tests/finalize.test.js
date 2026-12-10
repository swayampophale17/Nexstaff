import './helpers.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db, ensureMigrations } = await import('../server/db.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { default: attendanceRoutes } = await import('../features/attendance/backend/attendanceRoutes.js');
const { default: payrollRoutes } = await import('../features/payroll/backend/payrollRoutes.js');
const { generateMonthlyPayrollBackend, finalizePayrollRun, PayrollValidationError } = await import('../features/payroll/backend/payrollLogic.js');

const MONTH = '2025-03'; // Sundays off -> 26 working days
const SALARY = 3100000;  // 100000 paise per day (Calendar Days, 31)

let server, base, adminToken, staffToken;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/payroll', payrollRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const mk = (name, role) => {
    const id = Number(db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, 'x:y', ?, 0)`).run(name, role).lastInsertRowid);
    return createSession(id).token;
  };
  adminToken = mk('boss', 'Administrator');
  staffToken = mk('clerk', 'Staff');
});
after(() => new Promise(r => server.close(r)));

const call = async (method, path, { token = adminToken, body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json };
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function setConfig() {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule) VALUES (2, 'Calendar Days', ?)`)
    .run(JSON.stringify(Object.fromEntries(DAYS.map(d => [d, { type: d === 'Sunday' ? 'Weekly Off' : 'Full Day' }]))));
}
function addEmp(code) {
  return Number(db.prepare(
    `INSERT INTO employees (employee_code, name, department, designation, joining_date, status, current_salary)
     VALUES (?, ?, 'Ops', 'Staff', '2024-01-01', 'Active', ?)`
  ).run(code, `Emp ${code}`, SALARY).lastInsertRowid);
}
const workDates = () => {
  const out = [];
  for (let d = 1; d <= 31; d++) if (new Date(Date.UTC(2025, 2, d)).getUTCDay() !== 0) out.push(`${MONTH}-${String(d).padStart(2, '0')}`);
  return out;
};
function fill(empId, over = {}) {
  const ins = db.prepare('INSERT INTO attendance (employee_id, date, status) VALUES (?, ?, ?)');
  for (const d of workDates()) ins.run(empId, d, over[d] || 'Present');
}
function addLoan(empId, no, orig, monthly) {
  return Number(db.prepare(
    `INSERT INTO loans (loan_number, employee_id, original_amount, monthly_deduction, start_date, status, created_at)
     VALUES (?, ?, ?, ?, '2025-01-01', 'Active', '2025-01-01 10:00:00')`
  ).run(no, empId, orig, monthly).lastInsertRowid);
}
const loan = (id) => db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
const itemOf = (res, code) => res.items.find(i => i.employee_code === code);
const itemRow = (id) => db.prepare('SELECT * FROM payroll_items WHERE id = ?').get(id);
const fin = (run, it, opts) => call('POST', `/api/payroll/${run.header.id}/items/${it.id}/finalize`, opts);
const unlock = (run, it, reason, opts = {}) => call('POST', `/api/payroll/${run.header.id}/items/${it.id}/unlock`, { ...opts, body: { reason } });

beforeEach(() => {
  for (const t of ['audit_log', 'attendance_adjustments', 'leave_balances', 'loan_repayments', 'payroll_items', 'payrolls', 'loans',
    'leaves', 'attendance_punches', 'attendance', 'salary_history', 'employees', 'holidays', 'configurations']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  setConfig();
});

test('migration 10: items of already Finalized/Locked runs become Finalized', () => {
  const e = addEmp('M1');
  fill(e);
  const run = generateMonthlyPayrollBackend(MONTH);
  assert.equal(itemOf(run, 'M1').status, 'Draft');
  db.prepare(`UPDATE payrolls SET status = 'Locked', finalized_by = 'old' WHERE id = ?`).run(run.header.id);
  db.prepare('DELETE FROM schema_migrations WHERE version = 10').run();
  assert.equal(ensureMigrations().ok, true);
  const it = itemRow(itemOf(run, 'M1').id);
  assert.equal(it.status, 'Finalized');
  assert.equal(it.finalized_by, 'old');
  assert.ok(it.finalized_at);
});

test('finalizing one employee applies only their loan repayment, once, and locks the item', async () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2');
  fill(e1); fill(e2);
  const l1 = addLoan(e1, 'L1', 1000000, 300000);
  const l2 = addLoan(e2, 'L2', 1000000, 200000);
  const run = generateMonthlyPayrollBackend(MONTH);
  const it1 = itemOf(run, 'E1');

  assert.equal((await fin(run, it1, { token: staffToken })).status, 403, 'admin only');
  const r = await fin(run, it1);
  assert.equal(r.status, 200);
  assert.equal(r.json.item.status, 'Finalized');
  assert.equal(r.json.item.finalized_by, 'boss');
  assert.equal(r.json.runFinalized, false);
  assert.equal(loan(l1).amount_repaid, 300000);
  assert.equal(loan(l2).amount_repaid, 0, 'other employee untouched');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM loan_repayments').get().c, 1);

  assert.equal((await fin(run, it1)).status, 409, 'cannot finalize twice');
  assert.equal(loan(l1).amount_repaid, 300000, 'loan not applied twice');
  assert.equal(db.prepare('SELECT status FROM payrolls').get().status, 'Draft');
  assert.equal(itemRow(itemOf(run, 'E2').id).status, 'Draft');
});

test('"Finalize all remaining" skips already finalized items (no double loan repayment)', async () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2');
  fill(e1); fill(e2);
  const l1 = addLoan(e1, 'L1', 1000000, 300000);
  const l2 = addLoan(e2, 'L2', 1000000, 200000);
  const run = generateMonthlyPayrollBackend(MONTH);
  await fin(run, itemOf(run, 'E1'));
  finalizePayrollRun(run.header.id, 'tester');
  assert.equal(loan(l1).amount_repaid, 300000);
  assert.equal(loan(l2).amount_repaid, 200000);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM loan_repayments').get().c, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM payroll_items WHERE status = ?').get('Finalized').c, 2);
});

test('unlock reverses the loan repayments, returns the item to Draft and is audited', async () => {
  const e1 = addEmp('E1');
  fill(e1);
  const l1 = addLoan(e1, 'L1', 300000, 300000); // fully repaid by one instalment -> Completed
  const run = generateMonthlyPayrollBackend(MONTH);
  const it = itemOf(run, 'E1');
  await fin(run, it);
  assert.equal(loan(l1).status, 'Completed');

  assert.equal((await unlock(run, it, 'x', { token: staffToken })).status, 403);
  assert.equal((await unlock(run, it, '  ')).status, 400, 'reason required');
  const r = await unlock(run, it, 'Wrong loan amount');
  assert.equal(r.status, 200);
  assert.equal(r.json.item.status, 'Draft');
  assert.equal(r.json.item.unlock_reason, 'Wrong loan amount');
  assert.equal(r.json.item.finalized_at, null);
  assert.equal(loan(l1).amount_repaid, 0);
  assert.equal(loan(l1).status, 'Active');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM loan_repayments').get().c, 0);
  const audit = db.prepare(`SELECT * FROM audit_log WHERE action = 'payroll.item_unlock'`).all();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].user, 'boss');
  assert.match(audit[0].details, /Wrong loan amount/);

  assert.equal((await unlock(run, it, 'again')).status, 409, 'not finalized any more');
  // finalize again applies the loan exactly once more
  assert.equal((await fin(run, it)).status, 200);
  assert.equal(loan(l1).amount_repaid, 300000);
});

test('unlock is refused when the run is Locked or the payslip is marked paid', async () => {
  const e1 = addEmp('E1');
  fill(e1);
  const run = generateMonthlyPayrollBackend(MONTH);
  const it = itemOf(run, 'E1');
  await fin(run, it);
  assert.equal((await call('POST', `/api/payroll/${run.header.id}/items/${it.id}/mark-paid`, { body: { payment_mode: 'Cash' } })).status, 200);
  assert.equal((await unlock(run, it, 'oops')).status, 409);
  await call('POST', `/api/payroll/${run.header.id}/items/${it.id}/unmark-paid`);
  await call('POST', `/api/payroll/${run.header.id}/lock`);
  assert.equal((await unlock(run, it, 'oops')).status, 400);
});

test('mark paid works per Finalized item while the run is still Draft; Draft items are refused', async () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2');
  fill(e1); fill(e2);
  const run = generateMonthlyPayrollBackend(MONTH);
  const paid = (it) => call('POST', `/api/payroll/${run.header.id}/items/${it.id}/mark-paid`, { body: { payment_mode: 'UPI' } });
  assert.equal((await paid(itemOf(run, 'E1'))).status, 400);
  await fin(run, itemOf(run, 'E1'));
  assert.equal((await paid(itemOf(run, 'E1'))).status, 200);
  assert.equal((await paid(itemOf(run, 'E2'))).status, 400);
});

test('recalculate rebuilds only Draft items; finalized ones stay untouched; new employees get Draft items', async () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2');
  fill(e1); fill(e2);
  const run = generateMonthlyPayrollBackend(MONTH);
  const it1 = itemOf(run, 'E1');
  const it2 = itemOf(run, 'E2');
  await fin(run, it1);

  // attendance changes for both, and a new employee joins
  db.prepare(`UPDATE attendance SET status = 'Absent' WHERE date IN ('2025-03-03','2025-03-04','2025-03-05')`).run();
  const e3 = addEmp('E3');
  fill(e3);

  const again = generateMonthlyPayrollBackend(MONTH);
  const a1 = itemOf(again, 'E1');
  const a2 = itemOf(again, 'E2');
  const a3 = itemOf(again, 'E3');
  assert.equal(a1.id, it1.id, 'finalized item is the same row');
  assert.equal(a1.status, 'Finalized');
  assert.equal(a1.net_salary, it1.net_salary, 'finalized net unchanged');
  assert.equal(a1.calculation_details, it1.calculation_details);
  assert.equal(a2.status, 'Draft');
  assert.notEqual(a2.net_salary, it2.net_salary, 'draft item recalculated');
  assert.equal(a3.status, 'Draft');
  assert.equal(again.items.length, 3);
  const sum = (k) => again.items.reduce((s, i) => s + i[k], 0);
  assert.equal(again.header.total_employees, 3);
  assert.equal(again.header.net_salary, sum('net_salary'));
  assert.equal(again.header.gross_salary, sum('gross_salary'));
  assert.equal(again.header.total_deductions, sum('total_deduction'));
});

test('finalizing the last item finalizes the run automatically; then generate is refused; unlock reopens it', async () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2');
  fill(e1); fill(e2);
  const run = generateMonthlyPayrollBackend(MONTH);
  await fin(run, itemOf(run, 'E1'));
  const last = await fin(run, itemOf(run, 'E2'));
  assert.equal(last.json.runFinalized, true);
  assert.equal(last.json.header.status, 'Finalized');
  assert.equal(db.prepare('SELECT status FROM payrolls').get().status, 'Finalized');
  assert.throws(() => generateMonthlyPayrollBackend(MONTH), PayrollValidationError);

  const r = await unlock(run, itemOf(run, 'E1'), 'recheck');
  assert.equal(r.status, 200);
  assert.equal(r.json.header.status, 'Draft');
  assert.doesNotThrow(() => generateMonthlyPayrollBackend(MONTH));
});

test('adjusting a day of a Finalized employee -> 409; other employees are unaffected', async () => {
  const e1 = addEmp('E1');
  const e2 = addEmp('E2');
  fill(e1); fill(e2);
  const run = generateMonthlyPayrollBackend(MONTH);
  await fin(run, itemOf(run, 'E1'));
  const adj = (employee_id) => call('POST', '/api/attendance/adjustments', {
    body: { employee_id, date: '2025-03-10', status: 'Absent', reason: 'test' }
  });
  assert.equal((await adj(e1)).status, 409);
  assert.equal((await adj(e2)).status, 201);

  // approve/delete of an existing pending adjustment is blocked after finalizing too
  const pending = db.prepare(`SELECT id FROM attendance_adjustments WHERE employee_id = ?`).get(e2);
  await fin(run, itemOf(run, 'E2'));
  assert.equal((await call('POST', `/api/attendance/adjustments/${pending.id}/approve`)).status, 409);
});
