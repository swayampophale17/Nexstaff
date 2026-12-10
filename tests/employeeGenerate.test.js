import './helpers.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { default: payrollRoutes } = await import('../features/payroll/backend/payrollRoutes.js');
const { generateMonthlyPayrollBackend } = await import('../features/payroll/backend/payrollLogic.js');

const MONTH = '2025-03';
let server, base, token;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.use('/api/payroll', payrollRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const id = Number(db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES ('boss2', 'x:y', 'Administrator', 0)`).run().lastInsertRowid);
  token = createSession(id).token;
});
after(() => new Promise(r => server.close(r)));

const post = async (path, body) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body || {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const addEmp = (code, o = {}) => Number(db.prepare(
  `INSERT INTO employees (employee_code, name, department, designation, joining_date, status, current_salary, employee_type)
   VALUES (?, ?, 'Ops', 'Staff', '2024-01-01', 'Active', ?, ?)`
).run(code, `Emp ${code}`, o.salary ?? 3100000, o.type || 'Staff').lastInsertRowid);

beforeEach(() => {
  for (const t of ['loan_repayments', 'payroll_items', 'payrolls', 'loans', 'leaves', 'attendance', 'employees', 'configurations']) db.prepare(`DELETE FROM ${t}`).run();
});

test('per-employee generate creates the run with only that employee', async () => {
  const a = addEmp('A1'); addEmp('B1');
  const r = await post(`/api/payroll/${MONTH}/employees/${a}/generate`);
  assert.equal(r.status, 200);
  assert.equal(r.json.item.employee_id, a);
  assert.equal(r.json.items.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_items').get().n, 1);
  const again = await post(`/api/payroll/${MONTH}/employees/${a}/generate`); // recompute, no duplicate
  assert.equal(again.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_items').get().n, 1);
});

test('per-employee generate: 409 finalized, 400 needs setup / owner, 404 unknown', async () => {
  const a = addEmp('A1'); const noSal = addEmp('N1', { salary: 0 }); const o = addEmp('O1', { type: 'Owner' });
  await post(`/api/payroll/${MONTH}/employees/${a}/generate`);
  const run = db.prepare('SELECT id FROM payrolls').get();
  const it = db.prepare('SELECT id FROM payroll_items').get();
  assert.equal((await post(`/api/payroll/${run.id}/items/${it.id}/finalize`)).status, 200);
  assert.equal((await post(`/api/payroll/${MONTH}/employees/${a}/generate`)).status, 409);
  const ns = await post(`/api/payroll/${MONTH}/employees/${noSal}/generate`);
  assert.equal(ns.status, 400); assert.match(ns.json.error, /salary/i);
  assert.equal((await post(`/api/payroll/${MONTH}/employees/${o}/generate`)).status, 400);
  assert.equal((await post(`/api/payroll/${MONTH}/employees/99999/generate`)).status, 404);
});

test('month generate keeps finalized items and adds the rest', async () => {
  const a = addEmp('A1'); const b = addEmp('B1');
  await post(`/api/payroll/${MONTH}/employees/${a}/generate`);
  const run = db.prepare('SELECT id FROM payrolls').get();
  const it = db.prepare('SELECT * FROM payroll_items').get();
  await post(`/api/payroll/${run.id}/items/${it.id}/finalize`);
  const before = db.prepare('SELECT id, net_salary FROM payroll_items WHERE employee_id = ?').get(a);
  const res = generateMonthlyPayrollBackend(MONTH);
  assert.equal(res.items.length, 2);
  const after = db.prepare('SELECT id, net_salary, status FROM payroll_items WHERE employee_id = ?').get(a);
  assert.deepEqual([after.id, after.net_salary, after.status], [before.id, before.net_salary, 'Finalized']);
  assert.ok(res.items.find(i => i.employee_id === b));
});

test('mark paid stores mode, date and reference; unmark clears; xlsx builder yields a zip', async () => {
  const a = addEmp('A1');
  await post(`/api/payroll/${MONTH}/employees/${a}/generate`);
  const run = db.prepare('SELECT id FROM payrolls').get();
  const it = db.prepare('SELECT id FROM payroll_items').get();
  assert.equal((await post(`/api/payroll/${run.id}/items/${it.id}/mark-paid`, { payment_mode: 'Cheque' })).status, 400); // not finalized yet
  await post(`/api/payroll/${run.id}/items/${it.id}/finalize`);
  const r = await post(`/api/payroll/${run.id}/items/${it.id}/mark-paid`, { payment_mode: 'Cheque', payment_note: 'CHQ 000123', paid_at: '2025-04-02' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.payment_mode, r.json.payment_note, r.json.paid_at], ['Cheque', 'CHQ 000123', '2025-04-02']);
  assert.equal((await post(`/api/payroll/${run.id}/items/${it.id}/unmark-paid`)).json.paid_at, null);
  const cols = db.prepare('PRAGMA table_info(payroll_items)').all().map(c => c.name);
  for (const c of ['paid_at', 'payment_mode', 'payment_note']) assert.ok(cols.includes(c), c);
  const { buildXlsx, sheetTable } = await import('../features/payroll/frontend/xlsx.js');
  const { body, foot } = sheetTable([{ empName: 'A & B', empCode: 'E1', hasItem: true, salaryPaise: 100, grossPaise: 100, leaveDedPaise: 0, loanDedPaise: 0, netPaise: 100, state: 'Paid' }]);
  const bytes = buildXlsx('Mar', [['x'], ...body, foot]);
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), 'PK');
});
