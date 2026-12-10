// "Days" and "Salary" boxes for a payslip / review, built only from the payroll item and its calculation_details.
// Pure functions (no React) so the xlsx export and tests can share them.
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const r2 = (x) => Math.round(x * 100) / 100;
const fmtN = (x) => String(r2(x));
const minus = (x) => (x ? `\u2212${fmtN(x)}` : '0');

/** Rupees with 2 decimals from paise: 2500000 -> "\u20b925,000.00" */
export function rupees2(paise) {
  return `\u20b9${(num(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** d = calculation_details; deductionPaise = attendance + half-day deduction of the item. Returns plain numbers. */
export function daysSummary(d, deductionPaise = 0) {
  d = d || {};
  const half = num(d.halfDays);
  const allowance = num(d.paidLeaveAllowance);
  const carried = num(d.paidLeaveOpening);
  const rate = num(d.dailyRatePaise);
  const deducted = d.deductedDays !== undefined ? num(d.deductedDays) : (rate > 0 ? deductionPaise / rate : 0);
  const base = d.proRata ? num(d.eligibleDays) : (num(d.dayBasisDenominator) || num(d.totalDaysInMonth));
  return {
    monthDays: num(d.totalDaysInMonth) || base,
    present: num(d.presentCount),
    half, halfAsDays: half * 0.5,
    absent: num(d.absentDays) + num(d.leaveDays) + num(d.unpaidLeaveDays) + num(d.customLeaveDays),
    weeklyOff: num(d.weeklyOffDays),
    allowed: allowance - carried, carried,
    paidLeaveUsed: d.paidLeaveUsed !== undefined ? num(d.paidLeaveUsed) : Math.min(num(d.quotaDaysUsed), allowance),
    usedForHalf: num(d.paidLeaveUsedForHalfDays),
    deducted: r2(deducted), paidDays: r2(Math.max(0, base - deducted)), base,
    roundOffPaise: num(d.roundOffPaise),
    dailyRatePaise: rate, deductionPaise: num(deductionPaise)
  };
}

/** Left box. Rows: { label, value, sub?, strong? }; optional rows appear only when non-zero. */
export function daysBoxRows(s) {
  const rows = [
    { label: 'Month days', value: fmtN(s.monthDays) },
    { label: 'Present', value: fmtN(s.present) },
    { label: 'Half days', value: `${fmtN(s.half)} (= ${fmtN(s.halfAsDays)})` },
    { label: 'Absent', value: fmtN(s.absent) },
  ];
  if (s.weeklyOff > 0) rows.push({ label: 'Weekly off', value: fmtN(s.weeklyOff) });
  rows.push({ label: 'Paid leave', value: minus(s.paidLeaveUsed), sub: `of ${fmtN(s.allowed)} allowed` });
  if (s.usedForHalf > 0) rows.push({ label: 'Used for half days', value: minus(s.usedForHalf) });
  if (s.carried > 0) rows.push({ label: 'Carried forward', value: fmtN(s.carried) });
  rows.push({ label: 'Paid days', value: fmtN(s.paidDays), strong: true });
  return rows;
}

/** Right box from the payroll item (paise fields). Every deduction row is hidden when it is zero. */
/** Whole rupees, no decimals: 903200 -> "₹9,032" */
export function rupees0(paise) {
  return `₹${(num(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function salaryBoxRows(item, s) {
  const it = item || {};
  const half = num(it.half_day_deduction);
  const att = it.attendance_deduction !== undefined ? num(it.attendance_deduction) : Math.max(0, num(it.leaveDedPaise) - half);
  const loan = it.loan_deduction !== undefined ? num(it.loan_deduction) : num(it.loanDedPaise);
  const other = num(it.total_statutory_deduction) + num(it.other_deductions);
  const overtime = num(it.overtime_pay);
  const monthly = num(it.salary_snapshot) || num(it.grossPaise);
  const net = it.netPaise ?? num(it.net_salary);
  const total = it.total_deduction !== undefined ? num(it.total_deduction) : att + half + loan + other;
  const rows = [
    { label: 'Monthly', value: rupees2(monthly) },
    { label: 'Daily rate', value: rupees2(s.dailyRatePaise) },
  ];
  if (att > 0) rows.push({ label: 'Absent deduction', value: `−${rupees2(att)}` });
  if (half > 0) rows.push({ label: 'Half-day deduction', value: `−${rupees2(half)}` });
  if (loan > 0) rows.push({ label: 'Loan', value: `−${rupees2(loan)}` });
  if (other > 0) rows.push({ label: 'Other deductions', value: `−${rupees2(other)}` });
  if (overtime > 0) rows.push({ label: 'Overtime pay', value: `+${rupees2(overtime)}` });
  if (total > 0) rows.push({ label: 'Total deductions', value: `−${rupees2(total)}`, strong: true });
  // Round off = shown (whole-rupee) net minus the exact figure; derived from the item so slips generated before rounding show it too
  const exact = Math.max(0, (num(it.gross_salary) || num(it.grossPaise) || monthly) - total) + overtime;
  const ro = Math.floor((num(net) + 50) / 100) * 100 - Math.round(exact);
  if (ro) rows.push({ label: 'Round off', value: `${ro < 0 ? '−' : '+'}${rupees2(Math.abs(ro))}` });
  rows.push({ label: 'Net pay', value: rupees0(Math.floor((num(net) + 50) / 100) * 100), strong: true, big: true, netPaise: net });
  return rows;
}
