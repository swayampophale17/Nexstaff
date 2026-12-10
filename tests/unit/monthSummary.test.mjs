import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeMonth, employeesInMonth, monthBounds } from '../../src/utils/monthSummary.js';

const emps = [
  { id: 1, status: 'Active', joining_date: '2026-01-01' },
  { id: 2, status: 'Active', joining_date: '2026-01-01' },
  { id: 3, status: 'Active', employee_type: 'Owner', joining_date: '2026-01-01' },
  { id: 4, status: 'Inactive', joining_date: '2026-01-01', relieving_date: '2026-02-10' },
  { id: 5, status: 'Active', joining_date: '2026-09-01' },
];

test('monthBounds', () => assert.deepEqual(monthBounds('2026-02'), { start: '2026-02-01', end: '2026-02-28' }));

test('employeesInMonth: includes owner, future joiners and those relieved before the month', () => {
  assert.deepEqual(employeesInMonth(emps, '2026-03').map(e => e.id), [1, 2, 3]);
  assert.deepEqual(employeesInMonth(emps, '2026-02').map(e => e.id), [1, 2, 3, 4]);
  assert.deepEqual(employeesInMonth(emps, '2026-09').map(e => e.id), [1, 2, 3, 5]);
});

test('summarizeMonth aggregates present/half/absent/late/pct/avg for active employees incl. owner', () => {
  const records = [
    { employee_id: 1, date: '2026-03-02', status: 'Present', late_minutes: 10 },
    { employee_id: 2, date: '2026-03-02', status: 'Half Day', late_minutes: 0 },
    { employee_id: 1, date: '2026-03-03', status: 'Present', late_minutes: 0 },
    { employee_id: 2, date: '2026-03-03', status: 'Absent' },
    { employee_id: 3, date: '2026-03-03', status: 'Present' },      // owner counts
    { employee_id: 1, date: '2026-04-01', status: 'Present' },      // other month: ignored
  ];
  const s = summarizeMonth({ records, employees: emps, month: '2026-03' });
  assert.deepEqual(s, { headcount: 3, present: 3, half: 1, absent: 1, leave: 0, lateMarks: 1, attendancePct: 70, avgPresentPerDay: 2 });
});

test('summarizeMonth with no records is all zero', () => {
  const s = summarizeMonth({ records: [], employees: emps, month: '2026-03' });
  assert.equal(s.attendancePct, 0); assert.equal(s.avgPresentPerDay, 0);
});
