const pad2 = (n) => String(n).padStart(2, '0');
export const toMonthStr = (y, m) => `${y}-${pad2(m)}`;

/** Shift a 'YYYY-MM' string by n months. */
export function shiftMonth(month, n) {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return toMonthStr(d.getFullYear(), d.getMonth() + 1);
}

/** The month reached by stepping `dir` (-1 / +1) from `month`, or null when it would pass next month (the furthest allowed). */
export function stepMonth(month, dir, now = new Date()) {
  const current = toMonthStr(now.getFullYear(), now.getMonth() + 1);
  const target = shiftMonth(month, dir);
  return target > shiftMonth(current, 1) ? null : target;
}

/** Applies a fetched month only if it is still the month being viewed (a late response for an older click is dropped). */
export function isCurrentRequest(viewMonth, loadedMonth) {
  return viewMonth === loadedMonth;
}
