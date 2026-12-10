// Pure helpers for the "Review with employee" page (no React) so they can be unit tested with node.

/** Calendar day kinds, in legend order. `tone` is the CSS colour family (`--<tone>` and `--<tone>-soft`). */
export const DAY_KINDS = {
  present: { label: 'Present', tone: 'success' },
  half: { label: 'Half day', tone: 'warning' },
  absent: { label: 'Absent', tone: 'danger' },
  leave: { label: 'Leave', tone: 'info' },
  holiday: { label: 'Holiday', tone: 'primary' },
  duty: { label: 'Outstation / On duty', tone: 'duty' },
  off: { label: 'Weekly off', tone: 'neutral' },
  future: { label: 'Future', tone: 'neutral' },
  na: { label: 'Before joining', tone: 'neutral' },
  left: { label: 'Left', tone: 'neutral' },
};

/** Maps a day's effective status (backend breakdown) to a calendar kind. Any other name is a leave type. */
export function kindOfStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'present') return 'present';
  if (s === 'half day') return 'half';
  if (s === 'absent') return 'absent';
  if (s === 'holiday') return 'holiday';
  if (s === 'on duty' || s === 'outstation') return 'duty';
  if (s === 'weekly off') return 'off';
  if (s === 'upcoming') return 'future';
  if (s === 'left') return 'left';
  if (s === 'before joining') return 'na';
  if (!s || s.endsWith('(ignored)')) return 'na';
  return 'leave'; // Leave, Paid Leave, Unpaid Leave, Casual Leave, ...
}

/** Parses a rupee text box ("1500", "1,500.50") into integer paise; null when not a valid amount (max 2 decimals). */
export function rupeesToPaise(text) {
  const t = String(text ?? '').replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** Integer paise -> plain rupee text for an input box (no symbol, no grouping). */
export function paiseToRupeeText(paise) {
  const v = Math.round(Number(paise) || 0);
  const r = Math.floor(v / 100);
  const p = v % 100;
  return p === 0 ? String(r) : `${r}.${String(p).padStart(2, '0').replace(/0$/, '')}`;
}

/** Month totals shown under the calendar. */
export function summarizeDays(days) {
  const t = {
    present: 0, half: 0, absent: 0, leave: 0, holiday: 0, duty: 0, off: 0, future: 0,
    missingPunch: 0, edited: 0, lateMinutes: 0, workedHours: 0, deductionPaise: 0,
  };
  for (const d of days || []) {
    const k = kindOfStatus(d.effective_status);
    if (k in t) t[k] += 1;
    if (d.missing_punch) t.missingPunch += 1;
    if (d.adjustment && d.adjustment.approval_status !== 'Rejected') t.edited += 1;
    t.lateMinutes += Number(d.late_minutes) || 0;
    t.workedHours += Number(d.worked_hours) || 0;
    t.deductionPaise += Number(d.deduction_paise) || 0;
  }
  t.workedHours = Math.round(t.workedHours * 100) / 100;
  return t;
}

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Leave balances as they would be if a day changed from `fromStatus` to `toStatus` (live preview in the day dialog).
 * `balances` rows: { name, paid, quota, carriedForward, available, used, remaining, overQuotaDays }.
 */
export function previewBalances(balances, fromStatus, toStatus) {
  return (balances || []).map((b) => {
    let used = b.used;
    if (sameName(b.name, fromStatus) && !sameName(fromStatus, toStatus)) used -= 1;
    if (sameName(b.name, toStatus) && !sameName(fromStatus, toStatus)) used += 1;
    used = Math.max(0, used);
    return { ...b, used, remaining: Math.max(0, b.available - used), overQuotaDays: Math.max(0, used - b.available) };
  });
}

/** Warning text when changing a day to a leave type would be unpaid (type is unpaid, or the paid quota is used up); else null. */
export function leaveChangeWarning(balances, toStatus, fromStatus) {
  if (sameName(toStatus, fromStatus)) return null;
  const b = (balances || []).find((x) => sameName(x.name, toStatus));
  if (!b) return null;
  if (!b.paid) return `${b.name} is an unpaid leave type: this day will be unpaid.`;
  if (b.used + 1 > b.available) {
    return `${b.name} exceeds the paid quota (${b.quota} per month${b.carriedForward ? ` + ${b.carriedForward} carried forward` : ''}, ${b.used} already used): this day will be unpaid.`;
  }
  return null;
}
