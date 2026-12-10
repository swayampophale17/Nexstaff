import React from 'react';
import { StatusBadge } from '../../../src/components/Common';
import { formatIndianCurrency } from '../../../src/utils/formatters';

/** Month-by-month deductions of ONE loan (read-only): `repayments` = loan_repayments rows of that loan. */
export function LoanHistoryTable({ repayments }) {
  const rows = [...(repayments || [])].sort((a, b) => String(a.month).localeCompare(String(b.month)) || (a.id || 0) - (b.id || 0));
  if (rows.length === 0) {
    return <p className="text-[13px] text-[var(--text-2)]">No deductions have been applied yet. They are recorded when a payslip is finalized.</p>;
  }
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr className="text-left text-[11px] uppercase text-[var(--text-3)]">
          <th className="py-1.5 font-medium">Payroll month</th>
          <th className="py-1.5 text-right font-medium">Deducted</th>
          <th className="py-1.5 text-right font-medium">Balance after</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id ?? `${r.month}-${r.loan_id}`} className="border-t border-[var(--border)]">
            <td className="py-2">{r.month}</td>
            <td className="py-2 text-right tabular-nums">{formatIndianCurrency(r.deduction_amount ?? r.deductionAmount ?? 0)}</td>
            <td className="py-2 text-right tabular-nums">{formatIndianCurrency(r.balance_after ?? r.balanceAfter ?? 0)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export { StatusBadge };
