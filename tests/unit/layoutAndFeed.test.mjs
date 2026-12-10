import assert from 'node:assert/strict';
import { decideLayout } from '../../src/hooks/useLayoutMode.js';
import { prevDay, nextDay, isToday, toDateStr, formatFeedDate } from '../../src/utils/feedDate.js';

assert.equal(decideLayout({ isElectron: true, width: 400, coarsePointer: true }), 'desktop');
assert.equal(decideLayout({ isElectron: false, width: 767, coarsePointer: false }), 'mobile');
assert.equal(decideLayout({ isElectron: false, width: 768, coarsePointer: false }), 'desktop');
assert.equal(decideLayout({ isElectron: false, width: 1000, coarsePointer: true }), 'mobile');
assert.equal(decideLayout({ isElectron: false, width: 1024, coarsePointer: true }), 'desktop');
assert.equal(decideLayout({ isElectron: false, width: 1024, coarsePointer: false }), 'desktop');

assert.equal(prevDay('2026-03-01'), '2026-02-28');
assert.equal(nextDay('2026-12-31'), '2027-01-01');
assert.equal(nextDay('2028-02-28'), '2028-02-29');
assert.equal(prevDay('2026-01-01'), '2025-12-31');
const n = new Date(2026, 10, 10, 23, 59);
assert.equal(isToday('2026-11-10', n), true);
assert.equal(isToday('2026-11-09', n), false);
assert.equal(toDateStr(n), '2026-11-10');
assert.equal(formatFeedDate('2026-11-09'), 'Mon, 09 Nov');
console.log('ok');

import { selectDay, isSameDay } from '../../src/utils/feedDate.js';
assert.equal(selectDay('2026-11-10', '2026-11-06', '2026-11-10'), '2026-11-06');
assert.equal(selectDay('2026-11-06', '2026-12-01', '2026-11-10'), '2026-11-10');
assert.equal(selectDay('2026-11-06', '', '2026-11-10'), '2026-11-06');
assert.equal(isSameDay('2026-11-06', '2026-11-06'), true);
assert.equal(isSameDay('2026-11-06', '2026-11-07'), false);

import { feedSummary } from '../../src/utils/feedDate.js';
assert.equal(feedSummary([]), '0 people · 0 punches');
assert.equal(feedSummary([{ who: 1 }]), '1 person · 1 punch');
assert.equal(feedSummary([{ who: 1 }, { who: 1 }, { who: 2 }]), '2 people · 3 punches');
