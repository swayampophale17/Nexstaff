import { useEffect } from 'react';

// Scroll position memory for list views (module-level, lives for the session).
const memory = new Map();
export const REMEMBERED_KEYS = new Set(['employees', 'attendance', 'payroll:list']);

export function rememberScroll(key, top) {
  if (REMEMBERED_KEYS.has(key) && Number.isFinite(top) && top >= 0) memory.set(key, Math.round(top));
}
export function recallScroll(key) {
  return REMEMBERED_KEYS.has(key) ? memory.get(key) || 0 : 0;
}
export function clearScrollMemory() { memory.clear(); }

/**
 * Scrolls the main container (.app-main, used by desktop and mobile layouts) to the top whenever `key` changes,
 * then restores the remembered position for list views. A falsy key disables the hook.
 */
export function useScrollReset(key) {
  useEffect(() => {
    if (!key) return undefined;
    const el = document.querySelector('.app-main');
    if (!el) return undefined;
    const target = recallScroll(key);
    el.scrollTo({ top: 0, behavior: 'instant' });
    const onScroll = () => rememberScroll(key, el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });
    let raf = 0;
    let tries = 0;
    const restore = () => {
      // content may still be loading: retry for a few frames until it is tall enough
      el.scrollTo({ top: target, behavior: 'instant' });
      if (Math.abs(el.scrollTop - target) > 2 && tries++ < 40) raf = requestAnimationFrame(restore);
    };
    if (target > 0) raf = requestAnimationFrame(restore);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('scroll', onScroll);
    };
  }, [key]);
}

// List UI state (page, search, sort, filters) kept for the session so Back lands on the same page.
const listState = new Map();
export function saveListState(key, state) { if (key) listState.set(key, { ...state }); }
export function loadListState(key) { return (key && listState.get(key)) || null; }
export function clearListState() { listState.clear(); }

// After finishing a task (e.g. finalizing a payslip) the list is shown fresh: search cleared, first page, top, search box focused.
const focusNext = new Set();
export function prepareFreshList(key, scrollKey = key) {
  const cur = loadListState(key) || {};
  saveListState(key, { ...cur, query: '', page: 1 });
  memory.delete(scrollKey);
  focusNext.add(key);
}
export function takeSearchFocus(key) { return Boolean(key) && focusNext.delete(key); }
