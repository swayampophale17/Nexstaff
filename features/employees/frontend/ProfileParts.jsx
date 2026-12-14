import React from 'react';
import { Card, Button, Badge, StatusBadge, EmptyState, ProgressBar, DataTable } from '../../../src/components/Common';
import { plural } from '../../../src/utils/plural.js';
import { Calculator, Plus, Banknote, Wallet } from 'lucide-react';
import { formatIndianCurrency, formatMonthLabel, formatDate } from '../../../src/utils/formatters';
import { EmployeeMonthCalendar } from '../../attendance/frontend/EmployeeCalendar';
import { LoanHistoryTable } from '../../loans/frontend/LoanHistoryTable';
import { LoanActions } from '../../loans/frontend/LoanActions';

export function DefList({ items }) {
  return (
    <dl className="divide-y divide-[var(--border)]">
      {items.filter(Boolean).map(([label, value, cls]) => (
        <div key={label} className="flex items-center justify-between gap-4 py-2.5 text-sm">
          <dt className="text-[var(--text-2)]">{label}</dt>
          <dd className={`min-w-0 text-right font-medium tabular-nums text-[var(--text)] ${cls || ''}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const NEG = 'text-[var(--warning)]';
const DANGER = 'text-[var(--danger)]';
const money = formatIndianCurrency;

function Stat({ label, value, sub }) {
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
      <div className="truncate text-xs text-[var(--text-3)]" title={label}>{label}</div>
      <div className="mt-0.5 truncate text-base font-semibold tabular-nums text-[var(--text)]">{value}</div>
      {sub && <div className="truncate text-xs text-[var(--text-3)]">{sub}</div>}
    </div>
  );
}

function Warnings({ list }) {
  if (!list.length) return null;
  return (
    <div className="mt-3 space-y-1 rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-[13px] text-[var(--text)]">
      {list.map((w, i) => <p key={i}>{typeof w === 'string' ? w : JSON.stringify(w)}</p>)}
    </div>
  );
}

function NoPayroll() {
  return <EmptyState icon={Wallet} title="No payroll generated" description="Payroll has not been run for this month." />;
}

export function OverviewTab({ hasLoans = true, hasPayroll = true, hasLeave = true, employee, empCode, joiningDate, relievingDate, activeLoan, totalLoanOutstandingPaise, onAddLoan,
  payrollItem, payrollStatus, payrollWarnings, onViewCalc, attendance, formattedMonthLabel, selectedMonth }) {
  const { presentDays, halfDays, leaveDays, absentDays, workingDays, dash } = attendance;
  const l = activeLoan;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-6 lg:col-span-1">
        <Card title="Employee details">
          <DefList items={[
            ['Employee code', empCode],
            ['Department', employee.department || '—'],
            ['Designation', employee.designation || '—'],
            ['Phone', employee.phone || '—'],
            ['Joining date', formatDate(joiningDate, { fallback: '—' })],
            relievingDate ? ['Relieving date', formatDate(relievingDate, { fallback: relievingDate })] : null,
            ['Status', <StatusBadge key="s" status={employee.status || 'Active'} size="sm" />],
          ]} />
        </Card>

        {hasLoans && <Card title="Active loan" actions={l && <StatusBadge status={l.status} size="sm" />}>
          {l ? (
            <DefList items={[
              ['Original amount', money(l.original_amount ?? l.originalAmount ?? 0)],
              ['Monthly deduction', money(l.monthly_deduction ?? l.monthlyDeduction ?? 0)],
              ['Amount repaid', money(l.amount_repaid ?? l.amountRepaid ?? 0)],
              ['Outstanding', money(totalLoanOutstandingPaise)],
            ]} />
          ) : (
            <EmptyState icon={Banknote} title="No active loans" description={`${employee.name} has no active loan.`}
              action={<Button size="sm" variant="secondary" icon={Plus} onClick={onAddLoan}>Add loan</Button>} />
          )}
        </Card>}
      </div>

      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card title={`Attendance - ${formattedMonthLabel}`} actions={<Badge tone="primary" size="sm">{workingDays === null || workingDays === undefined ? `${plural(dash(presentDays), 'day')} present` : `${dash(presentDays)} of ${Number(workingDays) === 1 ? '1 day' : `${workingDays} days`} present`}</Badge>}>
          <div className={`grid grid-cols-2 gap-3 ${hasLeave ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
            <Stat label="Present" value={dash(presentDays)} />
            <Stat label="Half days" value={dash(halfDays)} />
            {hasLeave && <Stat label="Leaves" value={dash(leaveDays)} />}
            <Stat label="Absent" value={dash(absentDays)} />
          </div>
        </Card>

        {hasPayroll && <Card
          title={`Payroll breakdown - ${formattedMonthLabel}`}
          actions={<Button size="sm" variant="secondary" icon={Calculator} disabled={!payrollItem} onClick={onViewCalc}>View calculation</Button>}
        >
          {payrollItem ? (
            <>
              <DefList items={[
                ['Gross monthly salary', money(payrollItem.grossSalary)],
                ['Attendance & leave deductions', `-${money(payrollItem.attendanceDeduction + payrollItem.halfDayDeduction)}`, NEG],
                hasLoans ? ['Loan repayment deduction', `-${money(payrollItem.loanDeduction)}`, DANGER] : null,
                [`Net payable${payrollStatus ? ` (${payrollStatus})` : ''}`, money(payrollItem.netSalary), 'font-semibold'],
              ]} />
              <Warnings list={payrollWarnings} />
            </>
          ) : <NoPayroll />}
        </Card>}
      </div>
    </div>
  );
}

export function SalaryTab({ payrollItem, baseSalaryPaise, config, dailyRatePaise, formattedMonthLabel, selectedMonth, onViewCalc, salaryHistory }) {
  const history = salaryHistory || [];
  const todayIso = new Date().toISOString().slice(0, 10);
  // Newest effective date first; each entry carries the previous salary to show the change
  const asc = [...history].sort((a, b) => String(a.effective_date).localeCompare(String(b.effective_date)) || (a.id ?? 0) - (b.id ?? 0));
  const timeline = asc.map((r, i) => ({ ...r, prev: i === 0 ? null : (asc[i - 1].monthly_salary ?? 0) })).reverse();
  const currentRev = timeline.find((r) => r.effective_date <= todayIso) || null;
  return (
    <div className="space-y-6">
      <Card
        title="Salary structure"
        actions={<Button size="sm" icon={Calculator} disabled={!payrollItem} onClick={onViewCalc}>View calculation</Button>}
      >
        <p className="mb-4 text-[13px] text-[var(--text-2)]">Calculation method and itemized breakdown for {formattedMonthLabel}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Monthly base salary" value={money(baseSalaryPaise)} />
          <Stat label="Daily rate method" value={config.dailySalaryMethod || 'Fixed 30 Days'} sub="Fixed when payroll is generated" />
          <Stat label="Daily rate" value={dailyRatePaise !== null ? `${money(dailyRatePaise)} / day` : '—'} />
          <Stat label="Net payable" value={payrollItem ? money(payrollItem.netSalary) : '—'} />
        </div>

        <h4 className="mb-1 mt-6 text-sm font-semibold text-[var(--text)]">Itemized deductions ({formatMonthLabel(selectedMonth)})</h4>
        {payrollItem ? (
          <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
            <DefList items={[
              ['Gross monthly salary', money(payrollItem.grossSalary)],
              ['Absence / unpaid leave', `-${money(payrollItem.attendanceDeduction)}`, NEG],
              ['Half-day deduction', `-${money(payrollItem.halfDayDeduction)}`, NEG],
            ]} />
            <DefList items={[
              ['Loan repayment', `-${money(payrollItem.loanDeduction)}`, DANGER],
              ['Total deductions', `-${money(payrollItem.totalDeductions)}`],
              ['Total net payable', money(payrollItem.netSalary), 'font-semibold'],
            ]} />
          </div>
        ) : <NoPayroll />}
      </Card>

      <Card title="Salary revision history" padded={false}>
        <p className="px-5 pt-4 text-[13px] text-[var(--text-2)]">Base salary updates with effective dates (past payroll is preserved).</p>
        {salaryHistory === null && <p className="px-5 py-6 text-center text-sm text-[var(--text-2)]">Loading salary revisions...</p>}
        {salaryHistory !== null && history.length === 0 && <EmptyState title="No salary revisions recorded" />}
        {history.length > 0 && (
          <ol className="relative mx-5 mb-4 mt-3 border-l border-[var(--border-strong)]">
            {timeline.map((rev, idx) => {
              const isFuture = rev.effective_date > todayIso;
              const isCurrent = rev === currentRev;
              const delta = rev.prev === null ? null : (rev.monthly_salary ?? 0) - rev.prev;
              return (
                <li key={rev.id ?? idx} className="relative pb-5 pl-5 last:pb-1">
                  <span className={`absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full ${isCurrent ? 'bg-[var(--primary)]' : 'bg-[var(--border-strong)]'}`} />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-[var(--text)]">
                      {rev.effective_date || '—'}
                      {isCurrent && <Badge tone="primary" size="sm">Current</Badge>}
                      {isFuture && <Badge tone="info" size="sm">Scheduled</Badge>}
                    </div>
                    <span className="text-sm font-semibold tabular-nums text-[var(--text)]">{money(rev.monthly_salary ?? 0)}</span>
                  </div>
                  <div className="text-xs text-[var(--text-3)]">
                    {delta === null ? 'Initial base salary' : `${delta >= 0 ? 'Increase' : 'Decrease'} of ${money(Math.abs(delta))}`}
                    {rev.notes && delta !== null ? ` · ${rev.notes}` : ''}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </div>
  );
}

export function AttendanceTab({ attendance, formattedMonthLabel, selectedMonth, employeeId, isAdmin, onChanged }) {
  const { presentDays, dash } = attendance;
  return (
    <Card title="Attendance calendar" actions={<Badge tone="primary" size="sm">{plural(dash(presentDays), 'day')} present</Badge>}>
      <div>
        <EmployeeMonthCalendar month={selectedMonth} employeeId={employeeId} isAdmin={isAdmin} onChanged={onChanged} />
      </div>
    </Card>
  );
}

export function LoansTab({ employee, empLoans, empRepayments, onAddLoan }) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-[var(--text-2)]">Loan records and repayment history for {employee.name}</p>
        <Button icon={Plus} onClick={onAddLoan}>Add loan</Button>
      </div>

      {empLoans.length > 0 ? empLoans.map(loan => {
        const orig = loan.original_amount ?? loan.originalAmount ?? 0;
        const repaid = loan.amount_repaid ?? loan.amountRepaid ?? 0;
        const out = Math.max(0, orig - repaid);
        const pct = orig ? Math.min(100, Math.round((repaid / orig) * 100)) : 100;
        const ded = loan.monthly_deduction ?? loan.monthlyDeduction ?? 0;
        const remainingMonths = ded > 0 ? Math.ceil(out / ded) : 0;
        return (
          <Card key={loan.id} title={`Loan ${loan.loan_number}`} actions={<span className="flex flex-wrap items-center justify-end gap-2"><LoanActions loan={loan} /><StatusBadge status={loan.status || 'Active'} size="sm" /></span>}>
            <p className="-mt-1 mb-4 text-[13px] text-[var(--text-3)]">Started {loan.start_date || '—'}{loan.notes ? ` · ${loan.notes}` : ''}</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Original loan" value={money(orig)} />
              <Stat label="Repaid" value={money(repaid)} />
              <Stat label="Outstanding" value={money(out)} />
              <Stat label="Monthly deduction" value={money(ded)} />
            </div>
            <div className="mt-4">
              <div className="mb-1 flex justify-between text-[13px] text-[var(--text-2)]">
                <span>Repayment progress ({pct}%)</span>
                <span>~{remainingMonths} months remaining</span>
              </div>
              <ProgressBar value={pct} tone={pct >= 100 ? 'success' : 'primary'} />
            </div>
            <div className="mt-4">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">Deductions month by month</div>
              <LoanHistoryTable repayments={empRepayments.filter((r) => r.loan_id === loan.id)} />
            </div>
          </Card>
        );
      }) : (
        <Card><EmptyState icon={Banknote} title="No loan records" description="This employee has no loans yet." /></Card>
      )}

    </div>
  );
}

export function PayrollTab({ payrollItem, payrollStatus, selectedMonth, onViewCalc }) {
  const rows = payrollItem ? [{ ...payrollItem, month: selectedMonth, status: payrollStatus }] : [];
  const neg = (k) => (r) => <span className={k === 'loanDeduction' ? DANGER : NEG}>-{money(r[k])}</span>;
  const columns = [
    { key: 'month', header: 'Month', sortable: true },
    { key: 'grossSalary', header: 'Gross', numeric: true, render: (r) => money(r.grossSalary), csv: (r) => r.grossSalary / 100 },
    { key: 'attendanceDeduction', header: 'Attendance ded.', numeric: true, render: neg('attendanceDeduction'), csv: (r) => r.attendanceDeduction / 100 },
    { key: 'halfDayDeduction', header: 'Half-day ded.', numeric: true, render: neg('halfDayDeduction'), csv: (r) => r.halfDayDeduction / 100 },
    { key: 'loanDeduction', header: 'Loan ded.', numeric: true, render: neg('loanDeduction'), csv: (r) => r.loanDeduction / 100 },
    { key: 'netSalary', header: 'Net salary', numeric: true, render: (r) => <span className="font-semibold">{money(r.netSalary)}</span>, csv: (r) => r.netSalary / 100 },
    { key: 'status', header: 'Status', render: (r) => (r.status ? <StatusBadge status={r.status} size="sm" /> : '—') },
  ];
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-[var(--text-2)]">Showing the selected month. Use the month selector to view others. Click a row for the calculation.</p>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey="month"
        onRowClick={onViewCalc}
        emptyTitle={`No payroll generated for ${formatMonthLabel(selectedMonth)}`}
        emptyDescription="Run payroll for this month to see the breakdown here."
      />
    </div>
  );
}
