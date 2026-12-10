import React from 'react';
import { PrintPreview } from '../../../src/components/PrintPreview';
import { DaysSummary } from './DaysSummary';

function Meta({ label, value, wrap }) {
  return (
    <div className="min-w-0">
      <div className={`text-[11px] tracking-wide text-[var(--text-3)] ${wrap ? 'whitespace-nowrap' : 'uppercase'}`}>{label}</div>
      <div className="truncate text-[13px] font-medium text-[var(--text)]">{value ?? '—'}</div>
    </div>
  );
}

export function PayslipModal({ item, companyName, monthLabel, onClose }) {
  const d = item?.calcDetails || {};
  return (
    <PrintPreview
      isOpen={Boolean(item)}
      onClose={onClose}
      title={`Salary Slip - ${item?.empName || ''}`}
      fileName={`${item?.empName || 'Employee'}_${monthLabel || ''}_payslip`}
    >
      {item && (
        <div className="text-[var(--text)]">
          <div className="mb-4 border-b border-[var(--border)] pb-3 text-center">
            <div className="text-lg font-semibold">{companyName}</div>
            <div className="text-[13px] text-[var(--text-2)]">Payslip for {monthLabel}</div>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <Meta label="Employee" value={item.empName} />
            <Meta label="Employee ID" value={item.empCode} />
            <Meta label="Working days" value={d.workingDaysInWindow ?? item.working_days} />
            <Meta label="Absent / unpaid / half" wrap value={`${d.absentDays ?? 0} / ${d.unpaidLeaveDays ?? 0} / ${d.halfDays ?? 0}`} />
          </div>
          <DaysSummary details={d} item={item} />
          {(d.proRata || (d.missingDays || 0) > 0 || (d.warnings || []).length > 0) && (
            <div className="mt-3 space-y-1 text-[12px] text-[var(--warning)]">
              {d.proRata && <div>Pro-rata period: {d.windowStart} to {d.windowEnd} ({d.eligibleDays}/{d.dayBasisDenominator} days)</div>}
              {(d.missingDays || 0) > 0 && <div>{d.missingDays} day(s) had no attendance record (counted Absent): {(d.missingDates || []).join(', ')}</div>}
              {(d.warnings || []).filter((w) => !w.includes('no attendance record')).map((w, i) => <div key={i}>{w}</div>)}
            </div>
          )}
          {item.paid_at && (
            <div className="mt-3 text-[12px] text-[var(--text-2)]">
              Paid on {String(item.paid_at).slice(0, 10)}{item.payment_mode ? ` by ${item.payment_mode}` : ''}{item.payment_note ? ` (${item.payment_note})` : ''}
            </div>
          )}
          <div className="mt-3 text-[11px] text-[var(--text-3)]">Formula: {d.formula || 'Daily rate based'}. This is a computer-generated payslip.</div>
        </div>
      )}
    </PrintPreview>
  );
}
