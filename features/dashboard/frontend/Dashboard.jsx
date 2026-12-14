import React, { useMemo, useState, useEffect } from 'react';
import { apiRequest } from '../../../src/config/api';
import { AlertTriangle } from 'lucide-react';
import { useApp } from '../../../src/AppContext';
import { Card, PageHeader, Button, Badge, StatusBadge, KpiCard, DataTable, ProgressBar, Avatar } from '../../../src/components/Common';
import { Users, UserCheck, Wallet, HandCoins, Sparkles, CreditCard, Settings, Radio, Check, CalendarCheck, X } from 'lucide-react';
import { formatIndianCurrency, formatDateTime, formatDate } from '../../../src/utils/formatters';
import { useLicense } from '../../../src/hooks/useLicense';
import { plural } from '../../../src/utils/plural';
import { summarizeMonth, employeesInMonth, currentMonthStr } from '../../../src/utils/monthSummary';

const STEPS = ['Draft', 'Finalized', 'Locked'];

function todayStr() {
  const d = new Date();
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function AvatarRow({ label, tone, people }) {
  const shown = people.slice(0, 6);
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Badge tone={tone} size="sm" dot>{label}</Badge>
        <span className="text-[13px] font-semibold tabular-nums text-[var(--text)]">{people.length}</span>
      </div>
      <div className="flex gap-1">
        {shown.map((p, i) => (
          <span key={i} title={p} className="rounded-full ring-2 ring-[var(--surface)]"><Avatar name={p} size={26} /></span>
        ))}
        {people.length > shown.length && (
          <span className="flex h-[26px] min-w-[26px] items-center justify-center rounded-full bg-[var(--surface-2)] px-1 text-[11px] text-[var(--text-2)] ring-2 ring-[var(--surface)]">+{people.length - shown.length}</span>
        )}
      </div>
    </div>
  );
}

