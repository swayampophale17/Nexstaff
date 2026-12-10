import { get, all, run, transaction } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { debounceMinutesFrom } from './scheduleUtils.js';
import { recomputeAttendanceDay } from './attendanceLogic.js';

const AUDIT_CHUNK = 500;
const secOf = (ts) => {
  const m = /(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(ts).slice(11));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : null;
};

/**
 * Finds stored punches that violate the debounce window: for one employee and one day, a punch within
 * `punch_debounce_minutes` of the previous KEPT punch (same anchoring as analyzePunches, so the first of a cluster is kept).
 * Returns { debounceMinutes, removeIds, removed: [{id,employee_id,timestamp,...}], days: Map }.
 */
export function findDebounceViolations(since) {
  const debounceMinutes = debounceMinutesFrom(get('SELECT punch_debounce_minutes FROM configurations ORDER BY id ASC LIMIT 1'));
  const window = Math.max(0, Number(debounceMinutes) || 0) * 60;
  const removed = [];
  const days = new Map();
  if (window > 0) {
    const rows = all(
      `SELECT id, employee_id, device_id, timestamp, direction, verify_method FROM attendance_punches WHERE timestamp >= ? ORDER BY employee_id, timestamp, id`, [since]);
    let prev = null;
    for (const r of rows) {
      const date = r.timestamp.substring(0, 10);
      const sec = secOf(r.timestamp);
      if (sec === null) continue;
      if (prev && prev.employee_id === r.employee_id && prev.date === date && sec - prev.sec <= window) {
        removed.push(r);
        days.set(`${r.employee_id}|${date}`, { employeeId: r.employee_id, date });
      } else prev = { employee_id: r.employee_id, date, sec };
    }
  }
  return { debounceMinutes, removed, days };
}

/**
 * Removes debounce-violating duplicate punches since `since` (YYYY-MM-DD[ HH:mm]) and recomputes the affected days.
 * dryRun: only counts. Removed rows are recorded in audit_log (action punches.dedupe) so they can be restored by hand.
 */
export function dedupeAndRepairPunches({ since, dryRun = false, user = null }) {
  const { debounceMinutes, removed, days } = findDebounceViolations(since);
  const result = { since, dryRun: !!dryRun, debounceMinutes, duplicates: removed.length, affectedDays: days.size, affectedEmployees: new Set(removed.map((r) => r.employee_id)).size };
  if (dryRun || !removed.length) return { ...result, removed: 0, recomputed: 0 };
  const del = (id) => run('DELETE FROM attendance_punches WHERE id = ?', [id]);
  let recomputed = 0;
  transaction(() => {
    for (const r of removed) del(r.id);
    for (const d of days.values()) { if (recomputeAttendanceDay(d.employeeId, d.date)) recomputed++; }
    for (let i = 0; i < removed.length; i += AUDIT_CHUNK) {
      writeAudit(user, 'punches.dedupe', 'attendance_punches', `${since}#${i / AUDIT_CHUNK + 1}`, { since, debounceMinutes, removed: removed.slice(i, i + AUDIT_CHUNK) });
    }
  })();
  return { ...result, removed: removed.length, recomputed };
}
