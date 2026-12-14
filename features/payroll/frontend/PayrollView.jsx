import React, { useState, useEffect, useMemo } from 'react';
import { useScrollReset } from '../../../src/hooks/useScrollReset';
import { useApp } from '../../../src/AppContext';
import { Card, PageHeader, toast, Button, Badge, StatusBadge, KpiCard, DataTable, EmptyState, Modal, Select, Input, Textarea } from '../../../src/components/Common';
import { Lock, Eye, Undo2, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp, FileText, Download, Wallet, Users, CalendarOff, HandCoins, Hourglass, Play, FileSpreadsheet } from 'lucide-react';
import { formatIndianCurrency, formatDate } from '../../../src/utils/formatters';
import { plural } from '../../../src/utils/plural';
import { PayslipModal } from './Payslip';
import { ReviewEmployee } from './ReviewEmployee';
import { SheetModal, downloadXlsx } from './SheetExport';
import { useLicense } from '../../../src/hooks/useLicense';
import { apiRequest } from '../../../src/config/api';

const todayStr = () => {
  const d = new Date();
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const n = (v) => Number(v) || 0;

function parseDetails(item) {
  try {
    return typeof item.calculation_details === 'string' ? JSON.parse(item.calculation_details) : (item.calculation_details || {});
  } catch {
    return {};
  }
}

export function PayrollView() {
  const { currentPayroll, currentPayrollItems, generatePayrollRun, finalizePayrollRun, employees, selectedMonth, setSelectedMonth, config, refreshAllData, payrollReviewCode, setPayrollReviewCode, payrollReviewOrigin, setPayrollReviewOrigin, setProfileRestore, setSelectedEmployeeId, setActiveView } = useApp();
  const { blocked: licenseBlocked, hasFeature } = useLicense();
  const hasLoans = hasFeature('loans');
  const hasPayslips = hasFeature('payslips');
  const [origin] = useState(() => payrollReviewOrigin || null); // set when the review was opened from an employee profile

  const [selectedItem, setSelectedItem] = useState(null);
  const [isFinalizeModalOpen, setIsFinalizeModalOpen] = useState(false);
  const [reviewedMissing, setReviewedMissing] = useState(false);
  const [warnOpen, setWarnOpen] = useState(false);
  const [reviewKey, setReviewKey] = useState(() => payrollReviewCode || null); // may be preset by the employee profile
  useScrollReset(reviewKey ? `payroll:review:${reviewKey}` : 'payroll:list');
  const [payTarget, setPayTarget] = useState(null);
  const [payForm, setPayForm] = useState({ paid_at: todayStr(), payment_mode: 'Bank', payment_note: '' });
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [genBusy, setGenBusy] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const isLocked = currentPayroll?.status === 'Finalized' || currentPayroll?.status === 'Locked';

  const warnings = currentPayroll?.warnings || null;
  const missingEmployees = warnings?.employees || [];
  const hasMissingWarnings = missingEmployees.length > 0;
  const runNotes = warnings?.notes || [];
  const skippedSetup = warnings?.skippedEmployees || [];
  const missingPunchEmployees = warnings?.missingPunchEmployees || [];
  const hasMissingPunch = missingPunchEmployees.length > 0;

  useEffect(() => {
    if (payrollReviewCode && setPayrollReviewCode) setPayrollReviewCode(null);
    if (payrollReviewOrigin && setPayrollReviewOrigin) setPayrollReviewOrigin(null);
  }, [payrollReviewCode, setPayrollReviewCode, payrollReviewOrigin, setPayrollReviewOrigin]);

  useEffect(() => {
    setReviewedMissing(false);
  }, [currentPayroll?.id, currentPayroll?.warnings?.generatedAt]);

  const itemsList = useMemo(() => currentPayrollItems || [], [currentPayrollItems]);

  const rows = useMemo(() => itemsList.map((item) => {
    const emp = (employees || []).find((e) => e.employeeId === item.employeeId || e.employee_code === item.employeeId || e.id === item.employee_id || e.id === item.employeeId);
    const empName = emp ? emp.name : (item.employeeName || item.employee_code || item.employeeId || 'Employee');
    const empCode = item.employee_code || item.employeeId || (emp ? emp.employeeId : 'EMP');
    const grossPaise = n(item.gross_salary || item.grossSalary);
    const leaveDedPaise = n(item.attendance_deduction || item.attendanceDeduction) + n(item.half_day_deduction || item.halfDayDeduction);
    const loanDedPaise = n(item.loan_deduction || item.loanDeduction);
    const netPaise = n(item.net_salary || item.netSalary) || Math.max(0, grossPaise - leaveDedPaise - loanDedPaise);
    const calcDetails = parseDetails(item);
    const workingDays = n(calcDetails.workingDaysInWindow ?? item.working_days ?? item.workingDays);
    const absentDays = n(calcDetails.absentDays ?? item.absent_days) + n(calcDetails.unpaidLeaveDays);
    const presentRaw = item.present_days ?? item.presentDays;
    const presentDays = presentRaw !== undefined && presentRaw !== null ? n(presentRaw) : Math.max(0, workingDays - absentDays);
    return { ...item, key: item.id || empCode, empName, empCode, grossPaise, leaveDedPaise, loanDedPaise, netPaise, calcDetails, workingDays, presentDays, absentDays };
  }), [itemsList, employees]);

  const paidCount = rows.filter((r) => r.paid_at).length;
  const finalizedCount = rows.filter((r) => r.status === 'Finalized').length;
  const draftCount = rows.length - finalizedCount;

  // Every active non-owner employee for the month, with or without a generated payslip
  const dashRows = useMemo(() => {
    const byEmp = new Map(rows.map((r) => [r.employee_id, r]));
    const used = new Set();
    const out = [];
    for (const e of (employees || [])) {
      if (e.employee_type === 'Owner') continue;
      const it = byEmp.get(e.id);
      if (!it && (e.status || 'Active') !== 'Active') continue;
      if (it) used.add(it.key);
      const needsSetup = e.needs_setup === 1 || !(n(e.current_salary) > 0);
      const state = it ? (it.paid_at ? 'Paid' : it.status === 'Finalized' ? 'Finalized' : 'Draft') : (needsSetup ? 'Needs setup' : 'Not generated');
      out.push({ ...(it || {}), key: `e-${e.id}`, empDbId: e.id, empName: e.name, empCode: e.employee_code, hasItem: Boolean(it), state,
        salaryPaise: n(e.current_salary), grossPaise: it?.grossPaise ?? 0, leaveDedPaise: it?.leaveDedPaise ?? 0, loanDedPaise: it?.loanDedPaise ?? 0, netPaise: it?.netPaise ?? 0,
        presentCount: it ? n(it.calcDetails.presentCount ?? it.presentDays) : null, halfCount: it ? n(it.calcDetails.halfDays ?? it.half_days) : null, absentCount: it ? it.absentDays : null,
        leaveCount: it ? n(it.leave_days) : null });
    }
    for (const r of rows) {
      if (used.has(r.key) || out.some((o) => o.empCode === r.empCode)) continue;
      out.push({ ...r, empDbId: r.employee_id, hasItem: true, state: r.paid_at ? 'Paid' : r.status === 'Finalized' ? 'Finalized' : 'Draft', salaryPaise: n(r.salary_snapshot),
        presentCount: n(r.calcDetails.presentCount ?? r.presentDays), halfCount: n(r.calcDetails.halfDays ?? r.half_days), absentCount: r.absentDays, leaveCount: n(r.leave_days) });
    }
    return out.sort((x, y) => String(x.empCode).localeCompare(String(y.empCode), undefined, { numeric: true }));
  }, [rows, employees]);
  const STATES = ['Not generated', 'Draft', 'Finalized', 'Paid', 'Needs setup'];
  const stateCounts = useMemo(() => Object.fromEntries(['Not generated', 'Draft', 'Finalized', 'Paid', 'Needs setup'].map((st) => [st, dashRows.filter((r) => r.state === st).length])), [dashRows]);
  const shownRows = statusFilter === 'All' ? dashRows : dashRows.filter((r) => r.state === statusFilter);
  const payableCount = dashRows.length - stateCounts['Needs setup'];
  const paidPaise = rows.reduce((acc, r) => acc + (r.paid_at ? r.netPaise : 0), 0);
  const pendingPaise = rows.reduce((acc, r) => acc + (r.paid_at ? 0 : r.netPaise), 0);

  const generateOne = async (r) => {
    setGenBusy(r.empDbId);
    try {
      await apiRequest(`/payroll/${selectedMonth}/employees/${r.empDbId}/generate`, 'POST');
      await refreshAllData();
    } catch (e) {
      toast(e?.message || 'Could not generate payroll for this employee.', 'error');
    } finally {
      setGenBusy(null);
    }
  };
  // keyed by employee code: payslip ids change when payroll is recalculated while the review page is open
  const reviewRow = reviewKey ? rows.find((r) => r.empCode === reviewKey) : null;

  const openPay = (r) => {
    setPayForm({ paid_at: todayStr(), payment_mode: 'Bank', payment_note: '' });
    setPayError('');
    setPayTarget(r);
  };
  const submitPay = async () => {
    setPayBusy(true); setPayError('');
    try {
      await apiRequest(`/payroll/${currentPayroll.id}/items/${payTarget.id}/mark-paid`, 'POST', payForm);
      setPayTarget(null);
      await refreshAllData();
    } catch (e) {
      setPayError(e?.message || 'Could not mark as paid.');
    } finally {
      setPayBusy(false);
    }
  };
  const unmarkPaid = async (r) => {
    try {
      await apiRequest(`/payroll/${currentPayroll.id}/items/${r.id}/unmark-paid`, 'POST');
      await refreshAllData();
    } catch (e) {
      window.alert(e?.message || 'Could not unmark.');
    }
  };

  const totals = useMemo(() => rows.reduce((a, r) => ({
    gross: a.gross + r.grossPaise, leave: a.leave + r.leaveDedPaise, loan: a.loan + r.loanDedPaise, net: a.net + r.netPaise,
  }), { gross: 0, leave: 0, loan: 0, net: 0 }), [rows]);

  const monthLabel = new Date(`${selectedMonth}-01`).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  const fmt = formatIndianCurrency;
  const money = (v, sign) => (v > 0 && sign ? `-${fmt(v)}` : fmt(v));

  const STATE_TONE = { 'Not generated': 'neutral', Draft: 'warning', Finalized: 'info', Paid: 'success', 'Needs setup': 'danger' };
  const columns = [
    {
      key: 'empName', header: 'Employee', sortable: true,
      render: (r) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-[var(--text)]">{r.empName}</div>
          <div className="font-mono text-[11px] text-[var(--text-3)]">{r.empCode}</div>
        </div>
      ),
      csv: (r) => `${r.empName} (${r.empCode})`,
    },
    { key: 'salaryPaise', header: 'Base salary', numeric: true, sortable: true, render: (r) => (r.salaryPaise > 0 ? fmt(r.salaryPaise) : '-'), csv: (r) => r.salaryPaise / 100 },
    { key: 'presentCount', header: 'P / H / A', numeric: true, sortable: true, render: (r) => (r.presentCount === null ? '-' : `${r.presentCount} / ${r.halfCount} / ${r.absentCount}`), csv: (r) => (r.presentCount === null ? '' : `${r.presentCount}/${r.halfCount}/${r.absentCount}`) },
    { key: 'grossPaise', header: 'Gross', numeric: true, sortable: true, render: (r) => (r.hasItem ? fmt(r.grossPaise) : '-'), csv: (r) => r.grossPaise / 100 },
    { key: 'leaveDedPaise', header: 'Deductions', numeric: true, sortable: true, render: (r) => (r.hasItem ? <span className={r.leaveDedPaise > 0 ? 'text-[var(--warning)]' : 'text-[var(--text-3)]'}>{money(r.leaveDedPaise, true)}</span> : '-'), csv: (r) => r.leaveDedPaise / 100 },
    { key: 'loanDedPaise', header: 'Loan', numeric: true, sortable: true, render: (r) => (r.hasItem ? <span className={r.loanDedPaise > 0 ? 'text-[var(--danger)]' : 'text-[var(--text-3)]'}>{money(r.loanDedPaise, true)}</span> : '-'), csv: (r) => r.loanDedPaise / 100 },
    { key: 'netPaise', header: 'Net pay', numeric: true, sortable: true, render: (r) => (r.hasItem ? <span className="font-semibold text-[var(--text)]">{fmt(r.netPaise)}</span> : '-'), csv: (r) => r.netPaise / 100 },
    {
      key: 'state', header: 'Status', sortable: true,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={STATE_TONE[r.state]} dot>{r.state}</Badge>
          {r.state === 'Paid' && <span className="text-[11px] text-[var(--text-3)]">{formatDate(String(r.paid_at).slice(0, 10))}{r.payment_mode ? ` - ${r.payment_mode}` : ''}</span>}
        </span>
      ),
      csv: (r) => r.state,
    },
    {
      key: 'actions', header: 'Actions', align: 'right',
      render: (r) => (
        <span className="flex flex-wrap items-center justify-end gap-1">
          {!r.hasItem && r.state === 'Not generated' && (
            <Button size="sm" variant="secondary" icon={Play} disabled={isLocked} loading={genBusy === r.empDbId} title={isLocked ? 'This month is finalized' : undefined} onClick={(e) => { e.stopPropagation(); generateOne(r); }}>Generate</Button>
          )}
          {!r.hasItem && r.state === 'Needs setup' && <span className="text-[12px] text-[var(--text-3)]">Set salary first</span>}
          {r.hasItem && <Button size="sm" variant="ghost" icon={Eye} onClick={(e) => { e.stopPropagation(); setReviewKey(r.empCode); }}>Review</Button>}
          {hasPayslips && r.hasItem && r.status === 'Finalized' && <Button size="sm" variant="ghost" icon={FileText} onClick={(e) => { e.stopPropagation(); setSelectedItem(r); }}>Payslip</Button>}
          {r.state === 'Finalized' && <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); openPay(r); }}>Mark paid</Button>}
          {r.state === 'Paid' && <Button size="sm" variant="ghost" icon={Undo2} onClick={(e) => { e.stopPropagation(); unmarkPaid(r); }}>Unmark</Button>}
        </span>
      ),
      csv: () => '',
    },
  ].filter((c) => (c.key !== 'loanDedPaise' || hasLoans));

  const warnCount = missingEmployees.length + runNotes.length + missingPunchEmployees.length;
  const statusLabel = currentPayroll?.status || 'Not generated';
  const ownerCount = (employees || []).filter((e) => (e.status || 'Active') === 'Active' && e.employee_type === 'Owner').length;

  if (reviewRow) {
    return (
      <ReviewEmployee
        row={reviewRow}
        month={selectedMonth}
        monthLabel={monthLabel}
        isLocked={isLocked}
        runStatus={currentPayroll?.status}
        payrollId={currentPayroll?.id}
        companyName={config?.companyName || 'NexStaff'}
        onClose={() => {
          if (origin) { setProfileRestore({ employeeId: origin.employeeId, tab: origin.tab, month: origin.month }); setSelectedEmployeeId(origin.employeeId); setActiveView('employee-profile'); } else setReviewKey(null);
        }}
        breadcrumbs={origin ? [
          { label: 'Employees', onClick: () => setActiveView('employees') },
          { label: origin.name || reviewRow.empName, onClick: () => { setProfileRestore({ employeeId: origin.employeeId, tab: origin.tab, month: origin.month }); setSelectedEmployeeId(origin.employeeId); setActiveView('employee-profile'); } },
          { label: 'Payroll review' },
        ] : undefined}
        onRecalculate={() => generatePayrollRun(selectedMonth)}
        refreshAllData={refreshAllData}
      />
    );
  }

  return (
    <div className="pb-8 animate-fade-in">
      <PageHeader
        title="Payroll"
        subtitle={`Monthly payroll run for ${monthLabel}`}
        actions={(
          <>
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="control h-9 w-40 max-lg:w-52"
              aria-label="Payroll month"
            />
            <StatusBadge status={statusLabel} />
            {!isLocked ? (
              <>
                <Button variant="secondary" icon={FileText} onClick={() => generatePayrollRun(selectedMonth)} title="Calculate payroll for all employees (finalized payslips are kept)">
                  Generate payroll
                </Button>
                <Button icon={Lock} disabled={!currentPayroll || draftCount === 0 || Boolean(warnings?.partial)} title={warnings?.partial ? 'Generate payroll for all employees first' : undefined} onClick={() => setIsFinalizeModalOpen(true)}>Finalize all remaining</Button>
              </>
            ) : (
              <Badge tone="success" dot>Locked {currentPayroll?.finalized_at || currentPayroll?.finalizedAt || ''}</Badge>
            )}
            {hasFeature('export_excel') && <Button variant="secondary" icon={FileSpreadsheet} disabled={dashRows.length === 0 || licenseBlocked} onClick={() => downloadXlsx(`payroll-${selectedMonth}`, dashRows, monthLabel)}>Excel</Button>}
            {hasFeature('export_pdf') && <Button variant="secondary" icon={Download} disabled={dashRows.length === 0} onClick={() => setSheetOpen(true)}>PDF</Button>}
          </>
        )}
      />

      <div className={`mb-3 grid grid-cols-2 gap-3 lg:grid-cols-3 ${hasLoans ? 'xl:grid-cols-6' : 'xl:grid-cols-5'}`}>
        <KpiCard label="Total gross" value={fmt(totals.gross)} icon={Wallet} hint={plural(rows.length, 'payslip')} />
        <KpiCard label="Total deductions" value={fmt(totals.leave)} icon={CalendarOff} hint="Absent, unpaid, half-days" />
        {hasLoans && <KpiCard label="Loan deductions" value={fmt(totals.loan)} icon={HandCoins} hint="Active loans" />}
        <KpiCard label="Net payable" value={fmt(totals.net)} icon={Users} hint={monthLabel} />
        <KpiCard label="Paid" value={fmt(paidPaise)} icon={CheckCircle2} hint={plural(paidCount, 'payslip')} />
        <KpiCard label="Pending" value={fmt(pendingPaise)} icon={Hourglass} hint={plural(rows.length - paidCount, 'payslip')} />
      </div>
      <p className="mb-4 text-[13px] text-[var(--text-2)]" role="status">
        Finalized {finalizedCount} of {payableCount} · Paid {paidCount}
        {stateCounts['Needs setup'] > 0 ? ` · ${stateCounts['Needs setup']} need setup` : ''}
        {ownerCount > 0 ? ' · owners excluded' : ''}
      </p>

      {warnCount > 0 && (
        <div className="mb-4 rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)]">
          <button
            type="button"
            onClick={() => setWarnOpen((o) => !o)}
            aria-expanded={warnOpen}
            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13px] text-[var(--text)]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warning)]" />
            <span className="min-w-0 flex-1">
              {hasMissingWarnings
                ? <><strong>{plural(missingEmployees.length, 'employee')}</strong> {missingEmployees.length === 1 ? 'has' : 'have'} {plural(warnings?.totalMissingDays ?? 0, 'working day')} with no attendance record, counted as Absent.</>
                : hasMissingPunch
                  ? <><strong>{plural(missingPunchEmployees.length, 'employee')}</strong> {missingPunchEmployees.length === 1 ? 'has' : 'have'} {plural(warnings?.totalMissingPunchDays ?? 0, 'day')} with a missing punch.</>
                  : <>{plural(runNotes.length, 'note')} for this run.</>}
            </span>
            <Badge tone="warning">{warnCount}</Badge>
            {warnOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {warnOpen && (
            <div className="space-y-2 border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--text-2)]">
              {runNotes.map((note, i) => <p key={i}>{note}</p>)}
              {skippedSetup.length > 0 && (
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {skippedSetup.map((w) => (
                    <li key={w.employeeId || w.employeeCode}>
                      <span className="font-medium text-[var(--text)]">{w.name}</span>
                      <span className="font-mono text-[var(--text-3)]"> ({w.employeeCode})</span>
                      : skipped, needs setup (salary missing)
                    </li>
                  ))}
                </ul>
              )}
              {hasMissingWarnings && (
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {missingEmployees.map((w) => (
                    <li key={w.employeeId || w.employeeCode}>
                      <span className="font-medium text-[var(--text)]">{w.name}</span>
                      <span className="font-mono text-[var(--text-3)]"> ({w.employeeCode})</span>
                      : {plural(w.missingDays, 'day')} - {(w.missingDates || []).slice(0, 8).join(', ')}{(w.missingDates || []).length > 8 ? ', ...' : ''}
                    </li>
                  ))}
                </ul>
              )}
              {hasMissingPunch && (
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {missingPunchEmployees.map((w) => (
                    <li key={`mp-${w.employeeId || w.employeeCode}`}>
                      <Badge tone="warning" size="sm">Missing punch</Badge>{' '}
                      <span className="font-medium text-[var(--text)]">{w.name}</span>
                      <span className="font-mono text-[var(--text-3)]"> ({w.employeeCode})</span>
                      : {plural(w.missingPunchDays, 'day')} - {(w.missingPunchDates || []).slice(0, 8).join(', ')}{(w.missingPunchDates || []).length > 8 ? ', ...' : ''}
                    </li>
                  ))}
                </ul>
              )}
              {hasMissingWarnings && !isLocked && (
                <p className="text-[12px]">Fix the attendance records and click Recalculate, or confirm you have reviewed them when finalizing.</p>
              )}
            </div>
          )}
        </div>
      )}

      {dashRows.length === 0 ? (
        <Card padded={false}>
          <EmptyState icon={FileText} title="No employees to pay" description="Add active employees (non-owners) to run payroll." />
        </Card>
      ) : (
        <div>
          <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
            {['All', ...STATES].map((st) => (
              <Button key={st} size="sm" variant={statusFilter === st ? 'primary' : 'secondary'} aria-pressed={statusFilter === st} onClick={() => setStatusFilter(st)}>
                {st} {st === 'All' ? dashRows.length : stateCounts[st]}
              </Button>
            ))}
          </div>
          <DataTable
            columns={columns}
            rows={shownRows}
            rowKey="key"
            searchable
            searchPlaceholder="Search employee..."
            memoryKey="payroll:dash"
            onRowClick={(r) => (r.hasItem ? setSelectedItem(r) : null)}
            maxHeight="calc(100vh - 420px)"
            className="!rounded-b-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-b-[var(--radius-lg)] border border-t-0 border-[var(--border)] bg-[var(--surface-2)] px-4 py-2.5 text-[13px] font-semibold tabular-nums text-[var(--text)]">
            <span>Totals ({plural(rows.length, 'payslip')})</span>
            <span className="flex flex-wrap gap-x-6 gap-y-1">
              <span>Gross {fmt(totals.gross)}</span>
              <span className="text-[var(--warning)]">Deductions {money(totals.leave, true)}</span>
              {hasLoans && <span className="text-[var(--danger)]">Loan {money(totals.loan, true)}</span>}
              <span>Net {fmt(totals.net)}</span>
            </span>
          </div>
        </div>
      )}

      <SheetModal isOpen={sheetOpen} onClose={() => setSheetOpen(false)} rows={dashRows} monthLabel={monthLabel} companyName={config?.companyName || 'NexStaff'} />

      {hasPayslips && <PayslipModal item={selectedItem} companyName={config?.companyName || 'NexStaff'} monthLabel={monthLabel} onClose={() => setSelectedItem(null)} />}

      <Modal
        isOpen={Boolean(payTarget)}
        onClose={() => setPayTarget(null)}
        title={`Mark paid - ${payTarget?.empName || ''}`}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setPayTarget(null)}>Cancel</Button>
            <Button loading={payBusy} disabled={!payForm.paid_at} onClick={submitPay}>Mark paid</Button>
          </>
        )}
      >
        <div className="space-y-3 text-[13px]">
          <p className="text-[var(--text-2)]">Net pay <strong className="text-[var(--text)]">{fmt(payTarget?.netPaise || 0)}</strong></p>
          <label className="block"><span className="mb-1 block font-medium">Paid on</span>
            <Input type="date" value={payForm.paid_at} onChange={(e) => setPayForm((f) => ({ ...f, paid_at: e.target.value }))} /></label>
          <label className="block"><span className="mb-1 block font-medium">Mode</span>
            <Select value={payForm.payment_mode} onChange={(e) => setPayForm((f) => ({ ...f, payment_mode: e.target.value }))}>
              <option>Cash</option><option>Bank</option><option>UPI</option><option>Cheque</option>
            </Select></label>
          <label className="block"><span className="mb-1 block font-medium">Reference / note (optional)</span>
            <Textarea rows={2} value={payForm.payment_note} onChange={(e) => setPayForm((f) => ({ ...f, payment_note: e.target.value }))} /></label>
          {payError && <p className="text-[var(--danger)]" role="alert">{payError}</p>}
        </div>
      </Modal>

      <Modal
        isOpen={isFinalizeModalOpen}
        onClose={() => setIsFinalizeModalOpen(false)}
        title={`Finalize all remaining - ${monthLabel}?`}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setIsFinalizeModalOpen(false)}>Cancel</Button>
            <Button
              icon={CheckCircle2}
              disabled={hasMissingWarnings && !reviewedMissing}
              onClick={() => { finalizePayrollRun(); setIsFinalizeModalOpen(false); }}
            >
              Finalize {draftCount} remaining
            </Button>
          </>
        )}
      >
        <div className="space-y-4 text-[13px]">
          <div className="flex items-start gap-3 rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-[var(--text)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
            <p>This finalizes the {draftCount} payslip(s) that are still Draft ({finalizedCount} already finalized stay as they are). {hasLoans ? 'Loan repayments are applied automatically and the run' : 'The run'} is locked for changes.</p>
          </div>
          <dl className="divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] px-3 tabular-nums">
            <div className="flex justify-between py-2"><dt className="text-[var(--text-2)]">Employees included</dt><dd>{rows.length}</dd></div>
            <div className="flex justify-between py-2"><dt className="text-[var(--text-2)]">Gross pool</dt><dd>{fmt(n(currentPayroll?.gross_salary ?? currentPayroll?.grossSalary))}</dd></div>
            <div className="flex justify-between py-2"><dt className="text-[var(--text-2)]">Total deductions{hasLoans ? ' (incl. loans)' : ''}</dt><dd className="text-[var(--warning)]">-{fmt(n(currentPayroll?.total_deductions ?? currentPayroll?.totalDeductions))}</dd></div>
            <div className="flex justify-between py-2 font-semibold"><dt>Net payable</dt><dd>{fmt(n(currentPayroll?.net_salary ?? currentPayroll?.netSalary))}</dd></div>
          </dl>
          {hasMissingWarnings && (
            <label className="flex cursor-pointer items-start gap-2 rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-[var(--text)]">
              <input type="checkbox" checked={reviewedMissing} onChange={(e) => setReviewedMissing(e.target.checked)} className="mt-0.5" />
              <span>I have reviewed missing attendance ({plural(missingEmployees.length, 'employee')}, {plural(warnings?.totalMissingDays ?? 0, 'day')} counted as Absent)</span>
            </label>
          )}
        </div>
      </Modal>
    </div>
  );
}
