// Pure helper (no React / DB) shared by every calendar: which weekdays are weekly offs according to the
// configured working schedule. Replaces the old hard-coded "Sat/Sun are weekends" shading.
// Mirrors the backend parser (payrollLogic.parseWorkingSchedule): a day is a weekly off when its type is
// 'Weekly Off' (or off / closed / holiday, or enabled=false). Half Day / Custom Working Hours days are working days.

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayIndex(key) {
  const t = String(key ?? '').trim().toLowerCase();
  if (t.length < 3) return -1;
  return DAY_NAMES.findIndex((n) => n.toLowerCase() === t || n.toLowerCase().slice(0, 3) === t);
}

/** Normalizes one schedule entry to 'off' | 'work' | null (unusable). */
function entryKind(v) {
  if (typeof v === 'boolean') return v ? 'work' : 'off';
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return null;
    return /^(weekly\s*off|off|closed|holiday)$/i.test(t) ? 'off' : 'work';
  }
  if (!v || typeof v !== 'object') return null;
  if (v.enabled === false || v.enabled === 0 || v.enabled === '0' || v.enabled === 'false') return 'off';
  for (const k of ['type', 'mode', 'status']) {
    if (typeof v[k] === 'string' && v[k].trim()) return entryKind(v[k]);
  }
  return v.enabled === true || v.enabled === 1 ? 'work' : null;
}

/**
 * Returns the Set of weekday numbers (0 = Sunday ... 6 = Saturday) that are weekly offs.
 * Accepts the schedule as an object, a JSON string or an array of { day, ... }. Unusable / missing schedule
 * falls back to Sunday off (the payroll engine's Mon-Sat fallback); days missing from a partial schedule
 * are Sunday = off, otherwise working.
 */
export function weeklyOffDays(schedule) {
  try {
    let raw = schedule;
    if (typeof raw === 'string') raw = JSON.parse(raw);
    if (typeof raw === 'string') raw = JSON.parse(raw);
    if (!raw || typeof raw !== 'object') return new Set([0]);
    const entries = Array.isArray(raw) ? raw.map((e) => [e?.day ?? e?.name ?? e?.weekday, e]) : Object.entries(raw);
    const found = new Map();
    for (const [k, v] of entries) {
      const i = dayIndex(k);
      const kind = i >= 0 ? entryKind(v) : null;
      if (kind) found.set(i, kind);
    }
    if (!found.size) return new Set([0]);
    const off = new Set();
    for (let i = 0; i < 7; i++) {
      const kind = found.get(i) || (i === 0 ? 'off' : 'work');
      if (kind === 'off') off.add(i);
    }
    return off;
  } catch {
    return new Set([0]);
  }
}

/** Weekday number (0 = Sunday) of a 'YYYY-MM-DD' date, timezone independent. */
export function weekdayOf(dateStr) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** True when `dateStr` ('YYYY-MM-DD') falls on a weekly-off weekday of `schedule`. */
export function isWeeklyOff(dateStr, schedule) {
  return weeklyOffDays(schedule).has(weekdayOf(dateStr));
}

/** Builds a fast checker once per render: `const off = makeWeeklyOffChecker(config.workingSchedule); off('2026-10-04')`. */
export function makeWeeklyOffChecker(schedule) {
  const set = weeklyOffDays(schedule);
  return (dateStr) => set.has(weekdayOf(dateStr));
}
