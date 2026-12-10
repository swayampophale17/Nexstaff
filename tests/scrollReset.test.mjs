import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberScroll, recallScroll, clearScrollMemory } from '../src/hooks/useScrollReset.js';

test('remembers list views only', () => {
  clearScrollMemory();
  rememberScroll('employees', 840.4);
  rememberScroll('employee-profile:5', 300);
  assert.equal(recallScroll('employees'), 840);
  assert.equal(recallScroll('employee-profile:5'), 0);
  assert.equal(recallScroll('attendance'), 0);
});
test('ignores invalid values', () => {
  clearScrollMemory();
  rememberScroll('payroll:list', NaN);
  rememberScroll('payroll:list', -5);
  assert.equal(recallScroll('payroll:list'), 0);
});

import { saveListState, loadListState, clearListState } from '../src/hooks/useScrollReset.js';
test('list state (page/search/filters) round-trips and copies', () => {
  clearListState();
  const s = { page: 2, query: 'ab' };
  saveListState('employees:table', s);
  s.page = 9;
  assert.deepEqual(loadListState('employees:table'), { page: 2, query: 'ab' });
  assert.equal(loadListState('nope'), null);
  assert.equal(loadListState(undefined), null);
});
