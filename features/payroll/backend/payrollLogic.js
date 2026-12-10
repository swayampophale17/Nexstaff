import { db, run, get, all } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { parseScheduleTimes, dayTimesFor, computeDayMetrics, minutesToHHMM, analyzePunches, attachVerifyMethods, debounceMinutesFrom, statusForWorkedHours, fullDayHoursOf } from '../../attendance/backend/scheduleUtils.js';

/**
 * NexStaff Payroll Calculation & Transaction Safety Engine (Integer Paise)
 *
 * Rules (user approved):
 *  - Working days come from configurations.working_schedule ('Weekly Off' days are not working days).
 *    Falls back to Mon-Sat when the schedule is missing / invalid. 'Half Day' and 'Custom Working Hours'
 *    days are working days (they count as 1 day; they only describe shorter hours).
 *  - Day basis (daily rate denominator) honours configurations.daily_salary_method:
 *      'Calendar Days' (default) -> days in month, 'Working Days' -> schedule working days,
 *      'Custom' -> custom_denominator, legacy 'Fixed N Days' -> N.
 *  - Missing attendance on a working day inside the employment window = Absent (flagged as a warning).
 *  - Paid Leave never deducted; Leave + Absent share the monthly paid-leave quota; Unpaid Leave always
 *    deducted; Half Day deducted at half rate (no quota).
 *  - Pro-rata by joining_date / relieving_date.
 *  - Statutory deductions are OFF.
 */

export class PayrollValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayrollValidationError';
  }
}

export class PayrollNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayrollNotFoundError';
  }
}

export class PayrollConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayrollConflictError';
  }
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n) => String(n).padStart(2, '0');

function parseMonth(targetMonth) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(targetMonth || ''));
  if (!m) throw new PayrollValidationError('Month must be in YYYY-MM format.');
  const year = Number(m[1]);
  const mon = Number(m[2]);
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return {
    year, mon, daysInMonth,
    start: `${year}-${pad(mon)}-01`,
    end: `${year}-${pad(mon)}-${pad(daysInMonth)}`
  };
}

function isoDate(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }

