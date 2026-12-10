import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roundNetPaise } from '../features/payroll/backend/payrollLogic.js';
import { daysSummary, daysBoxRows, salaryBoxRows, rupees2 } from '../features/payroll/frontend/daysSummaryCore.js';

const pair = (rows) => rows.map((r) => [r.label, r.value, r.sub].filter((x) => x !== undefined));

test('days / salary boxes: values from the payroll item; optional rows only when non-zero', () => {
  const d = { totalDaysInMonth: 31, presentCount: 20, halfDays: 2, absentDays: 4, paidLeaveAllowance: 4, paidLeaveOpening: 2, paidLeaveUsed: 3, paidLeaveUsedForHalfDays: 1, dayBasisDenominator: 31, dailyRatePaise: 100000, deductedDays: 2 };
  const item = { salary_snapshot: 3100000, attendance_deduction: 150000, half_day_deduction: 50000, loan_deduction: 10000, total_deduction: 210000, netPaise: 2890000 };
  const s = daysSummary(d, 200000);
  assert.deepEqual(pair(daysBoxRows(s)), [
    ['Month days', '31'], ['Present', '20'], ['Half days', '2 (= 1)'], ['Absent', '4'],
    ['Paid leave', '\u22123', 'of 2 allowed'], ['Used for half days', '\u22121'], ['Carried forward', '2'], ['Paid days', '29'],
  ]);
  assert.deepEqual(pair(salaryBoxRows(item, s)), [
    ['Monthly', '\u20b931,000.00'], ['Daily rate', '\u20b91,000.00'], ['Absent deduction', '\u2212\u20b91,500.00'],
    ['Half-day deduction', '\u2212\u20b9500.00'], ['Loan', '\u2212\u20b9100.00'], ['Total deductions', '\u2212\u20b92,100.00'], ['Net pay', '\u20b928,900'],
  ]);
  // no half-day deduction / carry / half-day use: rows omitted; old payslips (no new fields) derive paid days from amounts
  const o = daysSummary({ totalDaysInMonth: 30, presentCount: 25, dayBasisDenominator: 30, dailyRatePaise: 100000, quotaDaysUsed: 1, paidLeaveAllowance: 2 }, 50000);
  const labels = daysBoxRows(o).map((r) => r.label);
  assert.ok(!labels.includes('Carried forward') && !labels.includes('Used for half days') && !labels.includes('Weekly off'));
  assert.equal(daysBoxRows(o).at(-1).value, '29.5');
  assert.ok(!salaryBoxRows({ salary_snapshot: 3000000, attendance_deduction: 0, half_day_deduction: 0, loan_deduction: 0, netPaise: 3000000 }, o).some((r) => /Half-day|Other/.test(r.label)));
  assert.equal(rupees2(250000), '\u20b92,500.00');
});

test('net pay rounds to the nearest rupee, .50 up; round-off row only when non-zero', () => {
  assert.deepEqual(roundNetPaise(903226), { net: 903200, roundOff: -26 });
  assert.deepEqual(roundNetPaise(903250), { net: 903300, roundOff: 50 });
  assert.deepEqual(roundNetPaise(903240), { net: 903200, roundOff: -40 });
  assert.deepEqual(roundNetPaise(903200), { net: 903200, roundOff: 0 });
  const s = daysSummary({ dailyRatePaise: 100000, roundOffPaise: -26 }, 0);
  const it = { salary_snapshot: 903226, total_deduction: 0, netPaise: 903200 };
  const rows = salaryBoxRows(it, s);
  assert.deepEqual(rows.slice(-2).map((r) => [r.label, r.value]), [['Round off', '−₹0.26'], ['Net pay', '₹9,032']]);
  assert.ok(!salaryBoxRows({ salary_snapshot: 903200, total_deduction: 0, netPaise: 903200 }, daysSummary({}, 0)).some((r) => r.label === 'Round off'));
  // an old slip with an unrounded net still shows the round-off and a whole-rupee net
  assert.deepEqual(salaryBoxRows({ salary_snapshot: 903226, total_deduction: 0, netPaise: 903226 }, daysSummary({}, 0)).slice(-2).map((r) => r.value), ['−₹0.26', '₹9,032']);
});
