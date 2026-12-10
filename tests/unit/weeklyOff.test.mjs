import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weeklyOffDays, isWeeklyOff, makeWeeklyOffChecker, weekdayOf } from '../../src/utils/weeklyOff.js';
import { kindOfStatus, rupeesToPaise, paiseToRupeeText, summarizeDays } from '../../features/payroll/frontend/reviewCore.js';

// The shop works every day; Tuesday is a Half Day -> no weekly offs at all (Sat/Sun are NOT weekends)
const EVERY_DAY = {
  Monday: { type: 'Full Day' }, Tuesday: { type: 'Half Day' }, Wednesday: { type: 'Full Day' }, Thursday: { type: 'Full Day' },
  Friday: { type: 'Full Day' }, Saturday: { type: 'Full Day' }, Sunday: { type: 'Custom Working Hours' }
};

test('weeklyOffDays: follows the configured schedule, not Sat/Sun', () => {
  assert.deepEqual([...weeklyOffDays(EVERY_DAY)], []);
  assert.equal(isWeeklyOff('2026-10-03', EVERY_DAY), false, 'Saturday works');
  assert.equal(isWeeklyOff('2026-10-04', EVERY_DAY), false, 'Sunday works');
  assert.equal(isWeeklyOff('2026-10-06', EVERY_DAY), false, 'half-day Tuesday is a working day');

  const sunFri = { ...EVERY_DAY, Friday: { type: 'Weekly Off' }, Sunday: { type: 'Weekly Off' } };
  assert.deepEqual([...weeklyOffDays(sunFri)].sort(), [0, 5]);
  assert.equal(isWeeklyOff('2026-10-02', sunFri), true); // Friday
  assert.equal(isWeeklyOff('2026-10-03', sunFri), false); // Saturday
});

test('weeklyOffDays: accepts JSON strings, UI shapes and falls back to Sunday off', () => {
  assert.deepEqual([...weeklyOffDays(JSON.stringify(EVERY_DAY))], []);
  assert.deepEqual([...weeklyOffDays({ Monday: { enabled: true, mode: 'Full Day' }, Sunday: { enabled: false, mode: 'Off' } })], [0]);
  assert.deepEqual([...weeklyOffDays({ Sat: 'Weekly Off', Mon: 'Full Day' })].sort(), [0, 6], 'short names; missing Sunday defaults to off');
  assert.deepEqual([...weeklyOffDays(null)], [0]);
  assert.deepEqual([...weeklyOffDays('not json')], [0]);
  assert.deepEqual([...weeklyOffDays({})], [0]);
  const check = makeWeeklyOffChecker(EVERY_DAY);
  assert.equal(check('2026-10-04'), false);
  assert.equal(weekdayOf('2026-10-04'), 0);
});

test('reviewCore: status kinds, rupee parsing and month totals', () => {
  assert.equal(kindOfStatus('Present'), 'present');
  assert.equal(kindOfStatus('Half Day'), 'half');
  assert.equal(kindOfStatus('Outstation'), 'duty');
  assert.equal(kindOfStatus('On Duty'), 'duty');
  assert.equal(kindOfStatus('Weekly Off'), 'off');
  assert.equal(kindOfStatus('Upcoming'), 'future');
  assert.equal(kindOfStatus('Casual Leave'), 'leave');
  assert.equal(kindOfStatus('Unpaid Leave'), 'leave');
  assert.equal(kindOfStatus('Foo (ignored)'), 'na');

  assert.equal(rupeesToPaise('1,500.5'), 150050);
  assert.equal(rupeesToPaise('0'), 0);
  assert.equal(rupeesToPaise('12.345'), null);
  assert.equal(rupeesToPaise('-1'), null);
  assert.equal(rupeesToPaise(''), null);
  assert.equal(paiseToRupeeText(150050), '1500.5');
  assert.equal(paiseToRupeeText(200000), '2000');
  assert.equal(paiseToRupeeText(1005), '10.05');

  const t = summarizeDays([
    { effective_status: 'Present', worked_hours: 8, late_minutes: 5 },
    { effective_status: 'Absent', deduction_paise: 100000, missing_punch: true, adjustment: { approval_status: 'Approved' } },
    { effective_status: 'Weekly Off' },
  ]);
  assert.deepEqual([t.present, t.absent, t.off, t.missingPunch, t.edited, t.lateMinutes, t.workedHours, t.deductionPaise], [1, 1, 1, 1, 1, 5, 8, 100000]);
});
