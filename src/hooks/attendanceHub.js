import { useEffect, useRef } from 'react';
import { eventMatches } from '../utils/attendanceLive';

/** Tiny event hub: the app's one SSE connection publishes attendance events, views subscribe. No state, no refresh. */
const listeners = new Set();

export function subscribeAttendance(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function publishAttendance(evt) {
  for (const fn of [...listeners]) {
    try { fn(evt); } catch (e) { console.warn('attendance listener failed:', e.message); }
  }
}

/**
 * useAttendanceLive(month, employeeId, onDay, onResync)
 * Calls onDay(evt) immediately for each finished-day event of that month (and employee, when given), and onResync()
 * after the connection came back. The handlers may be recreated every render; only one subscription is made.
 */
export function useAttendanceLive(month, employeeId, onDay, onResync) {
  const ref = useRef({});
  ref.current = { month, employeeId, onDay, onResync };
  useEffect(() => subscribeAttendance((evt) => {
    const { month: m, employeeId: e, onDay: d, onResync: r } = ref.current;
    if (evt && evt.type === 'resync') { if (r) r(); return; }
    if (d && eventMatches(evt, m, e)) d(evt);
  }), []);
}
