import './helpers.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db, ensureMigrations } = await import('../server/db.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { default: attendanceRoutes } = await import('../features/attendance/backend/attendanceRoutes.js');
const { default: loanRoutes } = await import('../features/loans/backend/loanRoutes.js');
const { default: payrollRoutes } = await import('../features/payroll/backend/payrollRoutes.js');
const { generateMonthlyPayrollBackend } = await import('../features/payroll/backend/payrollLogic.js');

const MONTH = '2025-03'; // Sundays off -> 26 working days
const SALARY = 3100000;  // 100000 paise per day (Calendar Days, 31)

let server, base, adminToken, staffToken;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/payroll', payrollRoutes);
  app.use('/api/loans', loanRoutes);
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
  for (const t of ['audit_log', 'payroll_loan_overrides', 'attendance_adjustments', 'leave_balances', 'loan_repayments', 'payroll_items', 'payrolls', 'loans',
    'leaves', 'attendance_punches', 'attendance', 'salary_history', 'employees', 'holidays', 'configurations']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  setConfig();
});


const put = (run, it, loans, opts) => call('PUT', `/api/payroll/${run.header.id}/items/${it.id}/loan-deductions`, { ...opts, body: { loans } });
const auditRows = (action) => db.prepare('SELECT * FROM audit_log WHERE action = ?').all(action);

function setup() {
  const e = addEmp('LO1');
  fill(e);
  const a = addLoan(e, 'LN001', 1000000, 200000);
  const b = addLoan(e, 'LN002', 500000, 100000);
  const run = generateMonthlyPayrollBackend(MONTH);
  return { e, a, b, run, it: itemOf(run, 'LO1') };
}

test('generation suggests monthly_deduction per loan; GET item returns the loan table', async () => {
  const { a, b, run, it } = setup();
  assert.equal(it.loan_deduction, 300000);
  const r = await call('GET', `/api/payroll/${run.header.id}/items/${it.id}`);
  assert.equal(r.status, 200);
  const la = r.json.loans.find(l => l.loanId === a);
  assert.deepEqual(
    { n: la.loanNumber, o: la.originalPaise, rep: la.repaidPaise, rem: la.remainingPaise, s: la.suggestedPaise, amt: la.amountPaise, ov: la.overridden },
    { n: 'LN001', o: 1000000, rep: 0, rem: 1000000, s: 200000, amt: 200000, ov: false }
  );
  assert.equal(r.json.loans.find(l => l.loanId === b).amountPaise, 100000);
  assert.equal(r.json.capacityPaise, SALARY);
});

test('loan override: zero, partial and above the suggestion update breakdown, deductions and net', async () => {
  const { a, b, run, it } = setup();
  assert.equal((await put(run, it, [{ loan_id: a, amount: 0 }], { token: staffToken })).status, 403, 'admin only');

  let r = await put(run, it, [{ loan_id: a, amount: 0 }]);
  assert.equal(r.status, 200);
  let row = itemRow(it.id);
  assert.equal(row.loan_deduction, 100000);
  assert.equal(row.total_deduction, 100000);
  assert.equal(row.net_salary, SALARY - 100000);
  assert.deepEqual(JSON.parse(row.calculation_details).loans.map(l => [l.loanId, l.amountPaise]), [[b, 100000]]);
  assert.equal(db.prepare('SELECT amount FROM payroll_loan_overrides WHERE loan_id = ?').get(a).amount, 0);
  assert.equal(r.json.loans.find(l => l.loanId === a).overridden, true);

  r = await put(run, it, [{ loan_id: a, amount: 50000 }]);
  assert.equal(itemRow(it.id).loan_deduction, 150000);

  r = await put(run, it, [{ loan_id: a, amount: 450000 }]); // above the 200000 suggestion, below the balance
  assert.equal(r.status, 200);
  row = itemRow(it.id);
  assert.equal(row.loan_deduction, 550000);
  assert.equal(row.net_salary, SALARY - 550000);
  assert.equal(db.prepare('SELECT net_salary FROM payrolls WHERE id = ?').get(run.header.id).net_salary, SALARY - 550000, 'run totals follow');
});

