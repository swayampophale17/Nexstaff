import React, { useState } from 'react';
import { useApp } from '../../../src/AppContext';
import { Modal, Button, Input, Select, Textarea } from '../../../src/components/Common';
import { Calculator } from 'lucide-react';
import { estimateLoanDuration } from './loansCore';
import { formatIndianCurrency } from '../../../src/utils/formatters';

export function LoanModal({ isOpen, onClose }) {
  const { employees, addLoan, selectedMonth } = useApp();

  // Only active employees can be given a new loan; the select value is the numeric employees.id
  const activeEmployees = (employees || []).filter(emp => (emp.status || 'Active') === 'Active');

  const [chosenEmployeeId, setChosenEmployeeId] = useState('');
  const [originalAmount, setOriginalAmount] = useState(50000);
  const [monthlyDeduction, setMonthlyDeduction] = useState(5000);
  const [startMonth, setStartMonth] = useState(selectedMonth);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const employeeId = activeEmployees.some(emp => String(emp.id) === String(chosenEmployeeId))
    ? chosenEmployeeId
    : (activeEmployees[0]?.id ?? '');

  // Input numbers converted to Integer Paise (₹1 = 100 Paise)
  const numAmountPaise = Math.round((Number(originalAmount) || 0) * 100);
  const numDeductionPaise = Math.round((Number(monthlyDeduction) || 0) * 100);
  const estimatedMonths = estimateLoanDuration(numAmountPaise, numDeductionPaise);

  const handleClose = () => {
    setError('');
    onClose();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (employeeId === '' || numAmountPaise <= 0 || numDeductionPaise <= 0) {
      setError('Select an employee and enter a loan amount and monthly deduction greater than 0.');
      return;
    }
    if (numDeductionPaise > numAmountPaise) {
      setError('Monthly deduction cannot exceed the loan amount.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      await addLoan({
        employeeId: Number(employeeId),
        originalAmount: numAmountPaise,
        monthlyDeduction: numDeductionPaise,
        startMonth,
        notes
      });
      setNotes('');
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to save loan.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Add Employee Loan"
      footer={(
        <>
          <Button variant="secondary" onClick={handleClose}>Cancel</Button>
          <Button type="submit" form="loan-form" loading={submitting}>{submitting ? 'Saving...' : 'Save Loan'}</Button>
        </>
      )}
    >
      <form id="loan-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div role="alert" className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-[13px] font-medium text-[var(--danger)]">
            {error}
          </div>
        )}
        <div>
          <label className="field-label">Employee</label>
          <Select value={employeeId} onChange={(e) => setChosenEmployeeId(e.target.value)} required>
            {activeEmployees.map(emp => {
              const code = emp.employee_code || emp.employeeId || `EMP${emp.id}`;
              const sal = emp.current_salary ?? emp.currentSalary ?? 0;
              return (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({code}) - {formatIndianCurrency(sal)}/mo
                </option>
              );
            })}
          </Select>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="field-label">Loan Amount (&#8377;)</label>
            <Input type="number" value={originalAmount} onChange={(e) => setOriginalAmount(e.target.value)} placeholder="50000" required />
          </div>
          <div>
            <label className="field-label">Monthly Deduction (&#8377;)</label>
            <Input type="number" value={monthlyDeduction} onChange={(e) => setMonthlyDeduction(e.target.value)} placeholder="5000" required />
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--primary-soft)] p-3">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--primary-text)]">
            <Calculator className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <span className="block text-xs text-[var(--text-2)]">Estimated repayment period</span>
            <span className="text-sm font-semibold text-[var(--text)]">
              {estimatedMonths > 0 ? `${estimatedMonths} months` : 'Enter valid deduction amount'}
            </span>
          </div>
        </div>

        <div>
          <label className="field-label">Start Month</label>
          <Input type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} required />
        </div>

        <div>
          <label className="field-label">Notes (Optional)</label>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Personal advance, medical, etc." />
        </div>
      </form>
    </Modal>
  );
}
