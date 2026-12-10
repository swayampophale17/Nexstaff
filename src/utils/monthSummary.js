// Pure helpers for the month-aware Dashboard (no React / DB).

const pad = (v) => String(v).padStart(2, '0');

export function currentMonthStr(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
}

export function monthBounds(month) {
  const [y, m] = String(month).split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${month}-01`, end: `${month}-${pad(last)}` };
}

/** Employees that count in `month`: joined by month end, and still active (or relieved on/after month start). */
export function employeesInMonth(employees, month) {
  const { start, end } = monthBounds(month);
  return (employees || []).filter((e) => {
    const joined = String(e.joining_date || e.joiningDate || '').slice(0, 10);
    if (joined && joined > end) return false;
    const rel = String(e.relieving_date || e.relievingDate || '').slice(0, 10);
    if (rel) return rel >= start;
    return (e.status || 'Active') !== 'Inactive';
  });
}

/** Monthly attendance aggregation over active non-owner employees. */
export function summarizeMonth({ records, employees, month }) {
  const people = employeesInMonth(employees, month);
  const ids = new Set(people.map((e) => e.id));
  let present = 0, half = 0, absent = 0, leave = 0, lateMarks = 0;
  const presentDates = new Set();
  for (const r of records || []) {
    if (!ids.has(r.employee_id) || !String(r.date || '').startsWith(month)) continue;
    if (r.status === 'Present') { present++; presentDates.add(r.date); }
    else if (r.status === 'Half Day') { half++; presentDates.add(r.date); }
    else if (r.status === 'Absent' || r.status === 'Unpaid Leave') absent++;
    else if (r.status === 'Leave' || r.status === 'Paid Leave') leave++;
    if ((Number(r.late_minutes) || 0) > 0) lateMarks++;
  }
  const counted = present + half + absent;
  return {
    headcount: people.length,
    present, half, absent, leave, lateMarks,
    attendancePct: counted > 0 ? Math.round(((present + half * 0.5) / counted) * 100) : 0,
    avgPresentPerDay: presentDates.size > 0 ? Math.round(((present + half) / presentDates.size) * 10) / 10 : 0,
  };
}
