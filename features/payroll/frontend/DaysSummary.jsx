import React from 'react';
import { numberToWords } from '../../../src/utils/formatters';
import { daysSummary, daysBoxRows, salaryBoxRows } from './daysSummaryCore.js';

function Box({ title, rows }) {
  return (
    <div className="min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
      <div className="border-b border-[var(--border)] px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">{title}</div>
      <dl className="px-3 py-1">
        {rows.map((r, i) => (
          <React.Fragment key={i}>
          <div className={`flex items-baseline justify-between gap-3 py-1.5 ${r.strong ? 'mt-1 border-t border-[var(--border)]' : ''}`}>
            <dt className={`min-w-0 ${r.strong ? 'font-semibold text-[var(--text)]' : 'text-[var(--text-2)]'} text-[13px]`}>{r.label}</dt>
            <dd className={`shrink-0 text-right tabular-nums ${r.strong ? 'font-semibold' : ''} ${r.big ? 'text-[18px]' : 'text-[13px]'}`}>
              {r.value}
              {r.sub && <div className="text-[11px] font-normal leading-tight text-[var(--text-3)]">{r.sub}</div>}
            </dd>
          </div>
          {r.netPaise !== undefined && <div className="pb-1.5 text-right text-[11px] italic text-[var(--text-2)]">{numberToWords(r.netPaise)}</div>}
          </React.Fragment>
        ))}
      </dl>
    </div>
  );
}

/** Days + Salary boxes (side by side; stacked on phones) for the review page and the payslip. */
export function DaysSummary({ details, item, className = '' }) {
  const leaveDed = (Number(item?.attendance_deduction) || 0) + (Number(item?.half_day_deduction) || 0) || Number(item?.leaveDedPaise) || 0;
  const s = daysSummary(details, leaveDed);
  return (
    <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${className}`} data-testid="days-summary">
      <Box title="Days" rows={daysBoxRows(s)} />
      <Box title="Salary" rows={salaryBoxRows(item, s)} />
    </div>
  );
}
