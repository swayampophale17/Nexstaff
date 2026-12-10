// Pure helpers shared by AppContext (kept framework-free so they can be unit tested with node).

// Returns Number(v) when it is a finite number (0 is preserved), otherwise the fallback.
export function finiteOr(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// Next employee code (EMP001, EMP002, ...) from the max numeric suffix across ALL employees.
export function nextEmployeeCode(employees) {
  let max = 0;
  for (const e of employees || []) {
    const m = /(\d+)\s*$/.exec(String(e.employee_code ?? e.employeeId ?? ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `EMP${String(max + 1).padStart(3, '0')}`;
}

// 'YYYY-MM' -> 'YYYY-MM-01' (passes full dates through).
export function monthToStartDate(month) {
  if (!month) return undefined;
  return /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : month;
}
