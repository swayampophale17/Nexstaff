import { all, get, run, transaction } from '../../../server/db.js';
import { startJob } from '../../../server/jobs.js';
import { parseWorkingSchedule, makeIsWorkingDay } from '../../payroll/backend/payrollLogic.js';
import { parseScheduleTimes, dayTimesFor, debounceMinutesFrom, statusForWorkedHours, fullDayHoursOf, hourRulesFrom } from './scheduleUtils.js';
import { recomputeAttendanceDay, setBucketResolver } from './attendanceLogic.js';
import { broadcastAttendanceUpdated } from './attendanceEventService.js';

/**
 * Daily attendance status.
 *  - getDaySummary(date): who is Present / Half Day / Absent / on Leave for one day (today: "Absent until the first punch").
 *  - materializeAbsentDays(): writes Absent attendance rows for past working days nobody punched / corrected / took leave on.
 *  - startDailyRollover(): runs the materialization at 00:05 local time and once on startup (missed days).
 * Inactive employees are never part of any of it.
 */

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

const STATE_KEY = 'absent_materialized_through';
const NON_LEAVE_STATUSES = new Set(['present', 'half day', 'absent', 'on duty', 'outstation', 'holiday']);
const isLeaveStatus = (s) => /leave/i.test(String(s || '')) || (s && !NON_LEAVE_STATUSES.has(String(s).trim().toLowerCase()));

const eligibleEmployees = () => all(
  `SELECT id, employee_code, name, joining_date, relieving_date FROM employees
    WHERE COALESCE(status, 'Active') != 'Inactive'
    ORDER BY name ASC, id ASC`
);

const inWindow = (e, date) => (!e.joining_date || String(e.joining_date).slice(0, 10) <= date)
  && (!e.relieving_date || String(e.relieving_date).slice(0, 10) >= date);

