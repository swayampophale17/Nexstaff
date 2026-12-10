import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useApp } from '../../../src/AppContext';
import { Button } from '../../../src/components/Common';
import { shiftMonth, stepMonth, toMonthStr } from './monthNavCore';

export { shiftMonth };

/**
 * Previous / next / today navigation. By default it is bound to the GLOBAL selected month; pass `{ month, onChange }`
 * to drive a LOCAL month instead (the calendar then changes in place without touching the app-wide month).
 * `keyProps` makes the left/right arrow keys work while the calendar is focused.
 */
export function useMonthNav(opts) {
  const app = useApp() || {};
  const now = new Date();
  const current = toMonthStr(now.getFullYear(), now.getMonth() + 1);
  const local = Boolean(opts && opts.onChange);
  const month = (local ? opts.month : app.selectedMonth) || current;
  const setMonth = local ? opts.onChange : app.setSelectedMonth;
  const canNext = stepMonth(month, 1, now) !== null;
  const go = (m) => { if (setMonth && m && m !== month) setMonth(m); };
  const prev = () => go(stepMonth(month, -1, now));
  const next = () => go(stepMonth(month, 1, now));
  const today = () => go(current);
  const keyProps = {
    tabIndex: 0,
    onKeyDown: (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const t = e.target;
      if (!e.currentTarget.contains(t)) return; // events bubbling from portals (dialogs)
      if (t.closest && t.closest('input, select, textarea, [contenteditable], [role="dialog"]')) return;
      e.preventDefault();
      if (e.key === 'ArrowLeft') prev(); else next();
    }
  };
  return { month, isCurrent: month === current, canNext, prev, next, today, keyProps };
}

/** The ‹ › buttons (plus Today when off the current month). Render beside the month title. */
export function MonthNavButtons({ nav }) {
  return (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="ghost" iconOnly icon={ChevronLeft} onClick={nav.prev} aria-label="Previous month" title="Previous month" />
      <Button size="sm" variant="ghost" iconOnly icon={ChevronRight} onClick={nav.next} disabled={!nav.canNext} aria-label="Next month" title="Next month" />
      {!nav.isCurrent && <Button size="sm" variant="secondary" onClick={nav.today}>Today</Button>}
    </div>
  );
}
