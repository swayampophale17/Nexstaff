import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { ArrowLeft, Printer, RefreshCw, AlertTriangle, Lock, Unlock, FileText } from 'lucide-react';
import { Card, toast, PageHeader, Button, Badge, Modal, Textarea, Skeleton } from '../../../src/components/Common';
import { apiRequest } from '../../../src/config/api';
import { useApp } from '../../../src/AppContext';
import { formatIndianCurrency, numberToWords } from '../../../src/utils/formatters';
import { PayslipModal } from './Payslip';
import { PrintPreview } from '../../../src/components/PrintPreview';
import { LeaveBalancePanel } from './LeaveBalancePanel';
import { DaysSummary } from './DaysSummary';
import { EmployeeCalendar, CALENDAR_CSS } from '../../attendance/frontend/EmployeeCalendar';
import { ReviewLoans } from './ReviewLoans';
import { useLicense } from '../../../src/hooks/useLicense';
import { useAttendanceLive } from '../../../src/hooks/attendanceHub';
import { prepareFreshList } from '../../../src/hooks/useScrollReset';
import { patchDayCell, mergeFreshDay } from '../../../src/utils/attendanceLive';

const ADMIN_ROLES = ['Administrator', 'Super Administrator'];

const num = (v) => Number(v) || 0;

function parseDetails(item) {
  try { return typeof item?.calculation_details === 'string' ? JSON.parse(item.calculation_details) : (item?.calculation_details || {}); } catch { return {}; }
}

const COUNT_ORDER = ['Present', 'Half Day', 'Absent', 'Leave', 'Paid Leave', 'Unpaid Leave', 'Holiday', 'Weekly Off'];

