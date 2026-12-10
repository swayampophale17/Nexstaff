const pad2 = (n) => String(n).padStart(2, '0');

export function toDateStr(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Shift a YYYY-MM-DD string by n days (local calendar, DST-safe). */
export function shiftDate(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return toDateStr(new Date(y, m - 1, d + n));
}

export const prevDay = (s) => shiftDate(s, -1);
export const nextDay = (s) => shiftDate(s, 1);
export const isToday = (s, now = new Date()) => s === toDateStr(now);

/** "Mon, 09 Nov" */
export function formatFeedDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${dt.toLocaleString('en-GB', { weekday: 'short' })}, ${pad2(d)} ${dt.toLocaleString('en-GB', { month: 'short' })}`;
}

export const isSameDay = (a, b) => a === b;

/** Pure selection: never beyond today; ignores empty/invalid input. */
export function selectDay(current, date, today) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return current;
  return date > today ? today : date;
}

/** "<N> people \u00b7 <M> punches" for a list of feed events ({who} = employee key). */
export function feedSummary(events) {
  const list = Array.isArray(events) ? events : [];
  const people = new Set(list.map((e) => e.who ?? e.name)).size;
  return `${people} ${people === 1 ? 'person' : 'people'} \u00b7 ${list.length} ${list.length === 1 ? 'punch' : 'punches'}`;
}
