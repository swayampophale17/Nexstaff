import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { db } = await import('../server/db.js');
const { getEmployeeDayBreakdown } = await import('../features/payroll/backend/payrollLogic.js');
const { previewBalances, leaveChangeWarning } = await import('../features/payroll/frontend/reviewCore.js');

test('leave balance panel: quota, carried forward, used (incl. changed days), remaining; live preview + unpaid warning', () => {
  db.prepare('DELETE FROM configurations').run();
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule) VALUES (2, 'Calendar Days', ?)`)
    .run(JSON.stringify(Object.fromEntries(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      .map(d => [d, { type: d === 'Sunday' ? 'Weekly Off' : 'Full Day' }]))));
  db.prepare(`DELETE FROM leave_types`).run();
  const casual = Number(db.prepare(`INSERT INTO leave_types (name, monthly_quota, carry_forward, paid) VALUES ('Casual', 2, 1, 1)`).run().lastInsertRowid);
  db.prepare(`INSERT INTO leave_types (name, monthly_quota, carry_forward, paid) VALUES ('Sick', 1, 0, 0)`).run();
  const id = Number(db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary)
    VALUES ('LB1', 'Leave Bal', 'Ops', 'Staff', '2025-01-01', 3000000)`).run().lastInsertRowid);
  db.prepare(`INSERT INTO leave_balances (employee_id, leave_type_id, month, opening, used, closing) VALUES (?, ?, '2025-02', 0, 1, 1)`).run(id, casual);
  const adj = db.prepare(`INSERT INTO attendance_adjustments (employee_id, date, status, reason, approval_status) VALUES (?, ?, ?, 'x', ?)`);
  adj.run(id, '2025-03-03', 'Casual', 'Approved');
  adj.run(id, '2025-03-04', 'Casual', 'Approved');
  adj.run(id, '2025-03-05', 'Casual', 'Pending');

  const get = () => getEmployeeDayBreakdown('2025-03', id).leaveBalances;
  let b = get();
  const c = b.find(x => x.name === 'Casual');
  assert.deepEqual([c.quota, c.carriedForward, c.available, c.used, c.pending, c.remaining], [2, 1, 3, 2, 1, 1]);
  assert.equal(b.find(x => x.name === 'Sick').remaining, 1);

  // a change made on the page (approved adjustment) is reflected at once
  adj.run(id, '2025-03-06', 'Sick', 'Approved');
  b = get();
  assert.equal(b.find(x => x.name === 'Sick').used, 1);
  assert.equal(b.find(x => x.name === 'Sick').remaining, 0);
  db.prepare(`UPDATE attendance_adjustments SET status = 'Present' WHERE date = '2025-03-04'`).run(); // changed away from leave
  assert.equal(get().find(x => x.name === 'Casual').used, 1);

  // preview + warnings
  assert.equal(leaveChangeWarning(b, 'Casual', 'Present'), null); // 2 of 3 used after -> still within quota
  const full = previewBalances(b, 'Present', 'Casual');
  assert.equal(full.find(x => x.name === 'Casual').used, 3);
  assert.match(leaveChangeWarning(b, 'Sick', 'Present'), /unpaid/);
  const exhausted = [{ name: 'Casual', paid: true, quota: 2, carriedForward: 0, available: 2, used: 2, remaining: 0, overQuotaDays: 0 }];
  assert.match(leaveChangeWarning(exhausted, 'Casual', 'Present'), /exceeds the paid quota.*unpaid/);
  assert.equal(leaveChangeWarning(exhausted, 'Casual', 'Casual'), null);
  const moved = previewBalances(exhausted, 'Casual', 'Present');
  assert.equal(moved[0].used, 1);
  assert.equal(moved[0].remaining, 1);
});
