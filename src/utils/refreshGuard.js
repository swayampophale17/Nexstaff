// Pure helpers: single-flight with a dirty flag, and a trailing debounce.

// Runs fn at most once at a time. Calls made while running mark it dirty and
// trigger exactly one more run afterwards (never in parallel).
export function createSingleFlight(fn) {
  let current = null;
  let dirty = false;
  async function cycle() {
    try {
      do {
        dirty = false;
        try { await fn(); } catch { /* fn handles its own errors */ }
      } while (dirty);
    } finally {
      current = null;
    }
  }
  // A caller that arrives mid-run gets the same promise: it resolves only after the trailing run, so awaiting means fresh data.
  function run() {
    if (current) { dirty = true; return current; }
    current = cycle();
    return current;
  }
  return run;
}

// Trailing debounce: bursts collapse into one call after `ms` of quiet.
export function createDebounce(fn, ms, timers = { set: setTimeout, clear: clearTimeout }) {
  let t = null;
  const d = (...args) => {
    if (t !== null) timers.clear(t);
    t = timers.set(() => { t = null; fn(...args); }, ms);
  };
  d.cancel = () => { if (t !== null) { timers.clear(t); t = null; } };
  return d;
}
