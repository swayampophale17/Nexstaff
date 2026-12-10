import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDuration, formatMinutes, decimalHours, formatTime, formatDateTime, setTimeFormat, getTimeFormat
} from '../../src/utils/formatters.js';

test('formatDuration renders decimal hours as "5h 40m"', () => {
  assert.equal(formatDuration(0.5), '30m');
  assert.equal(formatDuration(8), '8h');
  assert.equal(formatDuration(142.25), '142h 15m');
  assert.equal(formatDuration(5 + 40 / 60), '5h 40m');
  assert.equal(formatDuration(0), '0m');
  assert.equal(formatDuration('2.5'), '2h 30m');
  assert.equal(formatDuration(-1.5), '-1h 30m');
  assert.equal(formatDuration(null), '—');
  assert.equal(formatDuration('abc', { fallback: '-' }), '-');
});

test('formatMinutes switches to hours at 60', () => {
  assert.equal(formatMinutes(45), '45m');
  assert.equal(formatMinutes(60), '1h');
  assert.equal(formatMinutes(65), '1h 5m');
  assert.equal(formatMinutes(0), '0m');
  assert.equal(formatMinutes(undefined), '—');
});

test('decimalHours keeps a spreadsheet-friendly number', () => {
  assert.equal(decimalHours(5.6666), 5.67);
  assert.equal(decimalHours(''), '');
});

test('formatTime defaults to 12-hour and honours the 24-hour setting', () => {
  setTimeFormat(undefined);
  assert.equal(getTimeFormat(), '12h');
  assert.equal(formatTime('09:46'), '9:46 AM');
  assert.equal(formatTime('09:46:05', { seconds: true }), '9:46:05 AM');
  assert.equal(formatTime('00:05'), '12:05 AM');
  assert.equal(formatTime('12:00'), '12:00 PM');
  assert.equal(formatTime('18:30:00'), '6:30 PM');
  assert.equal(formatTime('2026-11-08 18:30:10'), '2026-11-08 6:30 PM');
  assert.equal(formatTime(''), '—');
  assert.equal(formatTime('Weekly Off'), 'Weekly Off');
  setTimeFormat('24h');
  assert.equal(formatTime('09:46'), '09:46');
  assert.equal(formatTime('18:30:00'), '18:30');
  assert.equal(formatTime('18:30:07', { seconds: true }), '18:30:07');
  assert.equal(formatTime('2026-11-08 18:30:10'), '2026-11-08 18:30');
  setTimeFormat('bogus');
  assert.equal(getTimeFormat(), '12h');
});

test('formatDateTime follows the time format', () => {
  setTimeFormat('12h');
  assert.equal(formatDateTime('2026-11-08 04:16:00', { timeZone: 'Asia/Kolkata' }), '08 Nov 2026, 9:46 AM');
  setTimeFormat('24h');
  assert.equal(formatDateTime('2026-11-08 04:16:00', { timeZone: 'Asia/Kolkata' }), '08 Nov 2026, 09:46');
  setTimeFormat('12h');
});