/** Print-friendly review: employee and month, attendance summary, days with a deduction or paid-leave use, loans, Days + Salary. */
function ReviewPrintSheet({ row, companyName, monthLabel, days, loans, slipItem, fmt }) {
  const counts = {};
  for (const d of days) { const s = d.effective_status; if (s) counts[s] = (counts[s] || 0) + 1; }
  const shown = COUNT_ORDER.filter((s) => counts[s]).map((s) => `${s} ${counts[s]}`);
  const flagged = days.filter((d) => d.deduction_paise > 0 || d.quota_covered > 0);
  return (
    <div className="text-[13px] text-[var(--text)]">
      <div className="mb-4 border-b border-[var(--border)] pb-3 text-center">
        <div className="text-lg font-semibold">{companyName}</div>
        <div className="text-[13px] text-[var(--text-2)]">Payroll review for {monthLabel}</div>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <div><div className="text-[11px] uppercase text-[var(--text-3)]">Employee</div><div className="font-medium">{row.empName}</div></div>
        <div><div className="text-[11px] uppercase text-[var(--text-3)]">Code</div><div className="font-mono">{row.empCode}</div></div>
        <div><div className="text-[11px] uppercase text-[var(--text-3)]">Month</div><div className="font-medium">{monthLabel}</div></div>
        <div><div className="text-[11px] uppercase text-[var(--text-3)]">Monthly salary</div><div className="font-medium tabular-nums">{fmt(slipItem.grossPaise)}</div></div>
      </div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">Attendance</div>
      <p className="mb-2">{shown.join(' / ') || 'No attendance recorded'}</p>
      {flagged.length > 0 && (
        <table className="mb-4 w-full border-collapse text-[12px]">
          <thead><tr className="text-left text-[11px] uppercase text-[var(--text-3)]"><th className="py-1 pr-3 font-medium">Date</th><th className="py-1 pr-3 font-medium">Status</th><th className="py-1 pr-3 font-medium">Paid leave</th><th className="py-1 text-right font-medium">Deduction</th></tr></thead>
          <tbody>
            {flagged.map((d) => (
              <tr key={d.date} className="border-t border-[var(--border)]">
                <td className="py-1 pr-3">{d.date}</td><td className="py-1 pr-3">{d.effective_status}</td>
                <td className="py-1 pr-3">{d.quota_covered > 0 ? `${d.quota_covered} day` : '-'}</td>
                <td className="py-1 text-right tabular-nums">{d.deduction_paise > 0 ? `-${fmt(d.deduction_paise)}` : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {loans.length > 0 && (
        <>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">Loans</div>
          <table className="mb-4 w-full border-collapse text-[12px]">
            <thead><tr className="text-left text-[11px] uppercase text-[var(--text-3)]"><th className="py-1 pr-3 font-medium">Loan</th><th className="py-1 pr-3 text-right font-medium">Remaining</th><th className="py-1 text-right font-medium">Deducted this month</th></tr></thead>
            <tbody>
              {loans.map((l) => (
                <tr key={l.loanId} className="border-t border-[var(--border)]"><td className="py-1 pr-3 font-mono">{l.loanNumber}</td><td className="py-1 pr-3 text-right tabular-nums">{fmt(l.remainingPaise)}</td><td className="py-1 text-right tabular-nums">{fmt(l.amountPaise)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <DaysSummary details={slipItem.calcDetails} item={slipItem} />
    </div>
  );
}

/** One consolidated page to go through a month with an employee: calendar, loans, salary and the finalize actions. */
export function ReviewEmployee({ row, month, monthLabel, isLocked: runLocked, runStatus, payrollId, companyName, breadcrumbs, onClose, onRecalculate, refreshAllData }) {
  const { user, setActiveView } = useApp() || {};
  const { hasFeature } = useLicense();
  const isAdmin = ADMIN_ROLES.includes(user?.role);
  const itemFinalized = row.status === 'Finalized';
  const isLocked = runLocked || itemFinalized; // days and loans can only change while this employee's payslip is Draft
  const empId = row.employee_id ?? row.employeeId;

  const [data, setData] = useState(null);
  const [itemData, setItemData] = useState(null); // { item, loans, capacityPaise } straight from the server
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [recalcBusy, setRecalcBusy] = useState(false);
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockReason, setUnlockReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [slipOpen, setSlipOpen] = useState(false);
  const [reviewPrintOpen, setReviewPrintOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      setData(await apiRequest(`/payroll/${month}/employee/${encodeURIComponent(empId)}`, 'GET'));
    } catch (e) {
      setError(e?.message || 'Could not load the day breakdown.');
    } finally {
      setLoading(false);
    }
  }, [month, empId]);

  const loadItem = useCallback(async () => {
    if (!payrollId || row.id == null) return;
    try {
      setItemData(await apiRequest(`/payroll/${payrollId}/items/${row.id}`, 'GET'));
    } catch (e) {
      setError(e?.message || 'Could not load the payslip.');
    }
  }, [payrollId, row.id]);

  useEffect(() => { load(); }, [load]);

  // Live punches for this employee and month: patch that one day cell, then quietly merge the server's copy of that day
  useAttendanceLive(month, null, (evt) => {
    if (String(evt.employee_id) !== String(data?.employee?.id ?? empId)) return;
    setData((d) => (d ? { ...d, days: patchDayCell(d.days, evt) } : d));
    apiRequest(`/payroll/${month}/employee/${encodeURIComponent(empId)}`, 'GET')
      .then((r) => setData((d) => (d && r ? { ...d, days: mergeFreshDay(d.days, r.days, evt.date) } : d)))
      .catch(() => {});
  }, () => { apiRequest(`/payroll/${month}/employee/${encodeURIComponent(empId)}`, 'GET').then((r) => { if (r) setData(r); }).catch(() => {}); });
  useEffect(() => { loadItem(); }, [loadItem, row.status]);
  useEffect(() => {
    if (!hasFeature('leave')) { setLeaveTypes([]); return; }
    apiRequest('/configurations/leave-types', 'GET').then((r) => setLeaveTypes(Array.isArray(r) ? r : [])).catch(() => setLeaveTypes([]));
  }, [hasFeature('leave')]);

  const days = useMemo(() => data?.days || [], [data]);
  const fmt = formatIndianCurrency;

  // Salary figures: the freshly fetched item, else the row from the payroll list
  const src = itemData?.item || null;
  const view = useMemo(() => {
    const gross = num(src ? src.gross_salary : row.grossPaise);
    const attendance = src ? num(src.attendance_deduction) : Math.max(0, row.leaveDedPaise - num(row.half_day_deduction));
    const half = src ? num(src.half_day_deduction) : num(row.half_day_deduction);
    const loan = src ? num(src.loan_deduction) : row.loanDedPaise;
    const statutory = src ? num(src.total_statutory_deduction) : 0;
    const overtime = src ? num(src.overtime_pay) : 0;
    const total = src ? num(src.total_deduction) : row.leaveDedPaise + row.loanDedPaise;
    const net = src ? num(src.net_salary) : row.netPaise;
    return { gross, attendance, half, loan, statutory, overtime, total, net };
  }, [src, row]);

  const slipItem = useMemo(() => ({
    ...row,
    ...(src || {}),
    grossPaise: view.gross, leaveDedPaise: view.attendance + view.half, loanDedPaise: view.loan, netPaise: view.net,
    calcDetails: src ? parseDetails(src) : row.calcDetails,
  }), [row, src, view]);

  const afterDayChange = async () => {
    await load();
    if (!onRecalculate) return;
    setRecalcBusy(true);
    try {
      await onRecalculate(); // regenerates Draft payslips (manual loan amounts are kept); the item is re-fetched when the row changes
      setDirty(false);
    } catch (e) {
      setDirty(true);
      setError(e?.message || 'Attendance saved, but payroll could not be recalculated.');
    } finally {
      setRecalcBusy(false);
    }
    await loadItem();
    if (refreshAllData) await refreshAllData();
  };

  const recalc = async () => {
    setRecalcBusy(true); setError('');
    try { await onRecalculate(); setDirty(false); await load(); await loadItem(); }
    catch (e) { setError(e?.message || 'Recalculate failed.'); }
    finally { setRecalcBusy(false); }
  };

  const loansSaved = async (res) => {
    setItemData(res);
    if (refreshAllData) await refreshAllData();
  };

  const doFinalize = async () => {
    setActionBusy(true); setActionError('');
    try {
      await apiRequest(`/payroll/${payrollId}/items/${row.id}/finalize`, 'POST');
      setFinalizeOpen(false);
      if (refreshAllData) await refreshAllData();
      toast(`${row.empName}'s ${monthLabel} payroll finalized`, 'success');
      prepareFreshList('employees:table', 'employees');
      if (setActiveView) setActiveView('employees');
      else await loadItem();
    } catch (e) {
      setActionError(e?.message || 'Could not finalize.');
    } finally {
      setActionBusy(false);
    }
  };

  const doUnlock = async () => {
    if (!unlockReason.trim()) { setActionError('A reason is required to unlock.'); return; }
    setActionBusy(true); setActionError('');
    try {
      await apiRequest(`/payroll/${payrollId}/items/${row.id}/unlock`, 'POST', { reason: unlockReason.trim() });
      setUnlockOpen(false); setUnlockReason('');
      if (refreshAllData) await refreshAllData();
      await loadItem();
    } catch (e) {
      setActionError(e?.message || 'Could not unlock.');
    } finally {
      setActionBusy(false);
    }
  };

  const canFinalize = isAdmin && !itemFinalized && !runLocked && Boolean(payrollId) && row.id != null;
  const canUnlock = isAdmin && itemFinalized && runStatus !== 'Locked' && !row.paid_at;
  const loans = itemData?.loans || [];

  return (
    <div className="rv-root pb-8 animate-fade-in">
      <style>{CALENDAR_CSS}</style>
      <PageHeader
        title={`Review with ${row.empName}`}
        subtitle={`${monthLabel} - click a day to see its punches or correct it`}
        breadcrumbs={breadcrumbs || [{ label: 'Payroll', onClick: onClose }, { label: row.empName }]}
        actions={(
          <>
            <Button variant="secondary" icon={ArrowLeft} onClick={onClose}>Back</Button>
            {hasFeature('export_pdf') && <Button variant="secondary" icon={Printer} onClick={() => setReviewPrintOpen(true)}>Print review</Button>}
            {hasFeature('payslips') && <Button variant="secondary" icon={FileText} onClick={() => setSlipOpen(true)}>{hasFeature('export_pdf') ? 'Print payslip' : 'View payslip'}</Button>}
            {itemFinalized && <Badge tone="success" dot>Finalized</Badge>}
            {canUnlock && (
              <Button variant="secondary" icon={Unlock} onClick={() => { setUnlockReason(''); setActionError(''); setUnlockOpen(true); }}>Unlock</Button>
            )}
            {canFinalize && (
              <Button icon={Lock} disabled={dirty || recalcBusy} title={dirty ? 'Recalculate payroll first' : undefined} onClick={() => { setActionError(''); setFinalizeOpen(true); }}>
                Finalize {row.empName}
              </Button>
            )}
          </>
        )}
      />

      {isLocked && (
        <div className="mb-4 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-4 py-2.5 text-[13px] text-[var(--text-2)]">
          <AlertTriangle className="h-4 w-4 text-[var(--warning)]" /> {itemFinalized ? 'This payslip is Finalized.' : 'Payroll is Finalized/Locked.'} Everything is read-only{itemFinalized && isAdmin && runStatus !== 'Locked' ? ' (unlock the payslip to change it)' : ''}.
        </div>
      )}
      {dirty && !isLocked && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-2.5 text-[13px]">
          <span>Attendance changed. Recalculate payroll so the salary below reflects it.</span>
          <Button size="sm" icon={RefreshCw} loading={recalcBusy} onClick={recalc}>Recalculate payroll</Button>
        </div>
      )}
      {error && <p className="mb-3 text-[13px] text-[var(--danger)]" role="alert">{error}</p>}

      <div>
        <Card className="mb-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div><div className="text-[11px] uppercase text-[var(--text-3)]">Employee</div><div className="font-medium">{row.empName}</div></div>
            <div><div className="text-[11px] uppercase text-[var(--text-3)]">Code</div><div className="font-mono">{row.empCode}</div></div>
            <div><div className="text-[11px] uppercase text-[var(--text-3)]">Month</div><div className="font-medium">{monthLabel}</div></div>
            <div><div className="text-[11px] uppercase text-[var(--text-3)]">Monthly salary</div><div className="font-medium tabular-nums">{fmt(data?.monthlySalaryPaise ?? row.grossPaise)}</div></div>
          </div>
        </Card>

        {hasFeature('leave') && <LeaveBalancePanel balances={data?.leaveBalances} />}

        {loading && !data ? <Skeleton className="mb-4 h-64 w-full" /> : (
          <EmployeeCalendar
            month={month}
            nav={null}
            days={days}
            employeeId={empId}
            leaveTypes={leaveTypes}
            leaveBalances={data?.leaveBalances}
            canEdit={!isLocked}
            isAdmin={isAdmin}
            onSaved={afterDayChange}
          />
        )}

        {hasFeature('loans') && payrollId && row.id != null && (
          <ReviewLoans
            payrollId={payrollId}
            itemId={row.id}
            loans={loans}
            capacityPaise={itemData?.capacityPaise ?? 0}
            canEdit={!isLocked}
            isAdmin={isAdmin}
            onSaved={loansSaved}
            onReload={loadItem}
          />
        )}

        <DaysSummary className="mb-4" details={slipItem.calcDetails} item={slipItem} />
      </div>

      <PrintPreview isOpen={reviewPrintOpen} onClose={() => setReviewPrintOpen(false)} title={`Review - ${row.empName}`} fileName={`${row.empName}_${monthLabel}_review`}>
        <ReviewPrintSheet row={row} companyName={companyName} monthLabel={monthLabel} days={days} loans={hasFeature('loans') ? loans : []} slipItem={slipItem} fmt={fmt} />
      </PrintPreview>

      {slipOpen && hasFeature('payslips') && <PayslipModal item={slipItem} companyName={companyName} monthLabel={monthLabel} onClose={() => setSlipOpen(false)} />}

      <Modal
        isOpen={finalizeOpen}
        onClose={() => setFinalizeOpen(false)}
        title={`Finalize ${row.empName}?`}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setFinalizeOpen(false)}>Cancel</Button>
            <Button icon={Lock} loading={actionBusy} onClick={doFinalize}>Finalize {row.empName}</Button>
          </>
        )}
      >
        <div className="space-y-3 text-[13px]">
          <p className="text-[var(--text-2)]">
            This locks {row.empName}&apos;s payslip for {monthLabel}
            {view.loan > 0 ? ' and applies the loan repayments shown above' : ''}. Only an administrator can unlock it again.
          </p>
          <dl className="divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] px-3 tabular-nums">
            <div className="flex justify-between py-2"><dt className="text-[var(--text-2)]">Total deductions</dt><dd>-{fmt(view.total)}</dd></div>
            <div className="flex justify-between py-2 font-semibold"><dt>Net pay</dt><dd>{fmt(view.net)}</dd></div>
          </dl>
          <div className="text-[12px] italic text-[var(--text-2)]">{numberToWords(view.net)}</div>
          {actionError && <p className="text-[var(--danger)]" role="alert">{actionError}</p>}
        </div>
      </Modal>

      <Modal
        isOpen={unlockOpen}
        onClose={() => setUnlockOpen(false)}
        title={`Unlock ${row.empName}?`}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setUnlockOpen(false)}>Cancel</Button>
            <Button icon={Unlock} loading={actionBusy} onClick={doUnlock}>Unlock</Button>
          </>
        )}
      >
        <div className="space-y-3 text-[13px]">
          <p className="text-[var(--text-2)]">Unlocking returns the payslip to Draft and reverses its loan repayments. The change is recorded in the audit log.</p>
          <label className="block">
            <span className="mb-1 block font-medium">Reason (required)</span>
            <Textarea rows={3} value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} invalid={Boolean(actionError) && !unlockReason.trim()} />
          </label>
          {actionError && <p className="text-[var(--danger)]" role="alert">{actionError}</p>}
        </div>
      </Modal>
    </div>
  );
}
