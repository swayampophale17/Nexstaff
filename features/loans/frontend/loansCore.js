/**
 * Loans helpers used by the frontend.
 */

export function estimateLoanDuration(originalAmount, monthlyDeduction) {
  const amt = Number(originalAmount) || 0;
  const ded = Number(monthlyDeduction) || 0;
  if (amt <= 0 || ded <= 0) return 0;
  return Math.ceil(amt / ded);
}
