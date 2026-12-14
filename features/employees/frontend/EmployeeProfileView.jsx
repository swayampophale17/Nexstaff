import React, { useState } from 'react';
import { useApp } from '../../../src/AppContext';
import { PageHeader, Card, Button, KpiCard, Tabs, Avatar, StatusBadge, EmptyState } from '../../../src/components/Common';
import {
  ArrowLeft,
  Banknote,
  Plus,
  Edit3,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Trash2,
  AlertCircle,
  CalendarCheck,
  Wallet
} from 'lucide-react';
import { OverviewTab, SalaryTab, AttendanceTab, LoansTab, PayrollTab } from './ProfileParts';
import { RemovedFromMachineBanner, MachineSyncPrompt, MachineSyncStatus } from './MachineSync';
import { EditEmployeeModal, AddLoanModal, CalcModal, DeleteEmployeeModal } from './ProfileModals';
import { formatIndianCurrency, formatDate } from '../../../src/utils/formatters';
import { plural } from '../../../src/utils/plural';
import { apiRequest } from '../../../src/config/api';
import { useLicense } from '../../../src/hooks/useLicense';
import { kindOfStatus } from '../../payroll/frontend/reviewCore';

export function EmployeeProfileView({ employeeId, onBack }) {
  const {
    employees,
    updateEmployee,
    refreshAllData,
    deleteEmployee,
    loans,
    addLoan,
    loanRepayments,
    attendanceRecords,
    selectedMonth,
    setSelectedMonth,
    setAttendanceMonth,
    config,
    currentPayroll,
    currentPayrollItems,
    user,
    setActiveView,
    setPayrollReviewCode,
    setPayrollReviewOrigin,
    profileRestore,
    setProfileRestore
  } = useApp();
  const { hasFeature } = useLicense();
  const hasPayroll = hasFeature('payroll'), hasLoans = hasFeature('loans'), hasLeave = hasFeature('leave');
  const restore = profileRestore && String(profileRestore.employeeId) === String(employeeId) ? profileRestore : null;
  const isAdminUser = ['Administrator', 'Super Administrator'].includes(user?.role);

  // The profile has its own month (starts at the current month); the global header month is left alone
  const [month, setMonth] = useState(() => { if (restore?.month) return restore.month; const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`; });
  const [localPay, setLocalPay] = useState({ month: null, header: null, items: [] });
  React.useEffect(() => {
    if (setAttendanceMonth) setAttendanceMonth(month); // loads that month's attendance rows into context
  }, [month, setAttendanceMonth]);
  React.useEffect(() => {
    if (month === selectedMonth || !hasPayroll) return undefined;
    let cancelled = false;
    apiRequest(`/payroll?month=${month}`, 'GET')
      .then(res => { if (!cancelled) setLocalPay({ month, header: res?.header || null, items: res?.items || [] }); })
      .catch(() => { if (!cancelled) setLocalPay({ month, header: null, items: [] }); });
    return () => { cancelled = true; };
  }, [month, selectedMonth]);
  const payForMonth = month === selectedMonth
    ? { header: currentPayroll, items: currentPayrollItems }
    : (localPay.month === month ? localPay : { header: null, items: [] });
  const [activeTab, setActiveTab] = useState(restore?.tab || 'Overview');
  React.useEffect(() => { if (restore) setProfileRestore(null); }, [restore, setProfileRestore]);
  const openReview = () => setPayrollReviewOrigin({ employeeId, name: emp?.name, tab: activeTab, month });
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isLoanModalOpen, setIsLoanModalOpen] = useState(false);
  const [isCalcModalOpen, setIsCalcModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [selectedCalcItem, setSelectedCalcItem] = useState(null);

  const [actionError, setActionError] = useState('');
  const [payGenBusy, setPayGenBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [salaryHistory, setSalaryHistory] = useState(null); // null = loading, [] = none
  const [syncPrompt, setSyncPrompt] = useState(null); // 'remove' | 'restore' machine sync question after a status change
  const [syncKey, setSyncKey] = useState(0);

  // Identify selected employee (never fall back to another employee)
  const employee = (employees || []).find(e =>
    e.employee_code === employeeId ||
    e.employeeId === employeeId ||
    e.id === employeeId ||
    String(e.id) === String(employeeId)
  ) || null;
  const emp = employee || {};

  const empCode = emp.employee_code || emp.employeeId || (emp.id ? `EMP${emp.id}` : '—');
  const baseSalaryPaise = emp.current_salary ?? emp.currentSalary ?? 0;
  const joiningDate = emp.joiningDate || emp.joining_date || '—';
  const relievingDate = emp.relievingDate || emp.relieving_date || '';

  const buildEditForm = () => ({
    name: emp.name || '',
    department: 'General',
    designation: emp.designation || 'Staff',
    employee_type: emp.employee_type || 'Staff',
    phone: emp.phone || '',
    salaryRupees: Math.round(baseSalaryPaise / 100),
    status: emp.status || 'Active',
    relievingDate,
    joiningDate: /^\d{4}-\d{2}-\d{2}/.test(joiningDate) ? joiningDate.slice(0, 10) : '',
    effectiveDate: ''
  });

  // Edit Employee Form State
  const [editFormData, setEditFormData] = useState(buildEditForm);

  // Keep form data synchronized when employee loads or changes
  React.useEffect(() => {
    if (employee && employee.name) {
      setEditFormData(buildEditForm());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee]);

  // Real salary revisions from GET /api/employees/:id
  const employeeDbId = employee ? employee.id : null;
  React.useEffect(() => {
    if (!employeeDbId) return undefined;
    let cancelled = false;
    setSalaryHistory(null);
    apiRequest(`/employees/${employeeDbId}`, 'GET')
      .then(res => { if (!cancelled) setSalaryHistory(Array.isArray(res?.salary_history) ? res.salary_history : []); })
      .catch(() => { if (!cancelled) setSalaryHistory([]); });
    return () => { cancelled = true; };
  }, [employeeDbId, baseSalaryPaise]);

  // Day breakdown (same source and rules as the calendar) for the absent / working-day counts
  const [dayDetail, setDayDetail] = useState(null);
  React.useEffect(() => {
    if (!employeeDbId) return undefined;
    let cancelled = false;
    apiRequest(`/payroll/${month}/employee/${encodeURIComponent(employeeDbId)}`, 'GET')
      .then(res => { if (!cancelled) setDayDetail(res && Array.isArray(res.days) ? { month: month, days: res.days } : null); })
      .catch(() => { if (!cancelled) setDayDetail(null); });
    return () => { cancelled = true; };
  }, [employeeDbId, month, attendanceRecords]);

  // Add Loan Form State
  const [loanFormData, setLoanFormData] = useState({
    originalAmountRupees: 50000,
    monthlyDeductionRupees: 5000,
    startDate: month,
    notes: 'Employee Advance Loan'
  });

  // Filter Loans & Repayments for selected employee ONLY (numeric employees.id)
  const empLoans = (loans || []).filter(l => l.employee_id === emp.id);
  const activeLoans = empLoans.filter(l => l.status === 'Active');
  const activeLoan = activeLoans[0] || null;

  // Total Outstanding Loan Balance across active loans
  const totalLoanOutstandingPaise = activeLoans.reduce((sum, l) => {
    const orig = l.original_amount ?? l.originalAmount ?? 0;
    const repaid = l.amount_repaid ?? l.amountRepaid ?? 0;
    return sum + Math.max(0, orig - repaid);
  }, 0);

  const empRepayments = (loanRepayments || []).filter(r => r.employee_id === emp.id);

  // Payroll item for selected employee & month (null when no payroll run exists)
  const rawPayrollItem = employee
    ? (payForMonth.items || []).find(item =>
        item.employee_id === emp.id || item.employee_code === empCode || item.employeeId === empCode
      ) || null
    : null;
  const num = (snake, camel) => {
    const v = rawPayrollItem ? (rawPayrollItem[snake] ?? rawPayrollItem[camel]) : undefined;
    return v === undefined || v === null || v === '' ? 0 : Number(v) || 0;
  };
  let payDetails = {};
  if (rawPayrollItem) {
    try {
      const d = rawPayrollItem.calculation_details ?? rawPayrollItem.calculationDetails;
      payDetails = typeof d === 'string' ? JSON.parse(d) : (d || {});
    } catch {
      payDetails = {};
    }
  }
  const payrollItem = rawPayrollItem ? {
    grossSalary: num('gross_salary', 'grossSalary'),
    attendanceDeduction: num('attendance_deduction', 'attendanceDeduction'),
    halfDayDeduction: num('half_day_deduction', 'halfDayDeduction'),
    loanDeduction: num('loan_deduction', 'loanDeduction'),
    totalDeductions: num('total_deductions', 'totalDeductions'),
    netSalary: num('net_salary', 'netSalary'),
    workingDays: rawPayrollItem.working_days ?? rawPayrollItem.workingDays ?? null,
    presentDays: rawPayrollItem.present_days ?? rawPayrollItem.presentDays ?? null,
    leaveDays: rawPayrollItem.leave_days ?? rawPayrollItem.leaveDays ?? null,
    halfDays: rawPayrollItem.half_days ?? rawPayrollItem.halfDays ?? null,
    details: payDetails
  } : null;
  const payrollWarnings = Array.isArray(payDetails.warnings) ? payDetails.warnings : [];
  const payrollStatus = payForMonth.header && payForMonth.header.month === month ? (payForMonth.header.status || null) : null;
  const hasPayrollThisMonth = Boolean(rawPayrollItem && payForMonth.header && payForMonth.header.month === month);
  const dash = (v) => (v === null || v === undefined ? '—' : v);

  // Attendance for selected employee & selected month (matched by employee_id, or code for live punches)
  const monthPrefix = month; // e.g. '2026-08'
  const empAttendance = (attendanceRecords || []).filter(a => {
    const isEmp = a.employee_id === emp.id || (a.employee_id === undefined && a.employee_code === empCode);
    return isEmp && (a.date || '').startsWith(monthPrefix);
  });

  // Real attendance metrics: from attendance rows, else payroll item counts, else unknown ('—')
  const hasAttendance = empAttendance.length > 0;
  const countStatus = (...names) => empAttendance.filter(a => names.includes(a.status)).length;
  const presentDays = hasAttendance ? countStatus('Present', 'Approved') : (payrollItem ? payrollItem.presentDays : null);
  const halfDays = hasAttendance ? countStatus('Half Day') : (payrollItem ? payrollItem.halfDays : null);
  const leaveDays = hasAttendance ? countStatus('Leave', 'Paid Leave') : (payrollItem ? payrollItem.leaveDays : null);
  const todayIso = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; })();
  const dd = dayDetail && dayDetail.month === month ? dayDetail.days : null;
  const absentFromDays = dd ? dd.filter(d => d.date <= todayIso && kindOfStatus(d.effective_status) === 'absent').length : null;
  const workingElapsed = dd ? dd.filter(d => d.working_day && d.date <= todayIso && kindOfStatus(d.effective_status) !== 'holiday').length : null;
  const absentDays = absentFromDays !== null ? absentFromDays : (hasAttendance ? countStatus('Absent', 'Unpaid Leave') : null);
  const lateMinutes = hasAttendance ? empAttendance.reduce((sum, a) => sum + (Number(a.late_minutes ?? a.lateMinutes) || 0), 0) : null;
  const lateDays = hasAttendance ? empAttendance.filter(a => (Number(a.late_minutes ?? a.lateMinutes) || 0) > 0).length : null;
  const workedHours = hasAttendance
    ? Math.round(empAttendance.reduce((sum, a) => sum + (Number(a.worked_hours) || Number(a.total_hours) || 0), 0) * 10) / 10
    : null;
  const workingDays = workingElapsed !== null ? workingElapsed : (payrollItem ? payrollItem.workingDays : null);

  const dailyRatePaise = payrollItem && payrollItem.details.dailyRatePaise !== undefined ? payrollItem.details.dailyRatePaise : null;

  // Inactive: offer to remove from the machine; reactivated with a backup: offer to restore (admins only)
  const afterStatusChange = async (from, to) => {
    if (!isAdminUser || !to || from === to) return;
    if (from !== 'Inactive' && to === 'Inactive') { setSyncPrompt('remove'); return; }
    if (from === 'Inactive' && to === 'Active') {
      try {
        const s = await apiRequest(`/devices/adms/employees/${emp.id}/sync`, 'GET');
        if (s && s.hasBackup) setSyncPrompt('restore');
      } catch { /* no machine info: nothing to offer */ }
    }
  };

  const markInactiveFromBanner = async () => {
    setActionError('');
    try { await updateEmployee(emp.id, { status: 'Inactive' }); } catch (err) { setActionError(err.message || 'Failed to update employee.'); }
  };
  const keepActive = async () => {
    try { await apiRequest(`/employees/${emp.id}/machine-removed/dismiss`, 'POST', {}); await refreshAllData(); } catch (err) { setActionError(err.message || 'Failed.'); }
  };

  // Handle Edit Employee Submit
  const handleEditSubmit = async (e) => {
    e.preventDefault();
    const salPaise = Math.round(Number(editFormData.salaryRupees) * 100);
    const wasStatus = emp.status || 'Active';
    setSubmitting(true);
    setActionError('');
    try {
      const salaryChanged = salPaise !== Math.round(baseSalaryPaise);
      if (salaryChanged && !editFormData.effectiveDate) {
        throw new Error('Select the date the new salary is effective from.');
      }
      if (salaryChanged) {
        // Dated salary revision: the API records it in salary_history with the effective date
        await apiRequest(`/employees/${emp.id}`, 'PUT', {
          name: editFormData.name,
          department: editFormData.department,
          designation: editFormData.designation,
          employee_type: editFormData.employee_type,
          phone: editFormData.phone,
          status: editFormData.status,
          relieving_date: editFormData.relievingDate || null,
          joining_date: editFormData.joiningDate || null,
          current_salary: salPaise,
          effective_date: editFormData.effectiveDate
        });
        await refreshAllData();
      } else {
        await updateEmployee(emp.id, {
          name: editFormData.name,
          department: editFormData.department,
          designation: editFormData.designation,
          employee_type: editFormData.employee_type,
          phone: editFormData.phone,
          status: editFormData.status,
          relievingDate: editFormData.relievingDate || '',
          joiningDate: editFormData.joiningDate || '',
          current_salary: salPaise
        });
      }
      setIsEditModalOpen(false);
      await afterStatusChange(wasStatus, editFormData.status);
    } catch (err) {
      setActionError(err.message || 'Failed to update employee.');
    } finally {
      setSubmitting(false);
    }
  };

  // Handle Add Loan Submit
  const handleAddLoanSubmit = async (e) => {
    e.preventDefault();
    const origPaise = Math.round(Number(loanFormData.originalAmountRupees) * 100);
    const dedPaise = Math.round(Number(loanFormData.monthlyDeductionRupees) * 100);
    if (!(origPaise > 0) || !(dedPaise > 0)) {
      setActionError('Loan amount and monthly deduction must be greater than 0.');
      return;
    }
    if (dedPaise > origPaise) {
      setActionError('Monthly deduction cannot exceed the loan amount.');
      return;
    }
    setSubmitting(true);
    setActionError('');
    try {
      await addLoan({
        employeeId: emp.id,
        originalAmount: origPaise,
        monthlyDeduction: dedPaise,
        startMonth: loanFormData.startDate,
        notes: loanFormData.notes
      });
      setIsLoanModalOpen(false);
    } catch (err) {
      setActionError(err.message || 'Failed to create loan.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    setSubmitting(true);
    setActionError('');
    try {
      await deleteEmployee(emp.id);
      setIsDeleteModalOpen(false);
      if (onBack) onBack();
    } catch (err) {
      setActionError(err.message || 'Failed to delete employee.');
    } finally {
      setSubmitting(false);
    }
  };

  const openModal = (setter) => {
    setActionError('');
    setter(true);
  };

  // Month Switcher Handler
  const handlePrevMonth = () => {
    const [year, mon] = month.split('-').map(Number);
    const d = new Date(year, mon - 2, 1);
    const yStr = d.getFullYear();
    const mStr = String(d.getMonth() + 1).padStart(2, '0');
    setMonth(`${yStr}-${mStr}`);
  };

  const handleNextMonth = () => {
    const [year, mon] = month.split('-').map(Number);
    const d = new Date(year, mon, 1);
    const yStr = d.getFullYear();
    const mStr = String(d.getMonth() + 1).padStart(2, '0');
    setMonth(`${yStr}-${mStr}`);
  };

  const profileNeedsSetup = emp.needs_setup === 1 || !(Number(emp.current_salary ?? emp.currentSalary) > 0);
  const generateThisMonth = async () => {
    setPayGenBusy(true);
    setActionError('');
    try {
      await apiRequest(`/payroll/${month}/employees/${emp.id}/generate`, 'POST');
      setSelectedMonth(month);
      await refreshAllData();
      openReview();
      setPayrollReviewCode(empCode);
      setActiveView('payroll');
    } catch (e) {
      setActionError(e?.message || 'Could not generate payroll.');
    } finally {
      setPayGenBusy(false);
    }
  };
  const formattedMonthLabel = new Date(`${month}-01`).toLocaleString('en-IN', { month: 'long', year: 'numeric' });

  const attendance = {
    presentDays, halfDays, leaveDays, absentDays, lateMinutes, lateDays, workingDays, workedHours, hasAttendance, dash, selectedMonth: month
  };
  const viewCalc = () => {
    setSelectedCalcItem(payrollItem);
    setIsCalcModalOpen(true);
  };

  if (!employee) {
    return (
      <div className="min-w-0 space-y-6 pb-12">
        <PageHeader
          title="Employee not found"
          breadcrumbs={[{ label: 'Employees', onClick: onBack }, { label: 'Not found' }]}
          actions={<Button variant="secondary" icon={ArrowLeft} onClick={onBack}>Back</Button>}
        />
        <Card>
          <EmptyState icon={AlertCircle} title="Employee not found" description="The selected employee does not exist or has been removed." />
        </Card>
      </div>
    );
  }

  const status = employee.status || 'Active';
  const tabs = [
    { id: 'Overview', label: 'Overview' },
    { id: 'Attendance', label: 'Attendance' },
    hasPayroll && { id: 'Salary', label: 'Salary' },
    hasLoans && { id: 'Loans', label: 'Loans', count: empLoans.length || undefined },
    hasPayroll && { id: 'Payroll History', label: 'Payroll' },
  ].filter(Boolean);
  const shownTab = tabs.some((t) => t.id === activeTab) ? activeTab : 'Overview'; // a tab hidden by the plan falls back to Overview
  const kpiCols = 1 + (hasPayroll ? 2 : 0) + (hasLoans ? 1 : 0);

  return (
    <div className="min-w-0 space-y-6 pb-12">
      <PageHeader
        title={employee.name}
        subtitle={`${empCode} · ${employee.designation || '—'}, ${employee.department || '—'}`}
        breadcrumbs={[{ label: 'Employees', onClick: onBack }, { label: employee.name }]}
        actions={(
          <>
            <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>Back</Button>
            <Button variant="secondary" icon={Edit3} onClick={() => { setEditFormData(buildEditForm()); openModal(setIsEditModalOpen); }}>Edit</Button>
            {hasPayroll && (hasPayrollThisMonth ? (
              <Button variant="secondary" icon={Calculator} onClick={() => { openReview(); setPayrollReviewCode(rawPayrollItem.employee_code || empCode); setSelectedMonth(month); setActiveView('payroll'); }}>Open payroll review</Button>
            ) : (
              <Button
                variant="secondary" icon={Calculator}
                disabled={profileNeedsSetup || payGenBusy} loading={payGenBusy}
                title={profileNeedsSetup ? 'Set salary first' : undefined}
                onClick={generateThisMonth}
              >Generate {formattedMonthLabel} payroll</Button>
            ))}
            {hasLoans && <Button variant="secondary" icon={Plus} onClick={() => openModal(setIsLoanModalOpen)}>Add loan</Button>}
            <Button variant="danger-outline" icon={Trash2} onClick={() => openModal(setIsDeleteModalOpen)} title="Delete employee">Delete</Button>
          </>
        )}
      />

      <RemovedFromMachineBanner employee={employee} isAdmin={isAdminUser} onMarkInactive={markInactiveFromBanner} onKeep={keepActive} />
      {actionError && !isEditModalOpen && !isLoanModalOpen && !isDeleteModalOpen && (
        <div role="alert" className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-[13px] font-medium text-[var(--danger)]">{actionError}</div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={employee.name} size={44} />
        <StatusBadge status={status} />
        <span className="text-[13px] text-[var(--text-2)]">{joiningDate && joiningDate !== '—' ? `Joined ${formatDate(joiningDate, { fallback: joiningDate })}` : 'Joining date not set'}{relievingDate ? ` · Relieved ${formatDate(relievingDate, { fallback: relievingDate })}` : ''}</span>
        <div className="ml-auto flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
          <Button variant="ghost" size="sm" iconOnly icon={ChevronLeft} onClick={handlePrevMonth} aria-label="Previous month" />
          <span className="min-w-[8.5rem] text-center text-[13px] font-medium text-[var(--text)]">{formattedMonthLabel}</span>
          <Button variant="ghost" size="sm" iconOnly icon={ChevronRight} onClick={handleNextMonth} aria-label="Next month" />
        </div>
      </div>

      <div className={`grid grid-cols-2 gap-3 sm:gap-4 ${kpiCols >= 4 ? 'xl:grid-cols-4' : kpiCols === 3 ? 'xl:grid-cols-3' : 'xl:grid-cols-2'}`}>
        {hasPayroll && <KpiCard label="Monthly base salary" value={formatIndianCurrency(baseSalaryPaise)} icon={Banknote} hint="Fixed rate" />}
        <KpiCard
          label={`Present - ${formattedMonthLabel}`}
          value={`${dash(presentDays)} days`}
          icon={CalendarCheck}
          hint={`${hasLeave ? `${dash(leaveDays)} leaves · ` : ''}${dash(halfDays)} half days · ${dash(absentDays)} absent`}
        />
        {hasLoans && <KpiCard label="Loan outstanding" value={formatIndianCurrency(totalLoanOutstandingPaise)} icon={Wallet} hint={plural(activeLoans.length, 'active loan')} />}
        {hasPayroll && <KpiCard
          label="Net payable"
          value={payrollItem ? formatIndianCurrency(payrollItem.netSalary) : '—'}
          icon={Calculator}
          hint={payrollItem ? `For ${formattedMonthLabel}${payrollStatus ? ` · ${payrollStatus}` : ''}` : 'No payroll this month'}
        />}
      </div>

      <MachineSyncStatus employeeId={emp.id} isAdmin={isAdminUser} refreshKey={syncKey} />

      <Tabs tabs={tabs} value={shownTab} onChange={setActiveTab} />

      {shownTab === 'Overview' && (
        <OverviewTab
          employee={employee} empCode={empCode} joiningDate={joiningDate} relievingDate={relievingDate}
          hasLoans={hasLoans} hasPayroll={hasPayroll} hasLeave={hasLeave}
          activeLoan={activeLoan} totalLoanOutstandingPaise={totalLoanOutstandingPaise}
          onAddLoan={() => openModal(setIsLoanModalOpen)}
          payrollItem={payrollItem} payrollStatus={payrollStatus} payrollWarnings={payrollWarnings}
          onViewCalc={viewCalc} attendance={attendance} formattedMonthLabel={formattedMonthLabel} selectedMonth={month}
        />
      )}
      {shownTab === 'Attendance' && (
        <AttendanceTab
          attendance={attendance} formattedMonthLabel={formattedMonthLabel} selectedMonth={month}
          employeeId={emp.id} isAdmin={isAdminUser} onChanged={refreshAllData}
        />
      )}
      {shownTab === 'Salary' && (
        <SalaryTab
          payrollItem={payrollItem} baseSalaryPaise={baseSalaryPaise} config={config} dailyRatePaise={dailyRatePaise}
          formattedMonthLabel={formattedMonthLabel} selectedMonth={month} onViewCalc={viewCalc} salaryHistory={salaryHistory}
        />
      )}
      {shownTab === 'Loans' && (
        <LoansTab
          employee={employee} empLoans={empLoans} empRepayments={empRepayments}
          onAddLoan={() => openModal(setIsLoanModalOpen)}
        />
      )}
      {shownTab === 'Payroll History' && (
        <PayrollTab payrollItem={payrollItem} payrollStatus={payrollStatus} selectedMonth={month} onViewCalc={viewCalc} />
      )}

      <MachineSyncPrompt mode={syncPrompt} employee={employee} onClose={() => setSyncPrompt(null)} onDone={() => setSyncKey((k) => k + 1)} />
      <EditEmployeeModal
        isOpen={isEditModalOpen} onClose={() => setIsEditModalOpen(false)} employee={employee}
        form={editFormData} setForm={setEditFormData} onSubmit={handleEditSubmit} submitting={submitting} error={actionError}
        originalSalaryRupees={Math.round(baseSalaryPaise / 100)}
      />
      {hasLoans && <AddLoanModal
        isOpen={isLoanModalOpen} onClose={() => setIsLoanModalOpen(false)} employee={employee}
        form={loanFormData} setForm={setLoanFormData} onSubmit={handleAddLoanSubmit} submitting={submitting} error={actionError}
      />}
      <CalcModal
        isOpen={isCalcModalOpen} onClose={() => setIsCalcModalOpen(false)} employee={employee} empCode={empCode}
        selectedMonth={month} config={config} baseSalaryPaise={baseSalaryPaise} dailyRatePaise={dailyRatePaise} item={selectedCalcItem}
      />
      <DeleteEmployeeModal
        isOpen={isDeleteModalOpen} onClose={() => setIsDeleteModalOpen(false)} employee={employee} empCode={empCode}
        onConfirm={handleDeleteConfirm} submitting={submitting} error={actionError}
      />
    </div>
  );
}
