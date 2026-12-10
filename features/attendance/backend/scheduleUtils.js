/**
 * Working-schedule time helpers (no database access).
 *
 * Each weekday entry of configurations.working_schedule may carry (all optional, backward compatible):
 *   start, end            'HH:MM' (24h)  - scheduled shift start / end
 *   lunch_start, lunch_end 'HH:MM'       - unpaid lunch break inside the shift
 * When absent they are derived from the legacy `time` string, e.g.
 *   '09:00 AM -> 01:30 PM | 03:00 PM -> 07:00 PM'  => start 09:00, end 19:00, lunch 13:30-15:00 (gap between segments).
 */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayKey(k) {
  const t = String(k ?? '').trim().toLowerCase();
  if (t.length < 3) return null;
  return DAY_NAMES.find(n => n.toLowerCase() === t || n.toLowerCase().slice(0, 3) === t) || null;
}

/** 'HH:MM', 'HH:MM:SS' or 'hh:mm AM' -> minutes since midnight, or null. */
export function toMinutes(t) {
  if (t === null || t === undefined) return null;
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?\s*$/.exec(String(t));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59) return null;
  if (m[3]) {
    const pm = m[3].toLowerCase() === 'pm';
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (pm ? 12 : 0);
  } else if (h > 23) return null;
  return h * 60 + min;
}