function dayContext() {
  const cfg = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`);
  return { cfg, isWorking: makeIsWorkingDay(parseWorkingSchedule(cfg)) };
}

const holidayOn = (date) => !!get(`SELECT 1 AS x FROM holidays WHERE date = ?`, [date]);

/** Summary of one day. `people.*` are [{ id, code, name }]. On a holiday / weekly off nobody is Absent. */
/** Which dashboard list a status belongs to: 'present' | 'half' | 'absent' | 'leave' | null (not counted). */
function classify(adj, att, onLeave, working) {
  const s = String(adj ?? att ?? '').trim().toLowerCase();
  if (adj !== undefined || att !== undefined) {
    if (s === 'present' || s === 'on duty' || s === 'outstation') return 'present';
    if (s === 'half day') return 'half';
    if (s === 'absent') return working ? 'absent' : null;
    if (s === 'holiday') return null;
    return isLeaveStatus(adj ?? att) ? 'leave' : null;
  }
  if (onLeave) return 'leave';
  return working ? 'absent' : null; // no punch (yet) on a working day = Absent
}

/** The list one employee is in on `date` (same rules as getDaySummary), or null. Used to patch the dashboard in place. */
export function daySummaryBucket(employeeId, date) {
  const { isWorking } = dayContext();
  const holiday = holidayOn(date);
  const working = isWorking(date) && !holiday;
  const e = eligibleEmployees().find((x) => x.id === employeeId);
  if (!e || !inWindow(e, date)) return null;
  const att = get(`SELECT status FROM attendance WHERE employee_id = ? AND date = ?`, [employeeId, date])?.status;
  const adj = get(`SELECT status FROM attendance_adjustments WHERE employee_id = ? AND date = ? AND approval_status = 'Approved'`, [employeeId, date])?.status;
  const onLeave = Boolean(get(`SELECT 1 AS x FROM leaves WHERE employee_id = ? AND lower(status) = 'approved' AND start_date <= ? AND end_date >= ? LIMIT 1`, [employeeId, date, date]));
  return classify(adj, att, onLeave, working);
}
setBucketResolver(daySummaryBucket);

export function getDaySummary(date = localDate()) {
  const { isWorking } = dayContext();
  const holiday = holidayOn(date);
  const working = isWorking(date) && !holiday;
  const nonWorkingReason = holiday ? 'Holiday' : (working ? null : 'Weekly Off');

  const attByEmp = new Map(all(`SELECT employee_id, status FROM attendance WHERE date = ?`, [date]).map((r) => [r.employee_id, r.status]));
  const adjByEmp = new Map(all(
    `SELECT employee_id, status FROM attendance_adjustments WHERE date = ? AND approval_status = 'Approved'`, [date]
  ).map((r) => [r.employee_id, r.status]));
  const leaveIds = new Set(all(
    `SELECT DISTINCT employee_id FROM leaves WHERE lower(status) = 'approved' AND start_date <= ? AND end_date >= ?`, [date, date]
  ).map((r) => r.employee_id));

  const people = { present: [], half: [], absent: [], leave: [] };
  for (const e of eligibleEmployees()) {
    if (!inWindow(e, date)) continue;
    const who = { id: e.id, code: e.employee_code, name: e.name };
    const adj = adjByEmp.get(e.id);
    const att = attByEmp.get(e.id);
    const bucket = classify(adj, att, leaveIds.has(e.id), working);
    if (bucket) people[bucket].push(who);
  }
  return {
    date, working, nonWorkingReason,
    counts: {
      present: people.present.length, half: people.half.length, absent: people.absent.length, leave: people.leave.length,
      total: people.present.length + people.half.length + people.absent.length + people.leave.length
    },
    people
  };
}

/**
 * Inserts Absent rows for working days in [from, through] (through <= yesterday). A (employee, date) is skipped when it
 * already has an attendance row, any punch, a non-rejected adjustment, an approved leave, or is a holiday / weekly off /
 * outside the employment window. Idempotent (UNIQUE(employee_id, date) + INSERT OR IGNORE).
 */
function materializeDate(date, ctx, employees) {
  if (!ctx.isWorking(date) || holidayOn(date)) return 0;
  const skip = new Set();
  for (const r of all(`SELECT employee_id FROM attendance WHERE date = ?`, [date])) skip.add(r.employee_id);
  for (const r of all(`SELECT DISTINCT employee_id FROM attendance_punches WHERE timestamp >= ? AND timestamp < ?`, [date, date + '~'])) skip.add(r.employee_id);
  for (const r of all(`SELECT employee_id FROM attendance_adjustments WHERE date = ? AND approval_status != 'Rejected'`, [date])) skip.add(r.employee_id);
  for (const r of all(
    `SELECT DISTINCT employee_id FROM leaves WHERE lower(status) = 'approved' AND start_date <= ? AND end_date >= ?`, [date, date]
  )) skip.add(r.employee_id);
  const ins = ctx.insert;
  let inserted = 0;
  for (const e of employees) {
    if (skip.has(e.id) || !inWindow(e, date)) continue;
    inserted += ins.run(e.id, date).changes;
  }
  return inserted;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

export function getMaterializedThrough() {
  return get(`SELECT value FROM app_state WHERE key = ?`, [STATE_KEY])?.value || null;
}

export async function materializeAbsentDays({ today = localDate(), chunkDays = 7, onProgress = () => {}, maxBackDays = 400 } = {}) {
  const through = addDays(today, -1);
  const saved = getMaterializedThrough();
  let start;
  if (saved) start = addDays(saved, 1);
  else {
    // first run: from the first day the system has any attendance (never invent history before that)
    const first = get(`SELECT MIN(date) AS d FROM attendance`)?.d;
    const firstPunch = get(`SELECT MIN(substr(timestamp, 1, 10)) AS d FROM attendance_punches`)?.d;
    const earliest = [first, firstPunch].filter(Boolean).sort()[0] || null;
    if (!earliest) {
      run(`INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [STATE_KEY, through]);
      return { days: 0, inserted: 0, from: null, through };
    }
    start = earliest;
  }
  const floor = addDays(through, -maxBackDays);
  if (start < floor) start = floor;
  if (start > through) return { days: 0, inserted: 0, from: start, through };

  const { isWorking } = dayContext();
  const employees = eligibleEmployees();
  const ctx = {
    isWorking,
    insert: { run: (empId, date) => run(
      `INSERT OR IGNORE INTO attendance (employee_id, date, status, check_in, check_out, total_hours, worked_hours, late_minutes, missing_punch)
       VALUES (?, ?, 'Absent', NULL, NULL, 0, 0, 0, 0)`, [empId, date]) }
  };
  const dates = [];
  for (let d = start; d <= through; d = addDays(d, 1)) dates.push(d);
  let inserted = 0;
  for (let i = 0; i < dates.length; i += chunkDays) {
    const part = dates.slice(i, i + chunkDays);
    transaction(() => {
      for (const d of part) inserted += materializeDate(d, ctx, employees);
      run(`INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [STATE_KEY, part[part.length - 1]]);
    })();
    onProgress({ phase: 'Marking absences', done: Math.min(i + chunkDays, dates.length), total: dates.length });
    await tick();
  }
  return { days: dates.length, inserted, from: start, through };
}

/**
 * Recomputes stored attendance days from their punches with the CURRENT schedule and hour thresholds, so a changed rule
 * (half_day_min_hours / absent_below_hours) or schedule type reaches existing days. Safe to repeat.
 * Days belonging to a Finalized / Locked payroll run, or to an employee's Finalized payslip, are never touched.
 * With `onlyStatuses` only rows currently in those statuses are examined (cheap daily repair).
 */
export async function recomputeRuleDays({ onProgress = () => {}, onlyStatuses = null } = {}) {
  const cfg = get(`SELECT working_schedule, punch_debounce_minutes, half_day_min_hours, absent_below_hours FROM configurations ORDER BY id ASC LIMIT 1`);
  const times = parseScheduleTimes(cfg);
  const debounce = debounceMinutesFrom(cfg);
  const rules = hourRulesFrom(cfg);
  const fullDayHours = fullDayHoursOf(times);
  const locked = new Set(all(`SELECT month FROM payrolls WHERE status IN ('Finalized', 'Locked')`).map((r) => r.month));
  const finalizedItems = new Set(all(
    `SELECT i.employee_id AS e, p.month AS m FROM payroll_items i JOIN payrolls p ON p.id = i.payroll_id WHERE i.status = 'Finalized'`
  ).map((r) => `${r.e}|${r.m}`));
  const rows = all(`SELECT employee_id, date, status, worked_hours, missing_punch FROM attendance WHERE check_in IS NOT NULL AND check_out IS NOT NULL`)
    .filter((r) => {
      const m = String(r.date).slice(0, 7);
      if (locked.has(m) || finalizedItems.has(`${r.employee_id}|${m}`)) return false;
      if (!['Present', 'Half Day', 'Absent'].includes(r.status)) return false;
      if (onlyStatuses && !onlyStatuses.includes(r.status)) return false;
      if (Number(r.missing_punch) === 1) return false;
      return statusForWorkedHours(r.worked_hours, dayTimesFor(times, r.date), { ...rules, fullDayHours }) !== r.status;
    });
  let changed = 0;
  const part = 200;
  for (let i = 0; i < rows.length; i += part) {
    transaction(() => {
      for (const r of rows.slice(i, i + part)) {
        recomputeAttendanceDay(r.employee_id, r.date, times, debounce, rules);
        changed++;
      }
    })();
    onProgress({ phase: 'Applying attendance rules', done: Math.min(i + part, rows.length), total: rows.length });
    await tick();
  }
  return { examined: rows.length, changed };
}

/** Background job: re-apply the current attendance rules to all non-finalized days (queued when the settings change). */
export function enqueueRuleRecompute() {
  return startJob({
    type: 'recompute-rules',
    label: 'Applying attendance rules',
    run: async (progress) => {
      const r = await recomputeRuleDays({ onProgress: progress });
      if (r.changed > 0) broadcastAttendanceUpdated({ rulesChanged: true, bulk: true });
      return r;
    }
  });
}

/** Daily repair: complete Half Day rows that the current rules would now call Present (kept for the rollover job). */
export async function recomputeScheduleHalfDayRows({ onProgress = () => {} } = {}) {
  return recomputeRuleDays({ onProgress, onlyStatuses: ['Half Day'] });
}

/** Queues the rollover work as a background job (chunked, serial with the other jobs). */
export function enqueueDailyRollover() {
  return startJob({
    type: 'rollover',
    label: 'Marking absences',
    run: async (progress) => {
      const fix = await recomputeScheduleHalfDayRows({ onProgress: progress });
      const mat = await materializeAbsentDays({ onProgress: progress });
      if (fix.changed > 0 || mat.inserted > 0) broadcastAttendanceUpdated({ rollover: true, inserted: mat.inserted, bulk: true });
      return { ...mat, halfDayFixed: fix.changed };
    }
  });
}

export const msUntilNextRollover = (now = new Date()) => {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 5, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next - now;
};

let timer = null;
/** Startup run for missed days + a timer for 00:05 local time every day. */
export function startDailyRollover({ startupDelayMs = 3000 } = {}) {
  const arm = () => {
    timer = setTimeout(() => {
      try { enqueueDailyRollover(); } catch (e) { console.error('[Rollover] failed:', e.message); }
      broadcastAttendanceUpdated({ newDay: true, bulk: true }); // clients re-evaluate "today"
      arm();
    }, msUntilNextRollover());
    timer.unref?.();
  };
  const first = setTimeout(() => {
    try { enqueueDailyRollover(); } catch (e) { console.error('[Rollover] startup run failed:', e.message); }
  }, startupDelayMs);
  first.unref?.();
  arm();
  return () => { clearTimeout(first); clearTimeout(timer); };
}
