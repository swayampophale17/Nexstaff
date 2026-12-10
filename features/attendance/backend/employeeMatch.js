import { all } from '../../../server/db.js';

/**
 * Tolerant employee-code matching. A device PIN "30" maps to code "EMP030", but the employee row may have been
 * created as "EMP30", " emp030 " or "emp030" (typed by hand). Codes are compared by a normalized key:
 *   - trimmed, whitespace removed, upper-cased
 *   - "EMP" + digits / digits only -> the integer value ("EMP030", "EMP30", "030", "30" all give "N30")
 * An exact match always wins over a normalized one.
 */
export function codeKey(code) {
  const t = String(code ?? '').replace(/\s+/g, '').toUpperCase();
  if (!t) return '';
  const m = /^(?:EMP)?0*(\d+)$/.exec(t);
  return m ? `N${Number(m[1])}` : t;
}

/** Lazy resolver over the current employees table: resolve(code) -> { id, code } | null. */
export function makeEmployeeResolver() {
  let exact = null;
  let byKey = null;
  const load = () => {
    exact = new Map();
    byKey = new Map();
    for (const e of all(`SELECT id, employee_code FROM employees ORDER BY id ASC`)) {
      const entry = { id: e.id, code: e.employee_code };
      if (!exact.has(e.employee_code)) exact.set(e.employee_code, entry);
      const k = codeKey(e.employee_code);
      if (k && !byKey.has(k)) byKey.set(k, entry);
    }
  };
  return {
    resolve(code) {
      if (!exact) load();
      const raw = String(code ?? '');
      if (!raw.trim()) return null;
      return exact.get(raw) || byKey.get(codeKey(raw)) || null;
    },
    reset() { exact = null; byKey = null; }
  };
}
