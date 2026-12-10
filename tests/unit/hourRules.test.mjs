import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusForWorkedHours, fullDayHoursOf, parseScheduleTimes, dayTimesFor, hourRulesFrom } from '../../features/attendance/backend/scheduleUtils.js';

const SCHEDULE = JSON.stringify({
  Monday: { type: 'Full Day', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' }, // 8.5h
  Tuesday: { type: 'Half Day', start: '09:00', end: '13:30', lunch_start: '', lunch_end: '' }, // 4.5h
  Sunday: { type: 'Custom Working Hours', start: '09:00', end: '15:00', lunch_start: '', lunch_end: '' } // 6h
});
const times = parseScheduleTimes({ working_schedule: SCHEDULE });
const fullDayHours = fullDayHoursOf(times);
const mon = dayTimesFor(times, '2026-11-02');
const tue = dayTimesFor(times, '2026-11-03');
const sun = dayTimesFor(times, '2026-11-08');
const st = (w, d, r) => statusForWorkedHours(w, d, { ...r, fullDayHours });

test('full day hours ignore Half Day schedule days', () => assert.equal(fullDayHours, 8.5));

test('default 4h behaviour is unchanged on a full day', () => {
  const r = { halfDayMinHours: 4, absentBelowHours: null };
  assert.equal(st(3.9, mon, r), 'Half Day');
  assert.equal(st(4, mon, r), 'Present');
  assert.equal(st(8, mon, r), 'Present');
  assert.equal(st(3, null, r), 'Half Day'); // no schedule: flat 4h
});

test('threshold off (blank) -> Present however short', () => {
  assert.equal(st(1, mon, { halfDayMinHours: null, absentBelowHours: null }), 'Present');
  assert.deepEqual(hourRulesFrom({ half_day_min_hours: null, absent_below_hours: '' }), { halfDayMinHours: null, absentBelowHours: null });
});

test('Half Day schedule day (Tuesday) is Present regardless of thresholds', () => {
  assert.equal(st(1, tue, { halfDayMinHours: 4, absentBelowHours: 2 }), 'Present');
  assert.equal(st(4.5, tue, { halfDayMinHours: 4 }), 'Present');
});

test('absent threshold, and thresholds scale with the day\'s scheduled hours', () => {
  assert.equal(st(1.5, mon, { halfDayMinHours: 4, absentBelowHours: 2 }), 'Absent');
  // Sunday is 6h of 8.5h: 4h scales to 2.82h
  assert.equal(st(3, sun, { halfDayMinHours: 4 }), 'Present');
  assert.equal(st(2.5, sun, { halfDayMinHours: 4 }), 'Half Day');
});
