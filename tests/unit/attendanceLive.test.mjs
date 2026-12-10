import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchAttendanceRecords, patchTodaySummary, patchDayCell, mergeFreshDay, eventMatches } from '../../src/utils/attendanceLive.js';

const evt = { employee_id: 2, date: '2026-11-08', status: 'Present', check_in: '09:05', check_out: null, worked_hours: 0, late_minutes: 5, missing_punch: 1, verify_method: 'face', bucket: 'present', punches: [{ time: '09:05:00', label: 'IN' }] };

test('records: only the matching row is replaced, others keep identity; unknown row is added', () => {
  const a = { employee_id: 1, date: '2026-11-08', status: 'Absent' };
  const b = { employee_id: 2, date: '2026-11-08', status: 'Absent', id: 7 };
  const out = patchAttendanceRecords([a, b], evt);
  assert.equal(out[0], a);
  assert.equal(out[1].status, 'Present');
  assert.equal(out[1].id, 7);
  assert.equal(out[1].check_in, '09:05');
  const added = patchAttendanceRecords([a], evt);
  assert.equal(added.length, 2);
  assert.equal(added[1], a);
});

test('today summary: moves the employee between lists and recounts, other entries untouched', () => {
  const x = { id: 1, code: 'E1', name: 'Asha' };
  const y = { id: 2, code: 'E2', name: 'Bala' };
  const s = { date: '2026-11-08', working: true, counts: { present: 0, half: 0, absent: 2, leave: 0, total: 2 }, people: { present: [], half: [], absent: [x, y], leave: [] } };
  const out = patchTodaySummary(s, evt, { id: 2, name: 'Bala', employee_code: 'E2' });
  assert.deepEqual(out.counts, { present: 1, half: 0, absent: 1, leave: 0, total: 2 });
  assert.equal(out.people.absent[0], x);
  assert.deepEqual(out.people.present.map((p) => p.id), [2]);
  assert.equal(patchTodaySummary(out, evt, null), out); // already there
  assert.equal(patchTodaySummary(s, { ...evt, date: '2026-11-07' }, null), s); // not today
});

test('day cell: one day patched, adjustment status kept, others identical', () => {
  const days = [{ date: '2026-11-07', effective_status: 'Absent' }, { date: '2026-11-08', effective_status: 'Absent', check_in: null }];
  const out = patchDayCell(days, evt);
  assert.equal(out[0], days[0]);
  assert.equal(out[1].effective_status, 'Present');
  assert.equal(out[1].check_in, '09:05');
  assert.equal(out[1].missing_punch, true);
  const adj = [{ date: '2026-11-08', effective_status: 'Leave', adjustment: { approval_status: 'Approved' } }];
  assert.equal(patchDayCell(adj, evt)[0].effective_status, 'Leave');
});

test('mergeFreshDay replaces only a differing day; eventMatches filters month and employee', () => {
  const days = [{ date: '2026-11-07', v: 1 }, { date: '2026-11-08', v: 1 }];
  assert.equal(mergeFreshDay(days, [{ date: '2026-11-08', v: 1 }], '2026-11-08'), days);
  const out = mergeFreshDay(days, [{ date: '2026-11-08', v: 2 }], '2026-11-08');
  assert.equal(out[0], days[0]);
  assert.equal(out[1].v, 2);
  assert.equal(eventMatches(evt, '2026-11', 2), true);
  assert.equal(eventMatches(evt, '2026-10', 2), false);
  assert.equal(eventMatches(evt, '2026-11', 3), false);
});