export function minutesToHHMM(mins) {
  if (mins === null || mins === undefined) return null;
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

function timesFromString(str) {
  if (typeof str !== 'string') return null;
  const segs = str.split('|').map(s => [...s.matchAll(/\d{1,2}:\d{2}\s*(?:[AaPp][Mm])?/g)].map(x => toMinutes(x[0])).filter(x => x !== null))
    .filter(a => a.length >= 2);
  if (!segs.length) return null;
  const out = { start: segs[0][0], end: segs[segs.length - 1][1], lunchStart: null, lunchEnd: null };
  if (segs.length >= 2 && segs[1][0] > segs[0][1]) { out.lunchStart = segs[0][1]; out.lunchEnd = segs[1][0]; }
  return out;
}

function pick(v, ...keys) {
  for (const k of keys) if (v[k] !== undefined && v[k] !== null) return v[k];
  return undefined;
}

function entryTimes(v) {
  if (typeof v === 'string') return finish(timesFromString(v));
  if (!v || typeof v !== 'object') return null;
  const fromStr = timesFromString(v.time) || { start: null, end: null, lunchStart: null, lunchEnd: null };
  const out = { ...fromStr };
  const s = toMinutes(pick(v, 'start', 'start_time'));
  const e = toMinutes(pick(v, 'end', 'end_time'));
  if (s !== null) out.start = s;
  if (e !== null) out.end = e;
  const rawLs = pick(v, 'lunch_start', 'lunchStart');
  const rawLe = pick(v, 'lunch_end', 'lunchEnd');
  if (rawLs !== undefined || rawLe !== undefined) {
    const ls = toMinutes(rawLs);
    const le = toMinutes(rawLe);
    out.lunchStart = ls !== null && le !== null ? ls : null; // explicit blank/invalid = no lunch
    out.lunchEnd = ls !== null && le !== null ? le : null;
  }
  const done = finish(out);
  if (done && typeof v.type === 'string') done.dayType = v.type.trim();
  return done;
}

function finish(t) {
  if (!t || t.start === null || t.end === null || t.end <= t.start) return null;
  let { lunchStart, lunchEnd } = t;
  if (lunchStart === null || lunchEnd === null || lunchEnd <= lunchStart || lunchStart < t.start || lunchEnd > t.end) {
    lunchStart = null; lunchEnd = null;
  }
  const lunchMin = lunchStart === null ? 0 : lunchEnd - lunchStart;
  return {
    start: t.start, end: t.end, lunchStart, lunchEnd,
    scheduledHours: Math.round(((t.end - t.start - lunchMin) / 60) * 100) / 100
  };
}

/** { Monday: {start,end,lunchStart,lunchEnd (minutes), scheduledHours}|null, ... } or null when no schedule. */
export function parseScheduleTimes(config) {
  try {
    let raw = config?.working_schedule;
    if (typeof raw === 'string') raw = JSON.parse(raw);
    if (typeof raw === 'string') raw = JSON.parse(raw);
    if (!raw || typeof raw !== 'object') return null;
    const entries = Array.isArray(raw) ? raw.map(e => [e?.day ?? e?.name ?? e?.weekday, e]) : Object.entries(raw);
    const out = {};
    for (const [k, v] of entries) {
      const d = dayKey(k);
      if (d) out[d] = entryTimes(v);
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

export function weekdayOf(dateStr) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  return DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function dayTimesFor(times, dateStr) {
  if (!times) return null;
  return times[weekdayOf(dateStr)] || null;
}

/**
 * Worked hours (lunch overlap excluded, 2 decimals) and late minutes versus the scheduled start.
 * `dayTimes` may be null (no schedule): then no lunch is excluded and late is 0.
 */
export function computeDayMetrics(dayTimes, checkIn, checkOut) {
  const inM = toMinutes(checkIn);
  const outM = toMinutes(checkOut);
  let workedHours = 0;
  if (inM !== null && outM !== null) {
    let end = outM;
    if (end < inM) end += 1440; // overnight
    let mins = end - inM;
    if (dayTimes && dayTimes.lunchStart !== null) {
      const overlap = Math.min(end, dayTimes.lunchEnd) - Math.max(inM, dayTimes.lunchStart);
      if (overlap > 0) mins -= overlap;
    }
    workedHours = Math.max(0, Math.round((mins / 60) * 100) / 100);
  }
  const lateMinutes = inM !== null && dayTimes ? Math.max(0, inM - dayTimes.start) : 0;
  return { workedHours, lateMinutes };
}

/**
 * Worked hours below which a complete day is a Half Day. Relative to the scheduled hours of that day: half of them,
 * never more than 4h. A Half Day schedule (e.g. Tuesday 09:00-13:30 = 4.5h, paid as a full day) therefore counts as
 * Present for a normal attendance; no schedule keeps the flat 4h.
 */
export function halfDayThresholdHours(dayTimes) {
  const sched = dayTimes && Number(dayTimes.scheduledHours) > 0 ? Number(dayTimes.scheduledHours) : null;
  return sched === null ? 4 : Math.min(4, Math.round((sched / 2) * 100) / 100);
}

/** Scheduled hours of a normal full day: the longest day of the schedule that is not a Half Day (null without a schedule). */
export function fullDayHoursOf(times) {
  if (!times) return null;
  const all = Object.values(times).filter((t) => t && Number(t.scheduledHours) > 0);
  const full = all.filter((t) => t.dayType !== 'Half Day');
  const pool = full.length ? full : all;
  return pool.length ? Math.max(...pool.map((t) => Number(t.scheduledHours))) : null;
}

/**
 * Status of a COMPLETE day from its worked hours, using the configured thresholds (blank/null = that rule is off).
 *  - A day whose schedule type is Half Day (e.g. Tuesday) is Present for any attendance, whatever the thresholds.
 *  - Otherwise both thresholds are scaled by (that day's scheduled hours / full-day hours), never above 1, so a shorter
 *    Custom Working Hours day needs proportionally fewer hours. With no schedule the thresholds apply as entered.
 * Returns 'Present' | 'Half Day' | 'Absent'. Zero worked hours is not judged here (stays Present).
 */
export function statusForWorkedHours(workedHours, dayTimes, { halfDayMinHours = null, absentBelowHours = null, fullDayHours = null } = {}) {
  const worked = Number(workedHours);
  if (!(worked > 0)) return 'Present';
  if (dayTimes && dayTimes.dayType === 'Half Day') return 'Present';
  const sched = dayTimes && Number(dayTimes.scheduledHours) > 0 ? Number(dayTimes.scheduledHours) : null;
  const ratio = sched && Number(fullDayHours) > 0 ? Math.min(1, sched / Number(fullDayHours)) : 1;
  const scaled = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * ratio * 100) / 100);
  const absentTh = scaled(absentBelowHours);
  const halfTh = scaled(halfDayMinHours);
  if (absentTh !== null && worked < absentTh) return 'Absent';
  if (halfTh !== null && worked < halfTh) return 'Half Day';
  return 'Present';
}

/** Threshold settings from a configurations row. half_day_min_hours defaults to 4 when the column was never set. */
export function hourRulesFrom(cfg) {
  if (!cfg) return { halfDayMinHours: 4, absentBelowHours: null }; // no configuration row yet: the defaults
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return { halfDayMinHours: num(cfg?.half_day_min_hours), absentBelowHours: num(cfg?.absent_below_hours) };
}

export const DEFAULT_PUNCH_DEBOUNCE_MINUTES = 2;

/** Configured debounce (minutes) from a configurations row; falls back to the default for blank/invalid values. */
export function debounceMinutesFrom(config) {
  const n = Number(config?.punch_debounce_minutes);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PUNCH_DEBOUNCE_MINUTES;
}

/** 'YYYY-MM-DD HH:MM[:SS]' (or with 'T') or bare 'HH:MM[:SS]' -> seconds since midnight, or null. */
function toSeconds(ts) {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(ts ?? '').replace(/^\d{4}-\d{2}-\d{2}[ T]?/, ''));
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

/**
 * Pairs one employee-day's punches. The device's IN/OUT state is ignored: punches are sorted by time, punches within
 * `debounceMinutes` of the previous KEPT punch are ignored (double taps), then the kept punches alternate IN, OUT, IN, OUT...
 *
 * Worked time is the sum of the complete IN->OUT pairs. With exactly 2 kept punches the scheduled lunch overlap is still
 * subtracted; with 3 or more the real break is measured, so no lunch is subtracted. An odd number of kept punches marks
 * the day as `missingPunch` (only complete pairs count). check_in = first kept punch, check_out = last complete pair's OUT.
 *
 * Returns { punches: [{ time:'HH:MM:SS', label:'IN'|'OUT'|null, ignored }], keptCount, missingPunch, checkIn, checkOut,
 *           workedHours, lateMinutes }.
 */
/**
 * Adds `verify_method` to analyzed punches ({ time: 'HH:MM:SS' }) from stored rows ({ timestamp, verify_method }).
 * Matches by time of day; punches without a stored method get null.
 */
export function attachVerifyMethods(punches, rows) {
  const byTime = new Map();
  for (const r of rows || []) {
    const [h = '0', m = '0', s = '0'] = (String(r.timestamp).split(/[ T]/)[1] || '').split(':');
    const t = `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${s.slice(0, 2).padStart(2, '0')}`;
    if (!byTime.has(t)) byTime.set(t, []);
    byTime.get(t).push(r.verify_method || null);
  }
  return punches.map((p) => {
    const q = byTime.get(p.time);
    return { ...p, verify_method: q && q.length ? q.shift() : null };
  });
}

export function analyzePunches(dayTimes, timestamps, debounceMinutes = DEFAULT_PUNCH_DEBOUNCE_MINUTES) {
  const sorted = (timestamps || [])
    .map((ts) => ({ ts: String(ts), sec: toSeconds(ts) }))
    .filter((p) => p.sec !== null)
    .sort((a, b) => a.sec - b.sec || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const window = Math.max(0, Number(debounceMinutes) || 0) * 60;
  const hms = (s) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  const punches = [];
  const kept = [];
  for (const p of sorted) {
    const prev = kept.length ? kept[kept.length - 1] : null;
    if (prev && p.sec - prev.sec <= window) {
      punches.push({ time: hms(p.sec), label: null, ignored: true });
      continue;
    }
    kept.push(p);
    punches.push({ time: hms(p.sec), label: kept.length % 2 === 1 ? 'IN' : 'OUT', ignored: false });
  }

  const pairs = Math.floor(kept.length / 2);
  let mins = 0;
  for (let i = 0; i < pairs; i++) mins += (kept[2 * i + 1].sec - kept[2 * i].sec) / 60;
  if (kept.length === 2 && dayTimes && dayTimes.lunchStart !== null) {
    const inM = kept[0].sec / 60;
    const outM = kept[1].sec / 60;
    const overlap = Math.min(outM, dayTimes.lunchEnd) - Math.max(inM, dayTimes.lunchStart);
    if (overlap > 0) mins -= overlap;
  }
  const workedHours = Math.max(0, Math.round((mins / 60) * 100) / 100);
  const firstM = kept.length ? Math.floor(kept[0].sec / 60) : null;
  return {
    punches,
    keptCount: kept.length,
    missingPunch: kept.length % 2 === 1,
    checkIn: kept.length ? minutesToHHMM(firstM) : null,
    checkOut: pairs > 0 ? minutesToHHMM(Math.floor(kept[2 * pairs - 1].sec / 60)) : null,
    workedHours,
    lateMinutes: firstM !== null && dayTimes ? Math.max(0, firstM - dayTimes.start) : 0
  };
}