function monthShift(m, delta) {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(y, mo - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// "Payroll <Month>: X of Y finalized, Z paid" for last month (until everyone is paid) and for the current month once a run exists
function PayrollProgressCards({ employees, onOpen, refreshKey }) {
  const [runs, setRuns] = useState([]);
  const cur = currentMonthStr();
  const prev = monthShift(cur, -1);
  useEffect(() => {
    let alive = true;
    Promise.all([prev, cur].map((m) => apiRequest(`/payroll?month=${m}`, 'GET').then((r) => ({ month: m, items: r?.items || [], header: r?.header || null })).catch(() => null)))
      .then((res) => { if (alive) setRuns(res.filter(Boolean)); });
    return () => { alive = false; };
  }, [prev, cur, refreshKey]);
  const payable = (employees || []).filter((e) => e.employee_type !== 'Owner' && (e.status || 'Active') === 'Active' && Number(e.current_salary) > 0).length;
  const cards = runs.map((r) => {
    const total = Math.max(payable, r.items.length);
    const fin = r.items.filter((i) => i.status === 'Finalized').length;
    const paid = r.items.filter((i) => i.paid_at).length;
    const hasDraft = r.items.some((i) => i.status !== 'Finalized');
    const show = r.month === prev ? (paid < total && total > 0) : (r.items.length > 0 && (hasDraft || paid < total));
    return show ? { ...r, total, fin, paid } : null;
  }).filter(Boolean);
  if (cards.length === 0) return null;
  return cards.map((c) => (
    <div key={c.month} className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[13px]">
      <Wallet className="h-4 w-4 text-[var(--text-3)]" />
      <span className="font-semibold text-[var(--text)]">Payroll {new Date(`${c.month}-01`).toLocaleString('en-IN', { month: 'long', year: 'numeric' })}</span>
      <span className="text-[var(--text-2)]">{c.fin} of {c.total} finalized · {c.paid} paid</span>
      <Button size="sm" variant="secondary" className="ml-auto" onClick={() => onOpen(c.month)}>Open payroll</Button>
    </div>
  ));
}

export function Dashboard() {
  const {
    currentPayroll, currentPayrollItems, selectedMonth, setActiveView, generatePayrollRun,
    employees, todaySummary, admsDeviceStatus, loans, devices, attendanceRecords, setSelectedMonth, user,
  } = useApp() || {};

  const fmt = formatIndianCurrency;
  const { hasFeature } = useLicense();
  const hasPayroll = hasFeature('payroll'), hasLoans = hasFeature('loans'), hasLeave = hasFeature('leave');
  const [backupWarn, setBackupWarn] = useState(null);
  useEffect(() => {
    let alive = true;
    apiRequest('/backups/status', 'GET')
      .then((s) => {
        if (!alive) return;
        if (s && s.state !== 'ok') setBackupWarn(s);
        else if (s && s.restoreTest && s.restoreTest.ok === false) setBackupWarn({ state: 'restore', message: `The last monthly restore test failed (${s.restoreTest.message})` });
        else setBackupWarn(null);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const isAdmin = ['Administrator', 'Super Administrator'].includes(user?.role);
  const [pending, setPending] = useState([]);
  const [pendingBusy, setPendingBusy] = useState(null);
  const [pendingError, setPendingError] = useState('');
  const loadPending = () => apiRequest('/attendance/adjustments?status=Pending', 'GET')
    .then((d) => setPending(Array.isArray(d) ? d : []))
    .catch(() => setPending([]));
  useEffect(() => {
    if (isAdmin) loadPending(); else setPending([]);
  }, [isAdmin]);
  const decide = async (row, action) => {
    setPendingBusy(row.id);
    setPendingError('');
    try {
      await apiRequest(`/attendance/adjustments/${row.id}/${action}`, 'POST', {});
      await loadPending();
    } catch (err) {
      setPendingError(err.message);
    } finally {
      setPendingBusy(null);
    }
  };  const grossSalary = Number(currentPayroll?.gross_salary) || 0;
  const loanDeductions = Number(currentPayroll?.loan_deductions) || 0;
  // Leave deductions = sum of attendance + half-day deductions over the payroll items
  const leaveDeductions = Array.isArray(currentPayrollItems) && currentPayrollItems.length > 0
    ? currentPayrollItems.reduce((acc, it) => acc
        + (Number(it.attendance_deduction ?? it.attendanceDeduction) || 0)
        + (Number(it.half_day_deduction ?? it.halfDayDeduction) || 0), 0)
    : Math.max(0, (Number(currentPayroll?.total_deductions) || 0) - loanDeductions);
  const rawNet = currentPayroll?.net_salary;
  const netSalary = rawNet !== undefined && rawNet !== null && Number.isFinite(Number(rawNet))
    ? Number(rawNet)
    : Math.max(0, grossSalary - leaveDeductions - loanDeductions);
  const payrollStatus = currentPayroll?.status || 'Not generated';
  const stepIdx = STEPS.indexOf(payrollStatus);

  const isCurrentMonth = selectedMonth === currentMonthStr();
  const activeEmployees = useMemo(
    () => (isCurrentMonth
      ? (employees || []).filter((e) => (e.status || 'Active') === 'Active')
      : employeesInMonth(employees, selectedMonth)),
    [employees, selectedMonth, isCurrentMonth]
  );
  const ownerCount = activeEmployees.filter((e) => e.employee_type === 'Owner').length;
  const monthStats = useMemo(
    () => summarizeMonth({ records: attendanceRecords, employees, month: selectedMonth }),
    [attendanceRecords, employees, selectedMonth]
  );

  const loansOutstanding = (loans || [])
    .filter((l) => l.status === 'Active' || l.status === 'active')
    .reduce((acc, l) => acc + Math.max(0, (Number(l.original_amount ?? l.originalAmount) || 0) - (Number(l.amount_repaid ?? l.amountRepaid) || 0)), 0);

  const today = todayStr();
  // Server roster: every active non-owner employee on a working day is Absent until the first punch
  const att = useMemo(() => {
    const t = todaySummary && todaySummary.date === today ? todaySummary : null;
    const names = (list) => (list || []).map((p) => p.name || p.code);
    return {
      ready: Boolean(t),
      present: t ? [...names(t.people.present), ...names(t.people.half)] : [],
      absent: t ? names(t.people.absent) : [],
      leave: t ? names(t.people.leave) : [],
      total: t ? t.counts.total : 0,
      reason: t ? t.nonWorkingReason : null,
    };
  }, [todaySummary, today]);

  const departments = useMemo(() => {
    const map = {};
    activeEmployees.forEach((emp) => {
      const dept = emp.department || 'General';
      if (!map[dept]) map[dept] = { name: dept, count: 0, gross: 0, net: 0 };
      map[dept].count += 1;
      const empGross = Number(emp.current_salary ?? emp.currentSalary) || 0;
      map[dept].gross += empGross;
      const item = (currentPayrollItems || []).find((i) => i.employee_id === emp.id || i.employee_code === emp.employee_code);
      map[dept].net += item ? (Number(item.net_salary) || 0) : empGross;
    });
    return Object.values(map);
  }, [activeEmployees, currentPayrollItems]);

  const [mYear, mMonth] = (selectedMonth || '2026-09').split('-').map(Number);
  const monthLabel = new Date(mYear, mMonth - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });

  const deptColumns = [
    { key: 'name', header: 'Department', sortable: true },
    { key: 'count', header: 'Headcount', numeric: true, sortable: true },
    ...(!hasPayroll ? [] : [{ key: 'gross', header: 'Gross', numeric: true, sortable: true, render: (r) => fmt(r.gross), csv: (r) => r.gross / 100 },
    { key: 'net', header: 'Net', numeric: true, sortable: true, render: (r) => fmt(r.net), csv: (r) => r.net / 100 },
    {
      key: 'share', header: 'Share', numeric: true, sortable: true,
      accessor: (r) => (grossSalary > 0 ? Math.round((r.gross / grossSalary) * 100) : 0),
      render: (r) => `${grossSalary > 0 ? Math.round((r.gross / grossSalary) * 100) : 0}%`,
    }]),
  ];

  const kpiCount = 2 + (hasPayroll ? 2 : 0) + (hasLoans ? 1 : 0);
  const kpiGrid = kpiCount >= 5 ? 'md:grid-cols-6 md:[&>*]:col-span-2 md:[&>*:nth-child(n+4)]:col-span-3 min-[1200px]:grid-cols-5 min-[1200px]:[&>*]:col-span-1 min-[1200px]:[&>*:nth-child(n+4)]:col-span-1'
    : kpiCount === 4 ? 'md:grid-cols-4' : kpiCount === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2';
  const connected = admsDeviceStatus?.status === 'Connected';
  const deviceRows = [
    ['Terminal', admsDeviceStatus?.deviceName || (devices?.[0]?.deviceName) || '—'],
    ['IP address', admsDeviceStatus?.ipAddress || (devices?.[0]?.ipAddress) || '—'],
    ['Last handshake', admsDeviceStatus?.lastSeen ? formatDateTime(admsDeviceStatus.lastSeen) : '—'],
  ];

  return (
    <div className="pb-8 animate-fade-in">
      <PageHeader
        title="Dashboard"
        subtitle={`${hasPayroll ? 'Payroll and attendance' : 'Attendance'} overview for ${monthLabel}`}
        actions={(
          <>
            {hasPayroll && <StatusBadge status={payrollStatus} />}
          </>
        )}
      />

      {backupWarn && (
        <div role="alert" className="mb-4 flex items-center gap-2 rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-2 text-[13px] text-[var(--warning)]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{backupWarn.state === 'failed' ? 'Daily backups are failing: ' : backupWarn.state === 'restore' ? 'Backup check: ' : 'Backup warning: '}{backupWarn.message}. Open Settings to back up now.</span>
        </div>
      )}

      {isAdmin && pending.length > 0 && (
        <div role="region" aria-label="Corrections waiting for approval" className="mb-4 rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-2 text-[13px]">
          <div className="mb-1 flex items-center gap-2 font-semibold text-[var(--warning)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{plural(pending.length, 'correction')} waiting for approval</span>
          </div>
          {pendingError && <p role="alert" className="mb-1 text-[var(--danger)]">{pendingError}</p>}
          <ul className="divide-y divide-[var(--border)]">
            {pending.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1.5">
                <span className="min-w-[140px] font-medium text-[var(--text)]">{r.employee_name || r.employee_code || '—'}</span>
                <span className="tabular-nums text-[var(--text-2)]">{formatDate(r.date)}</span>
                <Badge size="sm">{r.status}</Badge>
                <span className="min-w-0 flex-1 truncate text-[var(--text-2)]" title={r.reason}>{r.reason}</span>
                <span className="text-[var(--text-3)]">by {r.requested_by || '—'}</span>
                <span className="flex gap-1.5">
                  <Button size="sm" icon={Check} loading={pendingBusy === r.id} onClick={() => decide(r, 'approve')}>Approve</Button>
                  <Button size="sm" variant="secondary" icon={X} disabled={pendingBusy === r.id} onClick={() => decide(r, 'reject')}>Reject</Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {hasPayroll && <PayrollProgressCards employees={employees} refreshKey={currentPayroll?.id + ':' + (currentPayrollItems || []).map((i) => `${i.status}${i.paid_at ? 'P' : ''}`).join('')} onOpen={(m) => { setSelectedMonth(m); setActiveView('payroll'); }} />}
      {!isCurrentMonth && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[13px]">
          <span className="font-semibold text-[var(--text)]">Today</span>
          <Badge size="sm">{formatDate(today)}</Badge>
          <span className="text-[var(--text-2)]">Present now <strong className="tabular-nums text-[var(--text)]">{att.ready ? att.present.length : '—'}</strong></span>
          <span className="text-[var(--text-2)]">Absent now <strong className="tabular-nums text-[var(--text)]">{att.ready ? att.absent.length : '—'}</strong></span>
          <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setSelectedMonth(currentMonthStr())}>Back to current month</Button>
        </div>
      )}

      <div className={`mb-4 grid grid-cols-2 gap-3 ${kpiGrid}`}>
        <KpiCard label={isCurrentMonth ? 'Active headcount' : 'Headcount (month)'} value={activeEmployees.length} icon={Users} hint={ownerCount > 0 ? `incl. ${plural(ownerCount, 'owner')} (payroll excl. owners)` : undefined} />
        {isCurrentMonth
          ? <KpiCard label="Present today" value={att.ready ? att.present.length : '—'} icon={UserCheck} hint={att.reason ? att.reason : (att.ready ? `of ${att.total}` : 'Loading')} />
          : <KpiCard label="Avg present / day" value={monthStats.avgPresentPerDay} icon={UserCheck} hint={`${monthStats.attendancePct}% attendance`} />}
        {hasPayroll && <KpiCard label="Gross payroll" value={fmt(grossSalary)} icon={Wallet} />}
        {hasPayroll && <KpiCard label="Net payroll" value={fmt(netSalary)} icon={CreditCard} />}
        {hasLoans && <KpiCard label="Loans outstanding" value={fmt(loansOutstanding)} icon={HandCoins} />}
      </div>

      <div className={`mb-4 grid grid-cols-1 gap-4 md:grid-cols-2 ${hasPayroll ? 'min-[1200px]:grid-cols-3 md:[&>*:last-child]:col-span-2 min-[1200px]:[&>*:last-child]:col-span-1' : ''}`}>
        {isCurrentMonth ? (
          <Card title="Attendance today" actions={<Badge size="sm">{formatDate(today)}</Badge>}>
            <div className="divide-y divide-[var(--border)]">
              <AvatarRow label="Present" tone="success" people={att.present} />
              <AvatarRow label="Absent" tone="danger" people={att.absent} />
              {hasLeave && <AvatarRow label="On leave" tone="neutral" people={att.leave} />}
            </div>
            <ProgressBar className="mt-3" tone="success" value={att.present.length} max={att.total || 1} label={att.reason ? att.reason : `${att.present.length} of ${att.total} present`} />
          </Card>
        ) : (
          <Card title={`${monthLabel} summary`}>
            <dl className="divide-y divide-[var(--border)] text-[13px] tabular-nums">
              {[['Present days', monthStats.present], ['Half days', monthStats.half], ['Absent days', monthStats.absent], ['Late marks', monthStats.lateMarks]].map(([k, v]) => (
                <div key={k} className="flex justify-between py-1.5"><dt className="text-[var(--text-2)]">{k}</dt><dd className="font-medium text-[var(--text)]">{v}</dd></div>
              ))}
            </dl>
            <ProgressBar className="mt-3" tone="success" value={monthStats.attendancePct} max={100} label={`${monthStats.attendancePct}% attendance`} />
          </Card>
        )}

        {hasPayroll && <Card title="Payroll status" actions={<Button size="sm" variant="ghost" onClick={() => setActiveView('payroll')}>Manage</Button>}>
          <ol className="mb-4 flex items-center">
            {STEPS.map((s, i) => {
              const done = stepIdx >= i;
              return (
                <li key={s} className="flex flex-1 items-center last:flex-none">
                  <div className="flex items-center gap-2">
                    <span
                      className="flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-semibold"
                      style={done
                        ? { background: 'var(--primary)', borderColor: 'var(--primary)', color: 'var(--on-primary)' }
                        : { borderColor: 'var(--border-strong)', color: 'var(--text-3)' }}
                    >
                      {done && i < stepIdx ? <Check className="h-3.5 w-3.5" /> : i + 1}
                    </span>
                    <span className={`text-[13px] ${done ? 'font-medium text-[var(--text)]' : 'text-[var(--text-3)]'}`}>{s}</span>
                  </div>
                  {i < STEPS.length - 1 && <span className="mx-2 h-px flex-1 bg-[var(--border-strong)]" />}
                </li>
              );
            })}
          </ol>
          <dl className="divide-y divide-[var(--border)] text-[13px] tabular-nums">
            <div className="flex justify-between py-1.5"><dt className="text-[var(--text-2)]">Leave deductions</dt><dd className="text-[var(--warning)]">-{fmt(leaveDeductions)}</dd></div>
            {hasLoans && <div className="flex justify-between py-1.5"><dt className="text-[var(--text-2)]">Loan recoveries</dt><dd className="text-[var(--danger)]">-{fmt(loanDeductions)}</dd></div>}
            <div className="flex justify-between py-1.5 font-semibold"><dt>Net payable</dt><dd>{fmt(netSalary)}</dd></div>
          </dl>
        </Card>}

        <Card
          title="Device status"
          actions={<Badge tone={connected ? 'success' : 'warning'} size="sm" dot>{connected ? 'Live' : 'Waiting'}</Badge>}
        >
          <dl className="divide-y divide-[var(--border)] text-[13px]">
            {deviceRows.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 py-2">
                <dt className="flex shrink-0 items-center gap-2 text-[var(--text-2)]"><Radio className="h-3.5 w-3.5" />{k}</dt>
                <dd className="min-w-0 truncate font-medium text-[var(--text)]" title={typeof v === 'string' ? v : undefined}>{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="mr-1 text-[13px] font-medium text-[var(--text-2)]">Quick actions</span>
        {hasPayroll && <Button icon={Sparkles} onClick={() => generatePayrollRun(selectedMonth)}>{currentPayroll ? 'Recalculate payroll' : 'Run payroll'}</Button>}
        {hasPayroll && <Button variant="secondary" icon={CreditCard} onClick={() => setActiveView('payroll')}>Open payroll</Button>}
        <Button variant="secondary" icon={CalendarCheck} onClick={() => setActiveView('attendance')}>Attendance</Button>
        <Button variant="secondary" icon={Settings} onClick={() => setActiveView('configuration')}>Settings</Button>
      </div>

      {isCurrentMonth && departments.length > 1 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-[var(--text)]">Departments</h2>
          <DataTable columns={deptColumns} rows={departments} rowKey="name" dense />
        </div>
      )}
    </div>
  );
}
