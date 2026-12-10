import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftMonth, stepMonth, isCurrentRequest } from '../../features/attendance/frontend/monthNavCore.js';

const NOW = new Date(2026, 10, 8); // 8 Nov 2026

test('shiftMonth crosses year boundaries', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
});

test('stepMonth moves one month and stops after next month', () => {
  assert.equal(stepMonth('2026-11', -1, NOW), '2026-10');
  assert.equal(stepMonth('2026-11', 1, NOW), '2026-12');
  assert.equal(stepMonth('2026-12', 1, NOW), null);
});

test('isCurrentRequest drops a stale month response', () => {
  assert.equal(isCurrentRequest('2026-09', '2026-09'), true);
  assert.equal(isCurrentRequest('2026-09', '2026-10'), false);
});
