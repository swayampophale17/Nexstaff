import React from 'react';
import { Card, Badge } from '../../../src/components/Common';

const n = (v) => (Math.round(Number(v) * 100) / 100).toString();

/** Leave balance per leave type for the month under review; rows come from the day breakdown so it follows every change. */
export function LeaveBalancePanel({ balances }) {
  if (!Array.isArray(balances) || balances.length === 0) return null;
  return (
    <Card title="Leave balance" className="mb-4">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-[11px] uppercase text-[var(--text-3)]">
              <th className="py-1.5 pr-3 font-semibold">Leave type</th>
              <th className="px-3 text-right font-semibold">Monthly quota</th>
              <th className="px-3 text-right font-semibold">Carried forward</th>
              <th className="px-3 text-right font-semibold">Used this month</th>
              <th className="pl-3 text-right font-semibold">Remaining</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {balances.map((b) => (
              <tr key={b.leaveTypeId ?? b.name} data-testid="leave-balance-row">
                <td className="py-2 pr-3 font-medium text-[var(--text)]">
                  {b.name}{!b.paid && <span className="ml-2"><Badge tone="neutral" size="sm">Unpaid</Badge></span>}
                  {b.pending > 0 && <span className="ml-2"><Badge tone="warning" size="sm">{b.pending} pending</Badge></span>}
                </td>
                <td className="px-3 text-right tabular-nums">{n(b.quota)}</td>
                <td className="px-3 text-right tabular-nums">{n(b.carriedForward)}</td>
                <td className="px-3 text-right tabular-nums">{n(b.used)}</td>
                <td className={`pl-3 text-right font-semibold tabular-nums ${b.overQuotaDays > 0 ? 'text-[var(--danger)]' : ''}`}>
                  {n(b.remaining)}{b.overQuotaDays > 0 ? ` (${n(b.overQuotaDays)} over: unpaid)` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