test('loan override validation: > outstanding, negative, non-integer, unknown loan, net < 0 -> 400', async () => {
  const { a, run, it } = setup();
  const before = itemRow(it.id).loan_deduction;
  for (const bad of [
    [{ loan_id: a, amount: 1000001 }], // more than the outstanding balance
    [{ loan_id: a, amount: -1 }],
    [{ loan_id: a, amount: 10.5 }],
    [{ loan_id: a, amount: 'x' }],
    [{ loan_id: 99999, amount: 1 }],
    [{ loan_id: a, amount: 1 }, { loan_id: a, amount: 2 }],
    []
  ]) {
    assert.equal((await put(run, it, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(itemRow(it.id).loan_deduction, before, 'nothing changed');
  assert.equal(auditRows('payroll.loan_override').length, 0);

  // net < 0: a big loan whose balance allows more than the payslip can bear
  const big = addLoan(db.prepare('SELECT employee_id FROM payroll_items WHERE id = ?').get(it.id).employee_id, 'LN900', 9000000, 100000);
  const rr = generateMonthlyPayrollBackend(MONTH);
  const it2 = itemOf(rr, 'LO1');
  assert.equal((await put(rr, it2, [{ loan_id: big, amount: SALARY }])).status, 400, 'total with the other loans exceeds the payslip');
  assert.equal((await put(rr, it2, [{ loan_id: a, amount: 0 }, { loan_id: big, amount: SALARY - 100000 }])).status, 200, 'exactly net 0 is allowed after trimming the others');
});

test('recalculation keeps the override; finalize applies exactly the stored amounts; audit old -> new', async () => {
  const { e, a, b, run, it } = setup();
  assert.equal((await put(run, it, [{ loan_id: a, amount: 123400 }, { loan_id: b, amount: 0 }])).status, 200);

  const audits = auditRows('payroll.loan_override');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].user, 'boss');
  const det = JSON.parse(audits[0].details);
  assert.deepEqual(det.loans.map(l => [l.loanId, l.old, l.new]), [[a, 200000, 123400], [b, 100000, 0]]);
  assert.deepEqual(det.loanDeduction, { old: 300000, new: 123400 });
  assert.equal(det.netSalary.new, SALARY - 123400);

  const run2 = generateMonthlyPayrollBackend(MONTH); // recalculation rebuilds the Draft item
  const it2 = itemOf(run2, 'LO1');
  assert.notEqual(it2.id, it.id);
  assert.equal(it2.loan_deduction, 123400);
  assert.equal(it2.net_salary, SALARY - 123400);
  assert.deepEqual(JSON.parse(it2.calculation_details).loans.map(l => [l.loanId, l.amountPaise]), [[a, 123400]]);

  assert.equal((await fin(run2, it2)).status, 200);
  assert.equal(loan(a).amount_repaid, 123400);
  assert.equal(loan(b).amount_repaid, 0, 'zeroed loan is untouched');
  const reps = db.prepare('SELECT * FROM loan_repayments WHERE employee_id = ?').all(e);
  assert.deepEqual(reps.map(r => [r.loan_id, r.deduction_amount, r.balance_after]), [[a, 123400, 1000000 - 123400]]);

  // Finalized: no more changes
  assert.equal((await put(run2, itemOf(getRun(run2), 'LO1'), [{ loan_id: a, amount: 1 }])).status, 400);
});

function getRun(run) {
  const items = db.prepare('SELECT * FROM payroll_items WHERE payroll_id = ?').all(run.header.id);
  return { header: run.header, items };
}

test('review edit is persisted: override -> reload review item -> value kept, also after the draft is regenerated', async () => {
  const { a, e, run, it } = setup();
  assert.equal((await put(run, it, [{ loan_id: a, amount: 50000 }])).status, 200);
  const reload = async (id) => (await call('GET', `/api/payroll/${run.header.id}/items/${id}`)).json;
  let r = await reload(it.id);
  assert.equal(r.loans.find(l => l.loanId === a).amountPaise, 50000);
  assert.equal(r.item.loan_deduction, 150000);
  assert.equal(r.item.net_salary, SALARY - 150000);
  const run2 = generateMonthlyPayrollBackend(MONTH); // "recalculate payroll" after leaving and coming back
  const it2 = itemOf(run2, 'LO1');
  r = await reload(it2.id);
  assert.equal(r.loans.find(l => l.loanId === a).amountPaise, 50000);
  assert.equal(r.item.net_salary, SALARY - 150000);
  assert.ok(e);
});

test('loan edit updates the draft payslip; admin only; audited', async () => {
  const { a, run, it } = setup();
  assert.equal((await call('PUT', `/api/loans/${a}`, { token: staffToken, body: { monthly_deduction: 100000 } })).status, 403);
  const r = await call('PUT', `/api/loans/${a}`, { body: { original_amount: 1000000, monthly_deduction: 150000, notes: 'edited' } });
  assert.equal(r.status, 200);
  assert.equal(loan(a).monthly_deduction, 150000);
  assert.equal(loan(a).notes, 'edited');
  const row = db.prepare(`SELECT loan_deduction FROM payroll_items WHERE employee_id = ? AND month = ?`).get(it.employee_id, MONTH);
  assert.equal(row.loan_deduction, 150000 + 100000, 'draft recalculated with the new instalment');
  assert.equal(auditRows('loan.edit').length, 1);
  assert.equal((await call('PUT', `/api/loans/${a}`, { body: { original_amount: 100, monthly_deduction: 500 } })).status, 400);
  assert.ok(run);
});

test('loan delete: allowed when unused (draft recalculated), 409 once a deduction is recorded', async () => {
  const { a, b, run, it } = setup();
  let r = await call('DELETE', `/api/loans/${a}`);
  assert.equal(r.status, 200);
  assert.equal(loan(a), undefined);
  assert.equal(db.prepare(`SELECT loan_deduction FROM payroll_items WHERE employee_id = ? AND month = ?`).get(it.employee_id, MONTH).loan_deduction, 100000);
  assert.equal(auditRows('loan.delete').length, 1);
  // finalize records the repayment of the remaining loan -> cannot be deleted any more
  const run2 = generateMonthlyPayrollBackend(MONTH);
  assert.equal((await fin(run2, itemOf(run2, 'LO1'))).status, 200);
  r = await call('DELETE', `/api/loans/${b}`);
  assert.equal(r.status, 409);
  assert.equal(r.json.canClose, true);
  assert.ok(loan(b));
  assert.ok(run && it);
});

test('closing a loan stops future deductions and keeps its history', async () => {
  const { a, b, run, it } = setup();
  assert.equal((await call('POST', `/api/loans/${a}/close`)).status, 200);
  assert.equal(loan(a).status, 'Closed');
  assert.equal(db.prepare(`SELECT loan_deduction FROM payroll_items WHERE employee_id = ? AND month = ?`).get(it.employee_id, MONTH).loan_deduction, 100000);
  assert.equal((await call('POST', `/api/loans/${a}/close`)).status, 409);
  assert.equal((await call('PUT', `/api/loans/${a}`, { body: { monthly_deduction: 1000 } })).status, 409);
  assert.equal(auditRows('loan.close').length, 1);
  assert.ok(b && run);
});
