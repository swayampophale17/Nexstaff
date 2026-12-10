// Caches the (slow, synchronous) SQLite quick_check so health polling never blocks the event loop.
export const HEALTH_CHECK_TTL_MS = 10 * 60 * 1000;

export function createHealthCache(runCheck, ttlMs = HEALTH_CHECK_TTL_MS, now = Date.now) {
  let at = -Infinity;
  let value = false;
  return function isDbOk() {
    const t = now();
    if (t - at >= ttlMs) {
      try { value = Boolean(runCheck()); } catch { value = false; }
      at = t;
    }
    return value;
  };
}
