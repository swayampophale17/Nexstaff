import React from 'react';
import { Modal, Button, Input, Select, StatusBadge } from '../../../src/components/Common';
import { Trash2, AlertCircle } from 'lucide-react';
import { formatIndianCurrency } from '../../../src/utils/formatters';
import { DefList } from './ProfileParts';

function ErrorBox({ children }) {
  if (!children) return null;
  return (
    <div role="alert" className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-[13px] font-medium text-[var(--danger)]">
      {children}
    </div>
  );
}

const Field = ({ label, children }) => (
  <div>
    <label className="field-label">{label}</label>
    {children}
  </div>
);

export function EditEmployeeModal({ isOpen, onClose, employee, form, setForm, onSubmit, submitting, error, originalSalaryRupees }) {
  const salaryChanged = originalSalaryRupees !== undefined && Number(form.salaryRupees) !== Number(originalSalaryRupees);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Edit profile - ${employee.name}`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="edit-employee-form" loading={submitting}>{submitting ? 'Saving...' : 'Save changes'}</Button>
        </>
      )}
    >
      <form id="edit-employee-form" onSubmit={onSubmit} className="space-y-4">
        <ErrorBox>{error}</ErrorBox>
        <Field label="Full name"><Input value={form.name} onChange={set('name')} required /></Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Department">
            <Select value="General" onChange={set('department')}>
              <option value="General">General</option>
            </Select>
          </Field>
          <Field label="Designation"><Input value={form.designation} onChange={set('designation')} required /></Field>
        </div>
        <div>
          <Field label="Type">
            <Select value={form.employee_type || 'Staff'} onChange={set('employee_type')}>
              {['Staff', 'Owner', 'Admin'].map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
          <p className="field-hint">Owner: full attendance tracking, excluded from payroll.</p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Monthly base salary (&#8377;)"><Input type="number" value={form.salaryRupees} onChange={set('salaryRupees')} required /></Field>
          <Field label="Phone number"><Input value={form.phone} onChange={set('phone')} /></Field>
        </div>
        {salaryChanged && (
          <div>
            <Field label="Salary effective from *"><Input type="date" value={form.effectiveDate || ''} onChange={set('effectiveDate')} required /></Field>
            <p className="field-hint">The new salary applies to payroll from this date; earlier months keep the old salary.</p>
          </div>
        )}
        <Field label="Employment status">
          <Select value={form.status} onChange={set('status')}>
            <option value="Active">Active</option>
            <option value="On Leave">On Leave</option>
            <option value="Inactive">Inactive</option>
          </Select>
        </Field>
        <div>
          <Field label="Joining date (optional)"><Input type="date" value={form.joiningDate || ''} onChange={set('joiningDate')} max={new Date().toISOString().slice(0, 10)} /></Field>
          <p className="field-hint">Leave empty if unknown. Payroll is pro-rated by joining date only when it is set.</p>
        </div>
        <div>
          <Field label="Relieving date (optional)"><Input type="date" value={form.relievingDate || ''} onChange={set('relievingDate')} /></Field>
          {form.status === 'Inactive' && !form.relievingDate && (
            <p className="field-hint">Tip: set a relieving date so payroll stops after the employee's last working day.</p>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function AddLoanModal({ isOpen, onClose, employee, form, setForm, onSubmit, submitting, error }) {
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Add loan - ${employee.name}`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="profile-loan-form" loading={submitting}>{submitting ? 'Saving...' : 'Create loan'}</Button>
        </>
      )}
    >
      <form id="profile-loan-form" onSubmit={onSubmit} className="space-y-4">
        <ErrorBox>{error}</ErrorBox>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Original loan amount (&#8377;)"><Input type="number" value={form.originalAmountRupees} onChange={set('originalAmountRupees')} required /></Field>
          <Field label="Monthly deduction (&#8377;)"><Input type="number" value={form.monthlyDeductionRupees} onChange={set('monthlyDeductionRupees')} required /></Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Start payroll month"><Input type="month" value={form.startDate} onChange={set('startDate')} required /></Field>
          <Field label="Notes / reason"><Input value={form.notes} onChange={set('notes')} /></Field>
        </div>
      </form>
    </Modal>
  );
}

export function CalcModal({ isOpen, onClose, employee, empCode, selectedMonth, config, baseSalaryPaise, dailyRatePaise, item }) {
  const m = (k) => (item ? formatIndianCurrency(item[k]) : '—');
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Salary calculation - ${employee.name}`}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <div className="space-y-4">
        <DefList items={[
          ['Employee', `${employee.name} (${empCode})`],
          ['Payroll month', selectedMonth],
          ['Daily rate method', config.dailySalaryMethod || 'Fixed 30 Days'],
          ['Base salary', formatIndianCurrency(baseSalaryPaise)],
          ['Daily salary rate', dailyRatePaise !== null ? formatIndianCurrency(dailyRatePaise) : '—'],
        ]} />
        <div>
          <h4 className="mb-2 text-sm font-semibold text-[var(--text)]">Calculation</h4>
          <div className="space-y-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-xs text-[var(--text)]">
            <p>Gross: {m('grossSalary')}</p>
            <p>Attendance deduction: {m('attendanceDeduction')}</p>
            <p>Half-day deduction: {m('halfDayDeduction')}</p>
            <p>Loan deduction: {m('loanDeduction')}</p>
            <p>Net salary: {m('netSalary')}</p>
            {item && item.details && item.details.formula && (
              <p className="pt-1 text-[var(--text-3)]">{item.details.formula}</p>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function DeleteEmployeeModal({ isOpen, onClose, employee, empCode, onConfirm, submitting, error }) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Delete employee ${employee.name}?`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" icon={Trash2} loading={submitting} onClick={onConfirm}>{submitting ? 'Deleting...' : 'Confirm delete'}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <ErrorBox>{error}</ErrorBox>
        <div className="flex items-start gap-3 rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-[13px] text-[var(--text)]">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-[var(--danger)]" />
          <p>
            Are you sure you want to delete <strong>{employee.name}</strong> ({empCode})? If this employee has finalized or locked payroll,
            they will be set to Inactive and kept so past payroll records stay intact. Otherwise the employee is permanently deleted
            together with their attendance records and loans.
          </p>
        </div>
        <DefList items={[
          ['Employee name', employee.name],
          ['Department & designation', `${employee.department} · ${employee.designation}`],
          ['Current status', <StatusBadge key="s" status={employee.status || 'Active'} size="sm" />],
        ]} />
      </div>
    </Modal>
  );
}
