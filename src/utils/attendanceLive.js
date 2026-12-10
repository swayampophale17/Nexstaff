/**
 * Pure reducers that apply one `attendance:updated` event (a single employee-day, sent after the server recomputed it)
 * to what the screens already hold. They only replace the affected entry; every other entry keeps its object identity,
 * so keyed / memoized components for the other rows and days do not re-render.
 */

export const isDayEvent = (evt) => Boolean(evt && evt.employee_id != null && typeof evt.date === 'string');

const ROW_FIELDS = ['status', 'check_in', 'check_out', 'worked_hours', 'total_hours', 'late_minutes', 'missing_punch', 'punches', 'verify_method', 'employee_code'];

/** attendanceRecords (GET /attendance rows): replace the matching employee/date row, or add it. */
export function patchAttendanceRecords(records, evt) {
  if (!isDayEvent(evt)) return records;
  const list = Array.isArray(records) ? records : [];
  const same = (r) => String(r.employee_id) === String(evt.employee_id) && r.date === evt.date;
  const i = list.findIndex(same);
  const fields = {};
  for (const k of ROW_FIELDS) if (evt[k] !== undefined) fields[k] = evt[k];
  if (i === -1) return [{ id: evt.id, employee_id: evt.employee_id, date: evt.date, ...fields }, ...list];
  const next = list.slice();
  next[i] = { ...list[i], ...fields };
  return next;
}

/** todaySummary ({ date, counts, people:{present,half,absent,leave} }): move one employee between the lists, recount. */
export function patchTodaySummary(summary, evt, employee) {
  if (!summary || !isDayEvent(evt) || summary.date !== evt.date || evt.bucket === undefined) return summary;
  const id = Number(evt.employee_id);
  const people = {};
  let was = null;
  for (const k of ['present', 'half', 'absent', 'leave']) {
    const arr = (summary.people && summary.people[k]) || [];
    if (arr.some((p) => p.id === id)) was = k;
    people[k] = arr;
  }
  if (was === evt.bucket) return summary; // already in the right list: nothing to touch
  if (was) people[was] = people[was].filter((p) => p.id !== id);
  if (evt.bucket) {
    const who = {
      id,
      code: (employee && (employee.employee_code || employee.employeeId)) || evt.employee_code || null,
      name: (employee && employee.name) || evt.employee_code || `#${id}`
    };
    people[evt.bucket] = [...people[evt.bucket], who].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  const counts = {
    present: people.present.length, half: people.half.length, absent: people.absent.length, leave: people.leave.length,
    total: people.present.length + people.half.length + people.absent.length + people.leave.length
  };
  return { ...summary, people, counts };
}

/** Day cells of the profile / payroll-review calendar (GET /payroll/:month/employee/:id `days`): patch one date. */
export function patchDayCell(days, evt) {
  if (!isDayEvent(evt) || !Array.isArray(days)) return days;
  const i = days.findIndex((d) => d.date === evt.date);
  if (i === -1) return days;
  const d = days[i];
  const patch = {
    check_in: evt.check_in ?? null,
    check_out: evt.check_out ?? null,
    worked_hours: Number(evt.worked_hours) || 0,
    late_minutes: Number(evt.late_minutes) || 0,
    missing_punch: Number(evt.missing_punch) === 1 || evt.missing_punch === true
  };
  if (Array.isArray(evt.punches)) patch.punches = evt.punches;
  // A corrected (approved adjustment) day keeps its status; a holiday only yields to a real attendance
  const keepsStatus = (d.adjustment && d.adjustment.approval_status === 'Approved') || (d.holiday && !['Present', 'Half Day'].includes(evt.status));
  if (!keepsStatus && evt.status) patch.effective_status = evt.status;
  const next = days.slice();
  next[i] = { ...d, ...patch };
  return next;
}

/** Replace only `date` of `days` with the fresh server copy (when it differs); other days keep their identity. */
export function mergeFreshDay(days, freshDays, date) {
  if (!Array.isArray(days) || !Array.isArray(freshDays)) return days;
  const i = days.findIndex((d) => d.date === date);
  const fresh = freshDays.find((d) => d.date === date);
  if (i === -1 || !fresh || JSON.stringify(days[i]) === JSON.stringify(fresh)) return days;
  const next = days.slice();
  next[i] = fresh;
  return next;
}

/** Does this event concern the month ('YYYY-MM') and (optionally) the employee a view is showing? */
export function eventMatches(evt, month, employeeId) {
  if (!isDayEvent(evt)) return false;
  if (month && !evt.date.startsWith(`${month}-`)) return false;
  if (employeeId != null && String(evt.employee_id) !== String(employeeId)) return false;
  return true;
}