function validIsoDate(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function localToday() {
  const n = new Date();
  return isoDate(n.getFullYear(), n.getMonth() + 1, n.getDate());
}

function weekdayName(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** Seeded default weekly schedule (single source; configurationRoutes imports it). */
export const DEFAULT_SCHEDULE = {
  Monday: { type: 'Full Day', time: '09:00 AM → 01:30 PM | 03:00 PM → 07:00 PM', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' },
  Tuesday: { type: 'Half Day', time: '09:00 AM → 01:30 PM', start: '09:00', end: '13:30', lunch_start: '', lunch_end: '' },
  Wednesday: { type: 'Full Day', time: '09:00 AM → 01:30 PM | 03:00 PM → 07:00 PM', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' },
  Thursday: { type: 'Full Day', time: '09:00 AM → 01:30 PM | 03:00 PM → 07:00 PM', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' },
  Friday: { type: 'Full Day', time: '09:00 AM → 01:30 PM | 03:00 PM → 07:00 PM', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' },
  Saturday: { type: 'Full Day', time: '09:00 AM → 01:30 PM | 03:00 PM → 07:00 PM', start: '09:00', end: '19:00', lunch_start: '13:30', lunch_end: '15:00' },
  Sunday: { type: 'Custom Working Hours', time: '09:00 AM → 01:30 PM | 03:00 PM → 05:00 PM', start: '09:00', end: '17:00', lunch_start: '13:30', lunch_end: '15:00' }
};

/** Config used on a fresh DB before any configurations row exists; mirrors the schema/route defaults. */
export const FALLBACK_CONFIG = {
  paid_leave_per_month: 2, half_day_leave_enabled: 1, paid_leave_carry_forward: 0, half_day_uses_paid_leave: 1, daily_salary_method: 'Fixed 30 Days', custom_denominator: 30,
  working_schedule: JSON.stringify(DEFAULT_SCHEDULE), full_day_deduction_rate: 1.0, half_day_deduction_rate: 0.5,
  deduction_method: 'Fixed Amount', full_day_deduction_amount: 500, half_day_deduction_amount: 250, half_day_min_hours: 4
};

function dayKey(k) {
  const t = String(k ?? '').trim().toLowerCase();
  if (t.length < 3) return null;
  return DAY_NAMES.find(n => n.toLowerCase() === t || n.toLowerCase().slice(0, 3) === t) || null;
}

/** Normalizes one day entry (string | boolean | {type|mode|status, enabled}) to a type string, or null. */
function dayType(v) {
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'boolean') return v ? 'Full Day' : 'Weekly Off';
  if (!v || typeof v !== 'object') return null;
  if (v.enabled === false || v.enabled === 0 || v.enabled === '0' || v.enabled === 'false') return 'Weekly Off';
  for (const k of ['type', 'mode', 'status']) {
    if (typeof v[k] === 'string' && v[k].trim()) {
      const t = v[k].trim();
      return /^(off|closed|holiday)$/i.test(t) ? 'Weekly Off' : t;
    }
  }
  return v.enabled === true || v.enabled === 1 ? 'Full Day' : null;
}

/**
 * Returns a normalized schedule { Day: { type } } or null if nothing usable.
 * Accepts: JSON string or object keyed by full/short day names with {type,time} (seed + ConfigurationView),
 * {enabled,mode}, plain strings/booleans, or an array of {day|name, ...}. Days that are missing from a
 * partial schedule are treated as Weekly Off on Sunday and Full Day otherwise.
 */
export function parseWorkingSchedule(config) {
  try {
    let raw = config?.working_schedule;
    if (typeof raw === 'string') raw = JSON.parse(raw);
    if (typeof raw === 'string') raw = JSON.parse(raw); // double-encoded
    if (!raw || typeof raw !== 'object') return null;
    const entries = Array.isArray(raw)
      ? raw.map(e => [e?.day ?? e?.name ?? e?.weekday, e])
      : Object.entries(raw);
    const found = {};
    for (const [k, v] of entries) {
      const d = dayKey(k);
      const t = d && dayType(v);
      if (t) found[d] = { type: t };
    }
    if (!Object.keys(found).length) return null;
    const out = {};
    for (const d of DAY_NAMES) out[d] = found[d] || { type: d === 'Sunday' ? 'Weekly Off' : 'Full Day' };
    return out;
  } catch {
    return null;
  }
}

export function makeIsWorkingDay(schedule) {
  return (dateStr) => {
    const name = weekdayName(dateStr);
    if (!schedule) return name !== 'Sunday'; // Mon-Sat fallback
    return String(schedule[name].type).trim().toLowerCase() !== 'weekly off';
  };
}

/** Every working date (YYYY-MM-DD) of the month. */
function listWorkingDates(mi, isWorking) {
  const out = [];
  for (let d = 1; d <= mi.daysInMonth; d++) {
    const ds = isoDate(mi.year, mi.mon, d);
    if (isWorking(ds)) out.push(ds);
  }
  return out;
}

export function getWorkingDaysInMonth(targetMonth, config) {
  const mi = parseMonth(targetMonth);
  const sched = parseWorkingSchedule(config);
  return Math.min(mi.daysInMonth, listWorkingDates(mi, makeIsWorkingDay(sched)).length);
}

/**
 * Resolves the day basis used for the daily rate AND pro-rata.
 * Returns { method, denominator }.
 */
function resolveDayBasis(config, mi, workingDaysInMonth) {
  const raw = String(config?.daily_salary_method || 'Calendar Days').trim().toLowerCase();
  const custom = Math.round(Number(config?.custom_denominator));
  if (raw.includes('working')) {
    if (workingDaysInMonth > 0) return { method: 'Working Days', denominator: workingDaysInMonth };
  } else if (raw.includes('custom')) {
    if (custom >= 1) return { method: 'Custom', denominator: custom };
  } else {
    const fixed = /fixed\s*(\d+)/.exec(raw);
    if (fixed && Number(fixed[1]) >= 1) return { method: `Fixed ${fixed[1]} Days`, denominator: Number(fixed[1]) };
  }
  return { method: 'Calendar Days', denominator: mi.daysInMonth };
}

/** Net pay is paid in whole rupees: nearest rupee, .50 rounds up. Returns { net, roundOff } in paise (roundOff = net - raw). */
export function roundNetPaise(rawPaise) {
  const raw = Math.round(Number(rawPaise) || 0);
  const net = Math.max(0, Math.floor((raw + 50) / 100) * 100);
  return { net, roundOff: net - raw };
}

export function calculateDailySalaryRate(monthlySalaryPaise, config, targetMonth) {
  const sal = Math.round(Number(monthlySalaryPaise) || 0);
  const mi = parseMonth(targetMonth);
  const wd = getWorkingDaysInMonth(targetMonth, config);
  return Math.round(sal / resolveDayBasis(config, mi, wd).denominator);
}

export function calculateStatutoryTaxes({ grossSalaryPaise, earnedGrossPaise, config, employee }) {
  // Statutory Tax & Compliance Engine disabled per user preference (PF/ESIC/PT/LWF/TDS not applied)
  return {
    pfWagePaise: 0,
    pfEmployeePaise: 0,
    pfEmployerPaise: 0,
    esicEmployeePaise: 0,
    esicEmployerPaise: 0,
    ptDeductionPaise: 0,
    lwfEmployeePaise: 0,
    lwfEmployerPaise: 0,
    tdsDeductionPaise: 0,
    totalStatutoryPaise: 0,
    totalEmployerContributionPaise: 0
  };
}

/** Maps a `leaves.leave_type` to an attendance-style status. */
function leaveTypeToStatus(leaveType) {
  const t = String(leaveType || '').trim().toLowerCase();
  if (t.includes('unpaid')) return 'Unpaid Leave';
  if (t.includes('half')) return 'Half Day';
  if (t.includes('paid')) return 'Paid Leave';
  // Casual / Sick / Annual / generic -> counts against the monthly paid-leave quota
  return 'Leave';
}

function loanStartedBy(loan, month) {
  const s = String(loan.start_date || '').trim();
  if (!/^\d{4}-\d{2}/.test(s)) return true; // unparsable -> don't silently skip a loan
  return s.slice(0, 7) <= month;
}

/** Manual loan deductions (paise) stored for one employee in one run: Map(loan_id -> amount). */
function loanOverridesFor(payrollId, employeeId) {
  return new Map(
    all(`SELECT loan_id, amount FROM payroll_loan_overrides WHERE payroll_id = ? AND employee_id = ?`, [payrollId, employeeId])
      .map(r => [r.loan_id, Math.max(0, Math.round(Number(r.amount) || 0))])
  );
}

/** A run created by per-employee generate only covers some employees until a month-wide generate is done. */
function isPartialRun(payroll) {
  return Boolean(parseRunSummary(payroll.run_summary)?.partial);
}

export function parseRunSummary(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Header row with parsed `warnings` (run summary) attached. */
export function withWarnings(header) {
  if (!header) return header;
  const { run_summary, ...rest } = header;
  return { ...rest, warnings: parseRunSummary(run_summary) };
}

export function getPayrollRun(month) {
  const payroll = get(`SELECT * FROM payrolls WHERE month = ?`, [month]);
  if (!payroll) return { header: null, items: [], warnings: null };
  const items = all(`SELECT * FROM payroll_items WHERE payroll_id = ? ORDER BY employee_code ASC`, [payroll.id]);
  const header = withWarnings(payroll);
  return { header, items, warnings: header.warnings };
}

// ---------------------------------------------------------------------------------------------
// Day-level engine (shared by payroll generation and the per-employee day breakdown)
// ---------------------------------------------------------------------------------------------

const LEGACY_STATUS_KEYS = new Set([
  'present', 'half day', 'paid leave', 'leave', 'absent', 'unpaid leave', 'holiday', 'weekly off', 'on duty', 'outstation'
]);

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function prevMonthOf(mi) {
  return mi.mon === 1 ? `${mi.year - 1}-12` : `${mi.year}-${pad(mi.mon - 1)}`;
}

/** Everything about a month that does not depend on the employee. */
export function buildPayrollContext(month, config) {
  const mi = parseMonth(month);
  const schedule = parseWorkingSchedule(config);
  const isWorking = makeIsWorkingDay(schedule);
  const monthWorkingDates = listWorkingDates(mi, isWorking);
  const basis = resolveDayBasis(config, mi, monthWorkingDates.length);
  const today = localToday();
  const cutoff = today < mi.start ? null : (today > mi.end ? mi.end : today);

  const holidays = new Map();
  for (const h of all(`SELECT * FROM holidays WHERE date >= ? AND date <= ?`, [mi.start, mi.end])) {
    holidays.set(String(h.date).slice(0, 10), { name: h.name, paid: Number(h.paid) !== 0 });
  }
  const leaveTypes = new Map();
  for (const t of all(`SELECT * FROM leave_types ORDER BY id ASC`)) leaveTypes.set(String(t.name).trim().toLowerCase(), t);

  const multiplier = Number(config?.overtime_rate_multiplier);
  const rules = {
    lateEnabled: Number(config?.late_rule_enabled) === 1,
    graceMinutes: Math.max(0, Number(config?.late_grace_minutes) || 0),
    latePerHalfDay: Math.max(1, Math.round(Number(config?.late_count_per_half_day)) || 3),
    halfDayMinHours: numOrNull(config?.half_day_min_hours),
    absentBelowHours: numOrNull(config?.absent_below_hours),
    overtimeEnabled: Number(config?.overtime_enabled) === 1,
    overtimeMultiplier: Number.isFinite(multiplier) && multiplier >= 0 ? multiplier : 1
  };

  return {
    mi, month, config, schedule, isWorking, monthWorkingDates, basis, denom: basis.denominator,
    paidLeaveQuota: Math.max(0, Number(config?.paid_leave_per_month) || 0),
    paidLeaveCarryForward: Number(config?.paid_leave_carry_forward) === 1,
    halfDayUsesPaidLeave: config?.half_day_uses_paid_leave === undefined || config?.half_day_uses_paid_leave === null || Number(config.half_day_uses_paid_leave) === 1,
    today, cutoff, holidays, leaveTypes, rules,
    times: parseScheduleTimes(config),
    fullDayHours: fullDayHoursOf(parseScheduleTimes(config)),
    debounce: debounceMinutesFrom(config),
    prevMonth: prevMonthOf(mi)
  };
}

/** Salary effective for the month: salary_history by effective date, pro-rated by days across revisions. */
export function resolveMonthlySalary(emp, mi) {
  const fallback = Math.round(Number(emp.current_salary) || 0);
  const hist = all(
    `SELECT effective_date, monthly_salary FROM salary_history WHERE employee_id = ? ORDER BY effective_date ASC, id ASC`,
    [emp.id]
  ).map(h => ({ date: String(h.effective_date).slice(0, 10), paise: Math.round(Number(h.monthly_salary) || 0) }));
  if (!hist.length) return { monthly: fallback, segments: [{ from: mi.start, to: mi.end, salaryPaise: fallback }], revised: false };

  const perDay = [];
  for (let d = 1; d <= mi.daysInMonth; d++) {
    const ds = isoDate(mi.year, mi.mon, d);
    let s = hist[0].paise; // before the first recorded revision the earliest known salary applies
    for (const h of hist) { if (h.date <= ds) s = h.paise; else break; }
    perDay.push(s);
  }
  const segments = [];
  perDay.forEach((s, i) => {
    const ds = isoDate(mi.year, mi.mon, i + 1);
    const last = segments[segments.length - 1];
    if (last && last.salaryPaise === s) last.to = ds;
    else segments.push({ from: ds, to: ds, salaryPaise: s });
  });
  if (segments.length === 1) return { monthly: segments[0].salaryPaise, segments, revised: false };
  const blended = Math.round(perDay.reduce((a, b) => a + b, 0) / mi.daysInMonth);
  return { monthly: blended, segments, revised: true };
}

/**
 * Resolves every calendar day of the month for one employee and aggregates the counters used by payroll.
 * Priority per working day: approved adjustment > attendance row (> holiday when not present) > holiday >
 * approved leave > missing (Absent once the day has passed).
 */
export function computeEmployeeMonth(emp, ctx, winStart, winEnd, monthlySalPaise) {
  const { mi, rules, denom } = ctx;
  const workDatesInWindow = ctx.monthWorkingDates.filter(d => d >= winStart && d <= winEnd);
  const workSet = new Set(workDatesInWindow);
  const dailyRate = monthlySalPaise / denom;

  const attByDate = new Map();
  for (const r of all(`SELECT * FROM attendance WHERE employee_id = ? AND date >= ? AND date <= ?`, [emp.id, mi.start, mi.end])) {
    attByDate.set(String(r.date).slice(0, 10), r);
  }
  const adjByDate = new Map();
  for (const a of all(
    `SELECT * FROM attendance_adjustments WHERE employee_id = ? AND date >= ? AND date <= ? AND approval_status != 'Rejected'`,
    [emp.id, mi.start, mi.end]
  )) adjByDate.set(String(a.date).slice(0, 10), a);

  const punchesByDate = new Map();
  for (const r of all(
    `SELECT timestamp, verify_method FROM attendance_punches WHERE employee_id = ? AND substr(timestamp, 1, 10) >= ? AND substr(timestamp, 1, 10) <= ? ORDER BY timestamp ASC, id ASC`,
    [emp.id, mi.start, mi.end]
  )) {
    const k = String(r.timestamp).slice(0, 10);
    if (!punchesByDate.has(k)) punchesByDate.set(k, []);
    punchesByDate.get(k).push(r);
  }

  const leaveByDate = new Map();
  const leaveRows = all(
    `SELECT * FROM leaves WHERE employee_id = ? AND lower(status) = 'approved' AND end_date >= ? AND start_date <= ?`,
    [emp.id, winStart, winEnd]
  );
  for (const l of leaveRows) {
    const ls = validIsoDate(l.start_date);
    const le = validIsoDate(l.end_date);
    if (!ls || !le) continue;
    const typed = ctx.leaveTypes.get(String(l.leave_type || '').trim().toLowerCase());
    const status = typed ? typed.name : leaveTypeToStatus(l.leave_type);
    for (const d of workDatesInWindow) {
      if (d >= ls && d <= le && !leaveByDate.has(d)) leaveByDate.set(d, status);
    }
  }

  // Leave-type usage (own quota per type, optional carry-forward from last month's finalized closing balance)
  const typeUsage = new Map();
  const usageFor = (t) => {
    if (!typeUsage.has(t.id)) {
      let opening = 0;
      if (Number(t.carry_forward) === 1) {
        const prev = get(
          `SELECT closing FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND month = ?`,
          [emp.id, t.id, ctx.prevMonth]
        );
        opening = prev ? Math.max(0, Number(prev.closing) || 0) : 0;
      }
      typeUsage.set(t.id, { type: t, opening, used: 0, charged: 0 });
    }
    return typeUsage.get(t.id);
  };

  const c = {
    presentCount: 0, halfDays: 0, paidLeaveDays: 0, quotaLeaveDays: 0, explicitAbsent: 0, unpaidLeaveDays: 0,
    holidayDays: 0, unpaidHolidayDays: 0, customLeaveDays: 0, thresholdHalfDays: 0, thresholdAbsentDays: 0,
    quotaUsed: 0, quotaDays: 0, halfDayCharged: 0, weeklyOffDays: 0, quotaOpening: 0, quotaAllowance: ctx.paidLeaveQuota, chargeFullDays: 0, lateCount: 0, lateHalfDays: 0, overtimeHours: 0, overtimeUnits: 0
  };
  // Shared paid-leave allowance; with carry-forward on, last month's unused allowance (finalized payslip) rolls in
  if (ctx.paidLeaveCarryForward) {
    const prev = get(`SELECT calculation_details FROM payroll_items WHERE employee_id = ? AND month = ? AND status = 'Finalized' ORDER BY id DESC LIMIT 1`, [emp.id, ctx.prevMonth]);
    if (prev) {
      try {
        const pd = JSON.parse(prev.calculation_details || '{}');
        c.quotaOpening = Math.max(0, (Number(pd.paidLeaveAllowance) || 0) - (Number(pd.quotaDaysUsed) || 0));
        c.quotaAllowance = ctx.paidLeaveQuota + c.quotaOpening;
      } catch { /* unreadable previous payslip: no carry */ }
    }
  }
  const missingDates = [];
  const missingPunchDates = [];
  const unknownStatuses = [];
  const days = [];

  for (let d = 1; d <= mi.daysInMonth; d++) {
    const ds = isoDate(mi.year, mi.mon, d);
    const dayTimes = dayTimesFor(ctx.times, ds);
    const att = attByDate.get(ds) || null;
    const adj = adjByDate.get(ds) || null;
    const approvedAdj = adj && adj.approval_status === 'Approved' ? adj : null;
    const hol = ctx.holidays.get(ds) || null;
    const useAdjTimes = approvedAdj && (approvedAdj.check_in || approvedAdj.check_out);
    // Punch-derived day (device IN/OUT state ignored, double taps collapsed); legacy rows without punches keep check_in/out
    const analysis = punchesByDate.has(ds) ? analyzePunches(dayTimes, punchesByDate.get(ds).map((x) => x.timestamp), ctx.debounce) : null;
    const pa = !useAdjTimes && att ? analysis : null;
    const checkIn = (useAdjTimes ? approvedAdj.check_in : (pa ? pa.checkIn : att?.check_in)) || null;
    const checkOut = (useAdjTimes ? approvedAdj.check_out : (pa ? pa.checkOut : att?.check_out)) || null;
    const missingPunch = Boolean(pa && pa.missingPunch && !approvedAdj);
    const metrics = pa ? { workedHours: pa.workedHours, lateMinutes: pa.lateMinutes } : computeDayMetrics(dayTimes, checkIn, checkOut);
    const day = {
      date: ds,
      weekday: weekdayName(ds),
      scheduled: dayTimes ? {
        start: minutesToHHMM(dayTimes.start), end: minutesToHHMM(dayTimes.end),
        lunch_start: minutesToHHMM(dayTimes.lunchStart), lunch_end: minutesToHHMM(dayTimes.lunchEnd),
        hours: dayTimes.scheduledHours
      } : null,
      working_day: workSet.has(ds),
      check_in: checkIn,
      check_out: checkOut,
      worked_hours: metrics.workedHours,
      late_minutes: metrics.lateMinutes,
      attendance_status: att ? att.status : null,
      punches: analysis ? attachVerifyMethods(analysis.punches, punchesByDate.get(ds)) : [],
      missing_punch: missingPunch,
      holiday: hol ? { name: hol.name, paid: hol.paid } : null,
      adjustment: adj ? {
        id: adj.id, status: adj.status, approval_status: adj.approval_status, reason: adj.reason,
        check_in: adj.check_in, check_out: adj.check_out, requested_by: adj.requested_by, approved_by: adj.approved_by
      } : null,
      effective_status: null,
      source: null,
      late_counted: false,
      overtime_hours: 0,
      overtime_paise: 0,
      charge_days: 0,
      quota_covered: 0,
      deduction_paise: 0,
      notes: []
    };
    days.push(day);
    if (missingPunch && workSet.has(ds)) missingPunchDates.push(ds);

    if (!workSet.has(ds)) {
      day.effective_status = ds > winEnd ? 'Left' : ds < winStart ? 'Before joining' : 'Weekly Off';
      day.source = 'schedule';
      continue;
    }

    // ---- resolve the status ----
    let status;
    let source;
    if (approvedAdj) { status = approvedAdj.status; source = 'adjustment'; }
    else if (att) {
      status = att.status; source = 'attendance';
      if (hol && status !== 'Present' && status !== 'Half Day') { status = 'Holiday'; source = 'holiday'; }
    } else if (hol) { status = 'Holiday'; source = 'holiday'; }
    else if (leaveByDate.has(ds)) { status = leaveByDate.get(ds); source = 'leave'; }
    else if (ctx.cutoff && ds <= ctx.cutoff) { status = 'Absent'; source = 'missing'; missingDates.push(ds); }
    else { day.effective_status = 'Upcoming'; day.source = 'future'; continue; }

    // ---- worked-hour thresholds (attendance rows with both punches only) ----
    if (source === 'attendance' && (status === 'Present' || status === 'Half Day') && checkIn && checkOut) {
      // Same rule as the attendance engine (Half Day schedule days are Present; thresholds scale with the day's scheduled hours)
      const verdict = statusForWorkedHours(metrics.workedHours, dayTimes, {
        halfDayMinHours: rules.halfDayMinHours, absentBelowHours: rules.absentBelowHours, fullDayHours: ctx.fullDayHours
      });
      if (verdict === 'Absent') {
        status = 'Absent'; source = 'hours-rule'; c.thresholdAbsentDays += 1;
        day.notes.push(`Worked ${metrics.workedHours}h < absent threshold`);
      } else if (status === 'Present' && verdict === 'Half Day') {
        status = 'Half Day'; source = 'hours-rule'; c.thresholdHalfDays += 1;
        day.notes.push(`Worked ${metrics.workedHours}h < half-day threshold`);
      }
    }

    day.source = source;
    day.effective_status = status;
    const key = String(status).trim().toLowerCase();
    let charge = 0;
    let quotaCovered = 0; // days of this day's absence / half day covered by the paid-leave allowance
    const chargeQuotaShared = (amount = 1) => {
      const covered = Math.min(amount, Math.max(0, c.quotaAllowance - c.quotaUsed));
      c.quotaUsed += amount;
      c.quotaDays += amount;
      quotaCovered += covered;
      return amount - covered;
    };

    switch (key) {
      case 'present':
      case 'on duty':
      case 'outstation': {
        c.presentCount += 1;
        if (key === 'present') {
          if (rules.lateEnabled && metrics.lateMinutes > rules.graceMinutes) {
            c.lateCount += 1;
            day.late_counted = true;
            if (c.lateCount % rules.latePerHalfDay === 0) {
              c.lateHalfDays += 1;
              charge += 0.5;
              day.notes.push(`Late #${c.lateCount}: half day deducted`);
            }
          }
          const sched = dayTimes ? dayTimes.scheduledHours : null;
          if (rules.overtimeEnabled && sched && checkIn && checkOut) {
            const extra = Math.round((metrics.workedHours - sched) * 100) / 100;
            if (extra > 0) {
              day.overtime_hours = extra;
              day.overtime_paise = Math.round((extra / sched) * dailyRate * rules.overtimeMultiplier);
              c.overtimeHours += extra;
              c.overtimeUnits += extra / sched;
            }
          }
        }
        break;
      }
      case 'half day': {
        c.halfDays += 1;
        const hc = ctx.halfDayUsesPaidLeave ? chargeQuotaShared(0.5) : 0.5; // each half day uses 0.5 of the shared allowance
        c.halfDayCharged += hc;
        charge += hc;
        break;
      }
      case 'paid leave': c.paidLeaveDays += 1; break;
      case 'leave': c.quotaLeaveDays += 1; charge += chargeQuotaShared(); break;
      case 'absent': c.explicitAbsent += 1; charge += chargeQuotaShared(); break;
      case 'unpaid leave': c.unpaidLeaveDays += 1; charge += 1; break;
      case 'holiday':
      case 'weekly off':
        if (key === 'weekly off') c.weeklyOffDays += 1;
        if (key === 'holiday' && hol && !hol.paid) { c.unpaidHolidayDays += 1; charge += 1; day.notes.push('Unpaid holiday'); }
        else c.holidayDays += 1;
        break;
      default: {
        const t = ctx.leaveTypes.get(key);
        if (t && !LEGACY_STATUS_KEYS.has(key)) {
          const u = usageFor(t);
          const available = Math.max(0, Number(t.monthly_quota) || 0) + (Number(t.carry_forward) === 1 ? u.opening : 0);
          const covered = Number(t.paid) !== 0 ? Math.min(1, Math.max(0, available - u.used)) : 0;
          u.used += 1;
          u.charged += 1 - covered;
          c.customLeaveDays += 1;
          charge += 1 - covered;
          quotaCovered += covered;
          day.notes.push(`${t.name}: ${covered >= 1 ? 'within quota' : (Number(t.paid) === 0 ? 'unpaid type' : 'over quota')}`);
        } else {
          unknownStatuses.push(`${ds}:${status}`);
          day.effective_status = `${status} (ignored)`;
        }
      }
    }
    day.charge_days = charge;
    day.quota_covered = Math.round(quotaCovered * 100) / 100;
    day.deduction_paise = Math.round(dailyRate * charge);
  }

  // Full-day style charges = everything except the half-day style charges (half days + late half days)
  const halfStyleDays = c.halfDayCharged + c.lateHalfDays * 0.5;
  const dayChargeSum = days.reduce((a, x) => a + x.charge_days, 0);
  c.chargeFullDays = Math.round((dayChargeSum - halfStyleDays) * 1e6) / 1e6;

  // Leave balances: every carry-forward type is tracked (so unused quota rolls over), plus any type used
  const leaveUsage = [];
  for (const t of ctx.leaveTypes.values()) {
    if (LEGACY_STATUS_KEYS.has(String(t.name).trim().toLowerCase())) continue;
    const u = typeUsage.get(t.id) || (Number(t.carry_forward) === 1 ? usageFor(t) : null);
    if (!u) continue;
    const available = Math.max(0, Number(t.monthly_quota) || 0) + (Number(t.carry_forward) === 1 ? u.opening : 0);
    const closing = Number(t.carry_forward) === 1 && Number(t.paid) !== 0 ? Math.max(0, available - u.used) : 0;
    leaveUsage.push({
      leaveTypeId: t.id, name: t.name, quota: Number(t.monthly_quota) || 0, paid: Number(t.paid) !== 0,
      carryForward: Number(t.carry_forward) === 1, opening: u.opening, used: u.used, available,
      overQuotaDays: u.charged, closing
    });
  }

  return { days, c, workDatesInWindow, missingDates, missingPunchDates, unknownStatuses, leaveUsage };
}

/**
 * Leave balance per leave type for the review page: quota, carried forward (previous month's closing when the type carries
 * forward, same source as the payroll engine), used this month (effective day statuses, so approved changes made on the page
 * are included), pending (requested but not yet approved changes) and remaining.
 */
export function computeLeaveBalances(emp, ctx, days) {
  const out = [];
  for (const t of ctx.leaveTypes.values()) {
    const key = String(t.name).trim().toLowerCase();
    const quota = Math.max(0, Number(t.monthly_quota) || 0);
    let opening = 0;
    if (Number(t.carry_forward) === 1) {
      const prev = get(`SELECT closing FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND month = ?`, [emp.id, t.id, ctx.prevMonth]);
      opening = prev ? Math.max(0, Number(prev.closing) || 0) : 0;
    }
    const used = days.filter(d => String(d.effective_status || '').trim().toLowerCase() === key).length;
    const pending = days.filter(d => d.adjustment && d.adjustment.approval_status === 'Pending'
      && String(d.adjustment.status || '').trim().toLowerCase() === key).length;
    const available = quota + opening;
    out.push({
      leaveTypeId: t.id, name: t.name, paid: Number(t.paid) !== 0, quota, carriedForward: opening, available,
      used, pending, remaining: Math.max(0, available - used), overQuotaDays: Math.max(0, used - available)
    });
  }
  return out;
}

/** Per-employee day-by-day breakdown for one month (for reviewing with the employee). Null if no such employee. */
export function getEmployeeDayBreakdown(month, employeeId) {
  const mi = parseMonth(month);
  const emp = get(`SELECT * FROM employees WHERE id = ? OR employee_code = ?`, [employeeId, String(employeeId)]);
  if (!emp) return null;
  const config = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`)
    || FALLBACK_CONFIG;
  const ctx = buildPayrollContext(month, config);
  const join = validIsoDate(emp.joining_date);
  const rel = validIsoDate(emp.relieving_date);
  const winStart = join && join > mi.start ? join : mi.start;
  const winEnd = rel && rel < mi.end ? rel : mi.end;
  const sal = resolveMonthlySalary(emp, mi);
  const em = computeEmployeeMonth(emp, ctx, winStart, winEnd, sal.monthly);
  const totalDeduction = em.days.reduce((a, d) => a + d.deduction_paise, 0);
  return {
    month,
    employee: { id: emp.id, employee_code: emp.employee_code, name: emp.name },
    monthlySalaryPaise: sal.monthly,
    salarySegments: sal.segments,
    dayBasisDenominator: ctx.denom,
    dailyRatePaise: Math.round(sal.monthly / ctx.denom),
    days: em.days,
    leaveBalances: computeLeaveBalances(emp, ctx, em.days),
    summary: {
      present: em.c.presentCount,
      halfDays: em.c.halfDays,
      absent: em.c.explicitAbsent, // missing days are already counted as Absent by the day loop
      missingDates: em.missingDates,
      missingPunchDates: em.missingPunchDates,
      lateCount: em.c.lateCount,
      lateHalfDays: em.c.lateHalfDays,
      holidayDays: em.c.holidayDays,
      unpaidHolidayDays: em.c.unpaidHolidayDays,
      overtimeHours: Math.round(em.c.overtimeHours * 100) / 100,
      totalDeductionPaise: totalDeduction
    }
  };
}

/** True when the month's payroll run is Finalized or Locked (attendance for it must not change). */
export function isMonthClosed(month) {
  const p = get(`SELECT status FROM payrolls WHERE month = ?`, [month]);
  return Boolean(p && (p.status === 'Finalized' || p.status === 'Locked'));
}

// opts.employeeId: build/refresh the DRAFT item of that single employee only (creates the month's run if missing).
export function generateMonthlyPayrollBackend(targetMonth, opts = {}) {
  const mi = parseMonth(targetMonth);
  const onlyId = opts.employeeId !== undefined && opts.employeeId !== null ? Number(opts.employeeId) : null;

  const generateTx = db.transaction((month) => {
    // 1. Config (same row the configuration routes use)
    const config = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`)
      || FALLBACK_CONFIG; // fresh DB: same defaults the config route seeds

    // 2. Existing payroll
    const existing = get(`SELECT * FROM payrolls WHERE month = ?`, [month]);
    if (existing && (existing.status === 'Finalized' || existing.status === 'Locked')) {
      throw new PayrollValidationError(`Payroll run for ${month} is '${existing.status}' and cannot be modified.`);
    }

    // 3. Schedule / day basis
    const ctx = buildPayrollContext(month, config);
    const { schedule, monthWorkingDates, basis, denom, cutoff } = ctx;
    const runNotes = [];
    if (!schedule) runNotes.push('Working schedule missing or invalid; Mon-Sat fallback used.');

    // 4. Employees whose employment window overlaps the month
    const allEmployees = all(`SELECT * FROM employees ORDER BY employee_code ASC`);
    const eligible = [];
    const needsSetup = [];
    let targetEmp = null;
    for (const emp of allEmployees) {
      if (onlyId !== null && emp.id !== onlyId) continue;
      targetEmp = emp;
      if (emp.employee_type === 'Owner') continue; // owners: attendance only, never paid through payroll
      const join = validIsoDate(emp.joining_date);
      const rel = validIsoDate(emp.relieving_date);
      const winStart = join && join > mi.start ? join : mi.start;
      const winEnd = rel && rel < mi.end ? rel : mi.end;
      if (winStart > winEnd) continue;
      if (emp.status !== 'Active' && !rel) continue; // inactive without a relieving date is not paid
      if (emp.needs_setup === 1 || !(Number(emp.current_salary) > 0)) {
        // Imported from the machine (or salary never set): cannot be paid yet
        needsSetup.push({ employeeId: emp.id, employeeCode: emp.employee_code, name: emp.name });
        continue;
      }
      eligible.push({ emp, winStart, winEnd });
    }

    if (onlyId !== null) {
      if (!targetEmp) throw new PayrollNotFoundError('Employee not found.');
      if (targetEmp.employee_type === 'Owner') throw new PayrollValidationError('Owners are not paid through payroll.');
      if (needsSetup.length) throw new PayrollValidationError(`Set ${targetEmp.name}'s salary first; payroll cannot be generated without it.`);
      if (!eligible.length) throw new PayrollValidationError(`${targetEmp.name} is not eligible for payroll in ${month} (outside the employment period or inactive).`);
      const done = existing && get(`SELECT status FROM payroll_items WHERE payroll_id = ? AND employee_id = ?`, [existing.id, onlyId]);
      if (done && done.status === 'Finalized') throw new PayrollConflictError('This payslip is already finalized and cannot be regenerated. Unlock it first.');
    } else if (needsSetup.length) {
      runNotes.push(`${needsSetup.length} employees need setup (salary missing): ${needsSetup.map(e => `${e.name} (${e.employeeCode})`).join(', ')}. They were skipped.`);
    }

    let payrollId;
    const finalizedEmployeeIds = new Set();
    if (existing) {
      payrollId = existing.id;
      // Only Draft items are rebuilt; Finalized (per-employee) items stay exactly as they were
      if (onlyId !== null) run(`DELETE FROM payroll_items WHERE payroll_id = ? AND employee_id = ? AND status != 'Finalized'`, [payrollId, onlyId]);
      else run(`DELETE FROM payroll_items WHERE payroll_id = ? AND status != 'Finalized'`, [payrollId]);
      for (const r of all(`SELECT employee_id FROM payroll_items WHERE payroll_id = ?`, [payrollId])) finalizedEmployeeIds.add(r.employee_id);
    } else {
      const code = `PAY_${month}_${Date.now()}`;
      const info = run(
        `INSERT INTO payrolls (
          payroll_code, month, total_employees, gross_salary, total_deductions, loan_deductions,
          total_pf_employee, total_pf_employer, total_esic_employee, total_esic_employer,
          total_pt, total_lwf, total_tds, total_tax_deductions, total_employer_contribution,
          net_salary, status
        ) VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'Draft')`,
        [code, month, eligible.length]
      );
      payrollId = info.lastInsertRowid;
    }

    const missingEmployees = [];
    const missingPunchEmployees = [];
    let totalMissingDays = 0;
    let totalMissingPunchDays = 0;

    for (const { emp, winStart, winEnd } of eligible) {
      if (finalizedEmployeeIds.has(emp.id)) continue;
      const itemWarnings = [];
      const sal = resolveMonthlySalary(emp, mi);
      const monthlySalPaise = sal.monthly;

      const em = computeEmployeeMonth(emp, ctx, winStart, winEnd, monthlySalPaise);
      const { c, workDatesInWindow, missingDates, missingPunchDates, unknownStatuses } = em;

      // ---- pro-rata gross (same day basis as daily rate) ----
      const fullMonth = winStart === mi.start && winEnd === mi.end;
      const calDaysInWindow = Number(winEnd.slice(8)) - Number(winStart.slice(8)) + 1;
      let eligibleDays;
      if (basis.method === 'Working Days') eligibleDays = workDatesInWindow.length;
      else eligibleDays = Math.min(calDaysInWindow, denom);
      const grossSalaryPaise = fullMonth
        ? monthlySalPaise
        : Math.round(monthlySalPaise * Math.min(eligibleDays, denom) / denom);

      const missingAbsent = missingDates.length;
      const quotaOverflow = Math.max(0, c.quotaDays - c.quotaAllowance);
      const chargeableFullDays = c.chargeFullDays;
      const halfDayUnits = Math.round(c.halfDayCharged * 2 * 1e6) / 1e6 + c.lateHalfDays; // half-day charges left after the paid-leave allowance

      if (missingAbsent > 0) {
        itemWarnings.push(`${missingAbsent} working day(s) have no attendance record and were counted as Absent.`);
        missingEmployees.push({
          employeeId: emp.id, employeeCode: emp.employee_code, name: emp.name,
          missingDays: missingAbsent, missingDates
        });
        totalMissingDays += missingAbsent;
      }
      if (missingPunchDates.length > 0) {
        itemWarnings.push(`${missingPunchDates.length} day(s) have a missing punch (odd number of punches); only complete IN/OUT pairs were counted: ${missingPunchDates.join(', ')}.`);
        missingPunchEmployees.push({
          employeeId: emp.id, employeeCode: emp.employee_code, name: emp.name,
          missingPunchDays: missingPunchDates.length, missingPunchDates
        });
        totalMissingPunchDays += missingPunchDates.length;
      }
      if (unknownStatuses.length) itemWarnings.push(`Unrecognised attendance status ignored: ${unknownStatuses.join(', ')}`);
      if (sal.revised) itemWarnings.push('Salary revised during the month; pro-rated by days across the amounts.');

      // Deductions: one rounding per amount, from salary x days / denominator
      let attendanceDeductionPaise = Math.round(monthlySalPaise * chargeableFullDays / denom);
      let halfDayDeductionPaise = Math.round(monthlySalPaise * halfDayUnits / (2 * denom));
      if (attendanceDeductionPaise + halfDayDeductionPaise > grossSalaryPaise) {
        attendanceDeductionPaise = Math.min(attendanceDeductionPaise, grossSalaryPaise);
        halfDayDeductionPaise = Math.min(halfDayDeductionPaise, grossSalaryPaise - attendanceDeductionPaise);
        itemWarnings.push('Leave deductions exceeded gross salary and were capped.');
      }
      const leaveDeductionTotalPaise = attendanceDeductionPaise + halfDayDeductionPaise;
      const earnedGrossPaise = grossSalaryPaise - leaveDeductionTotalPaise;

      const taxes = calculateStatutoryTaxes({
        grossSalaryPaise, earnedGrossPaise, config, employee: emp
      });

      // ---- overtime: hourly = daily rate / scheduled hours ----
      const overtimePayPaise = ctx.rules.overtimeEnabled
        ? Math.round(c.overtimeUnits * (monthlySalPaise / denom) * ctx.rules.overtimeMultiplier)
        : 0;
      const overtimeHours = Math.round(c.overtimeHours * 100) / 100;

      // ---- loans: all Active loans started by month end, oldest first, net never < 0 ----
      const loans = all(
        `SELECT * FROM loans WHERE employee_id = ? AND status = 'Active' ORDER BY created_at ASC, id ASC`,
        [emp.id]
      );
      let capacity = Math.max(0, earnedGrossPaise - taxes.totalStatutoryPaise);
      let loanDeductionPaise = 0;
      const loanBreakdown = [];
      const overrides = loanOverridesFor(payrollId, emp.id);
      for (const loan of loans) {
        if (!loanStartedBy(loan, month)) continue;
        const orig = Math.round(Number(loan.original_amount) || 0);
        const repaid = Math.round(Number(loan.amount_repaid) || 0);
        const outstanding = Math.max(0, orig - repaid);
        const monthlyDed = Math.round(Number(loan.monthly_deduction) || 0);
        // A manual override (set while reviewing the payslip) replaces the suggestion; still bounded by balance and net >= 0
        const wanted = overrides.has(loan.id)
          ? Math.min(overrides.get(loan.id), outstanding)
          : Math.min(monthlyDed, outstanding);
        const amount = Math.min(wanted, capacity);
        if (amount < wanted) itemWarnings.push(`Loan ${loan.loan_number} installment reduced from ${wanted} to ${amount} paise (net cannot go below zero).`);
        if (amount <= 0) continue;
        capacity -= amount;
        loanDeductionPaise += amount;
        loanBreakdown.push({ loanId: loan.id, loanNumber: loan.loan_number, amountPaise: amount });
      }

      const itemTotalDeductionsPaise = leaveDeductionTotalPaise + loanDeductionPaise + taxes.totalStatutoryPaise;
      const { net: netSalaryPaise, roundOff: roundOffPaise } = roundNetPaise(Math.max(0, grossSalaryPaise - itemTotalDeductionsPaise) + overtimePayPaise);

      const presentDays = c.presentCount + c.halfDays * 0.5;
      const leaveDays = c.paidLeaveDays + c.quotaLeaveDays + c.unpaidLeaveDays + c.customLeaveDays;

      const details = {
        roundOffPaise,
        dayBasisMethod: basis.method,
        dayBasisDenominator: denom,
        dailyRatePaise: Math.round(monthlySalPaise / denom),
        halfDayRatePaise: Math.round(monthlySalPaise / (2 * denom)),
        totalDaysInMonth: mi.daysInMonth,
        workingDaysInMonth: monthWorkingDates.length,
        workingDaysInWindow: workDatesInWindow.length,
        windowStart: winStart,
        windowEnd: winEnd,
        proRata: !fullMonth,
        eligibleDays,
        absentCountedThrough: cutoff,
        presentCount: c.presentCount,
        paidLeaveDays: c.paidLeaveDays,
        leaveDays: c.quotaLeaveDays,
        unpaidLeaveDays: c.unpaidLeaveDays,
        explicitAbsentDays: c.explicitAbsent,
        missingDays: missingAbsent,
        missingDates,
        missingPunchDates,
        holidayDays: c.holidayDays,
        unpaidHolidayDays: c.unpaidHolidayDays,
        customLeaveDays: c.customLeaveDays,
        halfDays: c.halfDays,
        lateCount: c.lateCount,
        lateHalfDays: c.lateHalfDays,
        hoursRuleHalfDays: c.thresholdHalfDays,
        hoursRuleAbsentDays: c.thresholdAbsentDays,
        overtimeHours,
        overtimePayPaise,
        salarySegments: sal.segments,
        leaveUsage: em.leaveUsage,
        absentDays: c.explicitAbsent, // includes missing days (the day loop marks them Absent)
        paidLeaveAllowance: c.quotaAllowance,
        paidLeaveOpening: c.quotaOpening,
        paidLeaveUsed: Math.round(Math.min(c.quotaDays, c.quotaAllowance) * 100) / 100,
        paidLeaveUsedForHalfDays: Math.round((c.halfDays * 0.5 - c.halfDayCharged) * 100) / 100,
        weeklyOffDays: c.weeklyOffDays,
        deductedDays: Math.round((chargeableFullDays + halfDayUnits / 2) * 100) / 100,
        quotaDaysUsed: c.quotaDays,
        quotaOverflowDays: quotaOverflow,
        unpaidAbsentDays: chargeableFullDays,
        earnedGrossPaise,
        loans: loanBreakdown,
        warnings: itemWarnings,
        pfWagePaise: taxes.pfWagePaise,
        totalStatutoryPaise: taxes.totalStatutoryPaise,
        totalEmployerContributionPaise: taxes.totalEmployerContributionPaise,
        formula: `Gross = Salary ${monthlySalPaise / 100} x ${fullMonth ? 'full month' : `${Math.min(eligibleDays, denom)}/${denom} days`}; ` +
          `deduction = Salary x days / ${denom} (${basis.method}); chargeable full days ${chargeableFullDays} ` +
          `(leave/absent over quota ${quotaOverflow} + unpaid leave ${c.unpaidLeaveDays}), half days ${halfDayUnits}; ` +
          `loan instalments applied. Statutory deductions (PF/ESIC/PT/LWF/TDS) are not applied.`
      };

      run(
        `INSERT INTO payroll_items (
          payroll_id, employee_id, employee_code, month, salary_snapshot,
          working_days, present_days, leave_days, half_days, gross_salary,
          attendance_deduction, half_day_deduction, loan_deduction,
          pf_employee, pf_employer, esic_employee, esic_employer,
          pt_deduction, lwf_deduction, tds_deduction, total_statutory_deduction,
          other_deductions, total_deduction, net_salary, calculation_details,
          overtime_hours, overtime_pay
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        [
          payrollId, emp.id, emp.employee_code, month, monthlySalPaise,
          workDatesInWindow.length, presentDays, leaveDays, c.halfDays, grossSalaryPaise,
          attendanceDeductionPaise, halfDayDeductionPaise, loanDeductionPaise,
          taxes.pfEmployeePaise, taxes.pfEmployerPaise,
          taxes.esicEmployeePaise, taxes.esicEmployerPaise,
          taxes.ptDeductionPaise, taxes.lwfEmployeePaise, taxes.tdsDeductionPaise,
          taxes.totalStatutoryPaise,
          itemTotalDeductionsPaise, netSalaryPaise,
          JSON.stringify(details),
          overtimeHours, overtimePayPaise
        ]
      );
    }

    // Header totals cover every item of the run (kept Finalized items + the rebuilt Draft ones)
    const totals = get(
      `SELECT COUNT(*) AS n, COALESCE(SUM(gross_salary), 0) AS gross, COALESCE(SUM(total_deduction), 0) AS ded,
              COALESCE(SUM(loan_deduction), 0) AS loans, COALESCE(SUM(net_salary), 0) AS net
         FROM payroll_items WHERE payroll_id = ?`,
      [payrollId]
    );

    const summary = {
      month,
      generatedAt: new Date().toISOString(),
      dayBasisMethod: basis.method,
      dayBasisDenominator: denom,
      workingDaysInMonth: monthWorkingDates.length,
      absentCountedThrough: cutoff,
      employeesWithMissingDays: missingEmployees.length,
      totalMissingDays,
      employees: missingEmployees,
      employeesWithMissingPunches: missingPunchEmployees.length,
      totalMissingPunchDays,
      missingPunchEmployees,
      partial: onlyId !== null,
      keptFinalizedEmployees: finalizedEmployeeIds.size,
      notes: runNotes,
      skippedNeedsSetup: needsSetup.length,
      skippedEmployees: needsSetup
    };

    run(
      `UPDATE payrolls SET
        total_employees = ?, gross_salary = ?, total_deductions = ?, loan_deductions = ?,
        total_pf_employee = 0, total_pf_employer = 0, total_esic_employee = 0, total_esic_employer = 0,
        total_pt = 0, total_lwf = 0, total_tds = 0, total_tax_deductions = 0, total_employer_contribution = 0,
        net_salary = ?, run_summary = ${onlyId !== null && existing ? 'run_summary' : '?'}
       WHERE id = ?`,
      onlyId !== null && existing
        ? [totals.n, totals.gross, totals.ded, totals.loans, totals.net, payrollId]
        : [totals.n, totals.gross, totals.ded, totals.loans, totals.net, JSON.stringify(summary), payrollId]
    );

    const header = withWarnings(get(`SELECT * FROM payrolls WHERE id = ?`, [payrollId]));
    const items = all(`SELECT * FROM payroll_items WHERE payroll_id = ? ORDER BY employee_code ASC`, [payrollId]);

    return { header, items, warnings: header.warnings };
  });

  return generateTx(targetMonth);
}

/**
 * Locks ONE payroll item: writes its leave balances and applies its loan repayments exactly as stored in
 * calculation_details, then marks the item Finalized. Must run inside a transaction.
 */
function applyItemFinalization(payroll, item, user) {
  let details = {};
  try { details = JSON.parse(item.calculation_details || '{}'); } catch { details = {}; }

  // Leave balances (carry-forward) are only written when the item is finalized
  for (const lu of Array.isArray(details.leaveUsage) ? details.leaveUsage : []) {
    db.prepare(
      `INSERT INTO leave_balances (employee_id, leave_type_id, month, opening, used, closing) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(employee_id, leave_type_id, month) DO UPDATE SET opening = excluded.opening, used = excluded.used, closing = excluded.closing`
    ).run(item.employee_id, lu.leaveTypeId, payroll.month, lu.opening, lu.used, lu.closing);
  }

  const loanDed = Math.round(Number(item.loan_deduction) || 0);
  if (loanDed > 0) {
    const breakdown = Array.isArray(details.loans) ? details.loans : null;
    if (!breakdown) {
      throw new PayrollValidationError(
        `Payroll item for ${item.employee_code} has no loan breakdown (generated by an older version). Recalculate the payroll before finalizing.`
      );
    }
    const sum = breakdown.reduce((a, b) => a + Math.round(Number(b.amountPaise) || 0), 0);
    if (sum !== loanDed) {
      throw new PayrollValidationError(`Loan breakdown for ${item.employee_code} does not match the payslip. Recalculate the payroll.`);
    }

    // Apply exactly the per-loan amounts recorded at generation
    for (const part of breakdown) {
      const amount = Math.round(Number(part.amountPaise) || 0);
      if (amount <= 0) continue;
      const loan = db.prepare(`SELECT * FROM loans WHERE id = ?`).get(part.loanId);
      if (!loan || loan.status !== 'Active') {
        throw new PayrollValidationError(`Loan ${part.loanNumber || part.loanId} for ${item.employee_code} is no longer active. Recalculate the payroll.`);
      }
      const orig = Math.round(Number(loan.original_amount) || 0);
      const repaid = Math.round(Number(loan.amount_repaid) || 0);
      const outstanding = Math.max(0, orig - repaid);
      if (amount > outstanding) {
        throw new PayrollValidationError(`Loan ${loan.loan_number} balance changed since payroll generation. Recalculate the payroll.`);
      }
      const newRepaid = repaid + amount;
      const newBalance = orig - newRepaid;
      db.prepare(`UPDATE loans SET amount_repaid = ?, status = ? WHERE id = ?`)
        .run(newRepaid, newBalance === 0 ? 'Completed' : 'Active', loan.id);
      db.prepare(
        `INSERT INTO loan_repayments (loan_id, employee_id, payroll_id, month, deduction_amount, balance_after)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(loan.id, item.employee_id, payroll.id, payroll.month, amount, newBalance);
    }
  }

  db.prepare(
    `UPDATE payroll_items SET status = 'Finalized', finalized_at = datetime('now'), finalized_by = ?, unlock_reason = NULL WHERE id = ?`
  ).run(user, item.id);
}

/** "Finalize all remaining": finalizes every Draft item of the run (already Finalized items are left alone). */
export function finalizePayrollRun(payrollId, finalizedBy = 'Admin') {
  const finalizeTx = db.transaction((id, user) => {
    const payroll = db.prepare(`SELECT * FROM payrolls WHERE id = ?`).get(id);
    if (!payroll) throw new PayrollValidationError('Payroll run not found');
    if (payroll.status !== 'Draft') {
      throw new PayrollValidationError(`Payroll run is in state '${payroll.status}' and cannot be finalized.`);
    }

    if (isPartialRun(payroll)) {
      throw new PayrollValidationError('Not every employee has a payslip yet. Use "Generate payroll" for all employees first, or finalize payslips one by one.');
    }
    const items = db.prepare(`SELECT * FROM payroll_items WHERE payroll_id = ? AND status != 'Finalized'`).all(id);
    for (const item of items) applyItemFinalization(payroll, item, user);

    db.prepare(
      `UPDATE payrolls SET status = 'Finalized', finalized_at = datetime('now'), finalized_by = ? WHERE id = ?`
    ).run(user, id);

    return { success: true, message: 'Payroll run successfully finalized.' };
  });

  return finalizeTx(payrollId, finalizedBy);
}

function loadRunAndItem(payrollId, itemId) {
  const payroll = get(`SELECT * FROM payrolls WHERE id = ?`, [payrollId]);
  if (!payroll) throw new PayrollNotFoundError('Payroll run not found.');
  const item = get(`SELECT * FROM payroll_items WHERE id = ? AND payroll_id = ?`, [itemId, payroll.id]);
  if (!item) throw new PayrollNotFoundError('Payroll item not found.');
  return { payroll, item };
}

/** Finalizes one employee's payslip: applies that employee's loan repayments once and locks the item. */
export function finalizePayrollItem(payrollId, itemId, user = null) {
  const tx = db.transaction(() => {
    const { payroll, item } = loadRunAndItem(payrollId, itemId);
    if (payroll.status !== 'Draft') {
      throw new PayrollValidationError(`Payroll run is '${payroll.status}'; individual payslips can no longer be finalized.`);
    }
    if (item.status === 'Finalized') throw new PayrollConflictError('This payslip is already finalized.');
    applyItemFinalization(payroll, item, user);

    // When every item is Finalized the run header becomes Finalized automatically
    const remaining = get(`SELECT COUNT(*) AS n FROM payroll_items WHERE payroll_id = ? AND status != 'Finalized'`, [payroll.id]).n;
    let runFinalized = false;
    if (remaining === 0 && !isPartialRun(payroll)) {
      run(`UPDATE payrolls SET status = 'Finalized', finalized_at = datetime('now'), finalized_by = ? WHERE id = ?`, [user, payroll.id]);
      runFinalized = true;
    }
    writeAudit(user, 'payroll.item_finalize', 'payroll_item', item.id, {
      payrollId: payroll.id, month: payroll.month, employeeCode: item.employee_code, netSalary: item.net_salary, runFinalized
    });
    return { item: get(`SELECT * FROM payroll_items WHERE id = ?`, [item.id]), runFinalized, header: withWarnings(get(`SELECT * FROM payrolls WHERE id = ?`, [payroll.id])) };
  });
  return tx();
}

/** Unlocks one Finalized payslip (run must not be Locked): reverses its loan repayments and returns it to Draft. */
export function unlockPayrollItem(payrollId, itemId, reason, user = null) {
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!why) throw new PayrollValidationError('A reason is required to unlock a finalized payslip.');
  const tx = db.transaction(() => {
    const { payroll, item } = loadRunAndItem(payrollId, itemId);
    if (payroll.status === 'Locked') throw new PayrollValidationError('Payroll run is Locked; payslips cannot be unlocked.');
    if (item.status !== 'Finalized') throw new PayrollConflictError('This payslip is not finalized.');
    if (item.paid_at) throw new PayrollConflictError('This payslip is marked as paid. Unmark it as paid before unlocking.');

    // Reverse exactly what finalizing applied (the loan_repayments rows written for this run + employee)
    const reps = all(`SELECT * FROM loan_repayments WHERE payroll_id = ? AND employee_id = ?`, [payroll.id, item.employee_id]);
    for (const rep of reps) {
      const loan = get(`SELECT * FROM loans WHERE id = ?`, [rep.loan_id]);
      if (loan) {
        const orig = Math.round(Number(loan.original_amount) || 0);
        const newRepaid = Math.max(0, Math.round(Number(loan.amount_repaid) || 0) - Math.round(Number(rep.deduction_amount) || 0));
        run(`UPDATE loans SET amount_repaid = ?, status = ? WHERE id = ?`,
          [newRepaid, orig - newRepaid > 0 ? 'Active' : 'Completed', loan.id]);
      }
      run(`DELETE FROM loan_repayments WHERE id = ?`, [rep.id]);
    }
    // Leave balances written for this employee/month by the finalize are recalculated when finalized again
    run(`DELETE FROM leave_balances WHERE employee_id = ? AND month = ?`, [item.employee_id, payroll.month]);

    run(`UPDATE payroll_items SET status = 'Draft', finalized_at = NULL, finalized_by = NULL, unlock_reason = ? WHERE id = ?`, [why, item.id]);
    if (payroll.status === 'Finalized') {
      run(`UPDATE payrolls SET status = 'Draft', finalized_at = NULL, finalized_by = NULL WHERE id = ?`, [payroll.id]);
    }
    writeAudit(user, 'payroll.item_unlock', 'payroll_item', item.id, {
      payrollId: payroll.id, month: payroll.month, employeeCode: item.employee_code, reason: why,
      reversedLoanRepayments: reps.map(r => ({ loanId: r.loan_id, amountPaise: r.deduction_amount }))
    });
    return { item: get(`SELECT * FROM payroll_items WHERE id = ?`, [item.id]), header: withWarnings(get(`SELECT * FROM payrolls WHERE id = ?`, [payroll.id])) };
  });
  return tx();
}

/** True when this employee's payslip for the month is Finalized, or the whole run is Finalized/Locked. */
export function isEmployeeMonthClosed(employeeId, month) {
  if (isMonthClosed(month)) return true;
  return Boolean(get(
    `SELECT 1 AS x FROM payroll_items WHERE employee_id = ? AND month = ? AND status = 'Finalized' LIMIT 1`,
    [employeeId, month]
  ));
}

export function lockPayrollRun(payrollId) {
  const payroll = get(`SELECT * FROM payrolls WHERE id = ?`, [payrollId]);
  if (!payroll) throw new PayrollValidationError('Payroll run not found.');
  if (payroll.status !== 'Finalized') {
    throw new PayrollValidationError('Payroll run must be in Finalized status before locking.');
  }

  run(`UPDATE payrolls SET status = 'Locked' WHERE id = ?`, [payrollId]);
  return withWarnings(get(`SELECT * FROM payrolls WHERE id = ?`, [payrollId]));
}

function paymentItem(payrollId, itemId) {
  const payroll = get(`SELECT * FROM payrolls WHERE id = ?`, [payrollId]);
  if (!payroll) throw new PayrollNotFoundError('Payroll run not found.');
  const item = get(`SELECT * FROM payroll_items WHERE id = ? AND payroll_id = ?`, [itemId, payrollId]);
  if (!item) throw new PayrollNotFoundError('Payroll item not found.');
  if (item.status !== 'Finalized' && payroll.status !== 'Finalized' && payroll.status !== 'Locked') {
    throw new PayrollValidationError('Payment status can only be changed once the payslip is Finalized.');
  }
  return { payroll, item };
}

function localDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function markPayrollItemPaid(payrollId, itemId, { paymentMode, paymentNote, paidAt } = {}, user = null) {
  const { payroll, item } = paymentItem(payrollId, itemId);
  if (item.paid_at) throw new PayrollConflictError('This payslip is already marked as paid.');
  const when = paidAt && /^\d{4}-\d{2}-\d{2}/.test(String(paidAt)) ? String(paidAt) : localDateStr();
  const mode = paymentMode ? String(paymentMode).trim().slice(0, 40) : null;
  const note = paymentNote ? String(paymentNote).trim().slice(0, 500) : null;
  run(`UPDATE payroll_items SET paid_at = ?, payment_mode = ?, payment_note = ? WHERE id = ?`, [when, mode, note, item.id]);
  writeAudit(user, 'payroll.mark_paid', 'payroll_item', item.id, {
    payrollId: payroll.id, month: payroll.month, employeeCode: item.employee_code, paymentMode: mode, paymentNote: note, paidAt: when
  });
  return get(`SELECT * FROM payroll_items WHERE id = ?`, [item.id]);
}

export function unmarkPayrollItemPaid(payrollId, itemId, user = null) {
  const { payroll, item } = paymentItem(payrollId, itemId);
  run(`UPDATE payroll_items SET paid_at = NULL, payment_mode = NULL, payment_note = NULL WHERE id = ?`, [item.id]);
  writeAudit(user, 'payroll.unmark_paid', 'payroll_item', item.id, {
    payrollId: payroll.id, month: payroll.month, employeeCode: item.employee_code, previous: { paidAt: item.paid_at, paymentMode: item.payment_mode }
  });
  return get(`SELECT * FROM payroll_items WHERE id = ?`, [item.id]);
}

// ---------------------------------------------------------------------------------------------
// Per-loan deduction review (Review with employee page)
// ---------------------------------------------------------------------------------------------

function parseDetailsJson(item) {
  try { return JSON.parse(item.calculation_details || '{}') || {}; } catch { return {}; }
}

/** Loans that can take a deduction in this payslip's month: Active, started, belonging to the employee (oldest first). */
function eligibleLoans(employeeId, month) {
  return all(`SELECT * FROM loans WHERE employee_id = ? AND status = 'Active' ORDER BY created_at ASC, id ASC`, [employeeId])
    .filter(l => loanStartedBy(l, month));
}

/** The item with the loan table the review screen shows: number, original, repaid, remaining, suggestion and the amount used. */
export function getPayrollItemLoans(payrollId, itemId) {
  const { payroll, item } = loadRunAndItem(payrollId, itemId);
  const details = parseDetailsJson(item);
  const breakdown = Array.isArray(details.loans) ? details.loans : [];
  const used = new Map(breakdown.map(b => [b.loanId, Math.round(Number(b.amountPaise) || 0)]));
  const overrides = loanOverridesFor(payroll.id, item.employee_id);
  let loans;
  if (item.status === 'Finalized') {
    loans = breakdown.map(b => get(`SELECT * FROM loans WHERE id = ?`, [b.loanId])).filter(Boolean);
  } else {
    loans = eligibleLoans(item.employee_id, payroll.month);
  }
  const rows = loans.map(l => {
    const orig = Math.round(Number(l.original_amount) || 0);
    const repaid = Math.round(Number(l.amount_repaid) || 0);
    const remaining = Math.max(0, orig - repaid);
    return {
      loanId: l.id, loanNumber: l.loan_number, originalPaise: orig, repaidPaise: repaid, remainingPaise: remaining,
      suggestedPaise: Math.min(Math.round(Number(l.monthly_deduction) || 0), remaining),
      amountPaise: used.get(l.id) || 0, overridden: overrides.has(l.id)
    };
  });
  // Room left for loans on this payslip (gross minus attendance / half-day / statutory deductions)
  const capacityPaise = Math.max(0, (Number(item.gross_salary) || 0) - (Number(item.attendance_deduction) || 0)
    - (Number(item.half_day_deduction) || 0) - (Number(item.total_statutory_deduction) || 0));
  return { item, loans: rows, capacityPaise };
}

function refreshRunTotals(payrollId) {
  const t = get(
    `SELECT COALESCE(SUM(gross_salary), 0) AS gross, COALESCE(SUM(total_deduction), 0) AS ded,
            COALESCE(SUM(loan_deduction), 0) AS loans, COALESCE(SUM(net_salary), 0) AS net
       FROM payroll_items WHERE payroll_id = ?`, [payrollId]
  );
  run(`UPDATE payrolls SET gross_salary = ?, total_deductions = ?, loan_deductions = ?, net_salary = ? WHERE id = ?`,
    [t.gross, t.ded, t.loans, t.net, payrollId]);
}

/**
 * Sets the loan deduction (paise) per loan for one Draft payslip. Each amount must be 0..outstanding and the
 * total must leave net >= 0. Stored as overrides so a recalculation keeps them; the item's breakdown,
 * loan_deduction, total_deduction and net_salary are updated and an audit row (old -> new) is written.
 */
export function setPayrollItemLoanDeductions(payrollId, itemId, input, user = null) {
  if (!Array.isArray(input) || input.length === 0) throw new PayrollValidationError('loans must be a non-empty array of { loan_id, amount }.');
  const tx = db.transaction(() => {
    const { payroll, item } = loadRunAndItem(payrollId, itemId);
    if (payroll.status !== 'Draft' || item.status !== 'Draft') {
      throw new PayrollValidationError('Loan deductions can only be changed while the payslip is a Draft. Unlock it first.');
    }
    const details = parseDetailsJson(item);
    const eligible = eligibleLoans(item.employee_id, payroll.month);
    const byId = new Map(eligible.map(l => [l.id, l]));
    const current = new Map((Array.isArray(details.loans) ? details.loans : []).map(b => [b.loanId, Math.round(Number(b.amountPaise) || 0)]));

    const next = new Map(current);
    const changes = [];
    const seen = new Set();
    for (const entry of input) {
      const loanId = Number(entry?.loan_id ?? entry?.loanId);
      const amount = typeof entry?.amount === 'string' && entry.amount.trim() !== '' ? Number(entry.amount) : entry?.amount;
      if (!Number.isInteger(loanId) || seen.has(loanId)) throw new PayrollValidationError('Each entry needs a unique numeric loan_id.');
      seen.add(loanId);
      const loan = byId.get(loanId);
      if (!loan) throw new PayrollValidationError(`Loan ${loanId} is not an active loan of this employee for ${payroll.month}.`);
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0) {
        throw new PayrollValidationError(`Amount for loan ${loan.loan_number} must be a whole number of paise, 0 or more.`);
      }
      const outstanding = Math.max(0, Math.round(Number(loan.original_amount) || 0) - Math.round(Number(loan.amount_repaid) || 0));
      if (amount > outstanding) {
        throw new PayrollValidationError(`Amount for loan ${loan.loan_number} exceeds its outstanding balance (${outstanding} paise).`);
      }
      changes.push({ loanId, loanNumber: loan.loan_number, oldPaise: current.get(loanId) || 0, newPaise: amount });
      next.set(loanId, amount);
    }

    const total = [...next.values()].reduce((a, b) => a + b, 0);
    const capacity = Math.max(0, (Number(item.gross_salary) || 0) - (Number(item.attendance_deduction) || 0)
      - (Number(item.half_day_deduction) || 0) - (Number(item.total_statutory_deduction) || 0));
    if (total > capacity) {
      throw new PayrollValidationError(`Total loan deduction (${total} paise) would make net pay negative; at most ${capacity} paise can be deducted.`);
    }

    for (const ch of changes) {
      run(
        `INSERT INTO payroll_loan_overrides (payroll_id, employee_id, loan_id, amount, set_by, set_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(payroll_id, employee_id, loan_id) DO UPDATE SET amount = excluded.amount, set_by = excluded.set_by, set_at = excluded.set_at`,
        [payroll.id, item.employee_id, ch.loanId, ch.newPaise, user]
      );
    }

    details.loans = eligible
      .filter(l => (next.get(l.id) || 0) > 0)
      .map(l => ({ loanId: l.id, loanNumber: l.loan_number, amountPaise: next.get(l.id) }));
    if (Array.isArray(details.warnings)) details.warnings = details.warnings.filter(w => !/^Loan .* installment reduced/.test(String(w)));
    const totalDeduction = (Number(item.attendance_deduction) || 0) + (Number(item.half_day_deduction) || 0)
      + (Number(item.total_statutory_deduction) || 0) + total;
    const { net, roundOff } = roundNetPaise(Math.max(0, (Number(item.gross_salary) || 0) - totalDeduction) + (Number(item.overtime_pay) || 0));
    details.roundOffPaise = roundOff;
    run(`UPDATE payroll_items SET loan_deduction = ?, total_deduction = ?, net_salary = ?, calculation_details = ? WHERE id = ?`,
      [total, totalDeduction, net, JSON.stringify(details), item.id]);
    refreshRunTotals(payroll.id);

    writeAudit(user, 'payroll.loan_override', 'payroll_item', item.id, {
      payrollId: payroll.id, month: payroll.month, employeeCode: item.employee_code,
      loans: changes.map(c => ({ loanId: c.loanId, loanNumber: c.loanNumber, old: c.oldPaise, new: c.newPaise })),
      loanDeduction: { old: Number(item.loan_deduction) || 0, new: total },
      netSalary: { old: Number(item.net_salary) || 0, new: net }
    });
    return getPayrollItemLoans(payroll.id, item.id);
  });
  return tx();
}