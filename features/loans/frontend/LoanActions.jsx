import React, { useState } from 'react';
import { Pencil, Trash2, Ban } from 'lucide-react';
import { Button, Input, Modal, Textarea } from '../../../src/components/Common';
import { apiRequest } from '../../../src/config/api';
import { useApp } from '../../../src/AppContext';
import { formatIndianCurrency } from '../../../src/utils/formatters';

const ADMIN_ROLES = ['Administrator', 'Super Administrator'];
const toRupees = (paise) => String(Math.round(Number(paise) || 0) / 100);

/** Edit / Delete / Close buttons for one loan (administrators only). Delete is disabled once payroll recorded a deduction. */
export function LoanActions({ loan, size = 'sm', onChanged }) {
  const { user, loanRepayments, refreshAllData } = useApp() || {};
  const [mode, setMode] = useState(null); // 'edit' | 'delete' | 'close'
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!ADMIN_ROLES.includes(user?.role) || !loan) return null;
  const id = loan.id ?? loan.loanId;
  const number = loan.loan_number ?? loan.loanNumber;
  const closed = loan.status === 'Closed';
  const used = (loanRepayments || []).some((r) => r.loan_id === id);
  const stop = (e) => e.stopPropagation();

  const open = (m) => {
    setError('');
    setForm({
      original: toRupees(loan.original_amount ?? loan.orig),
      monthly: toRupees(loan.monthly_deduction ?? loan.monthly),
      start: String(loan.start_date || '').slice(0, 7),
      notes: loan.notes || '',
    });
    setMode(m);
  };
  const run = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); setMode(null); if (refreshAllData) await refreshAllData(); if (onChanged) onChanged(); }
    catch (e) { setError(e?.message || 'Could not complete that.'); }
    finally { setBusy(false); }
  };
  const save = () => {
    const original = Math.round(Number(form.original) * 100);
    const monthly = Math.round(Number(form.monthly) * 100);
    if (!(original > 0) || !(monthly > 0)) { setError('Enter a loan amount and monthly deduction above 0.'); return; }
    if (monthly > original) { setError('Monthly deduction cannot exceed the loan amount.'); return; }
    const body = { original_amount: original, monthly_deduction: monthly, notes: form.notes };
    if (form.start) body.start_month = form.start;
    run(() => apiRequest(`/loans/${id}`, 'PUT', body));
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1" onClick={stop}>
      {!closed && <Button size={size} variant="ghost" icon={Pencil} onClick={() => open('edit')}>Edit</Button>}
      <Button size={size} variant="ghost" icon={Trash2} disabled={used} title={used ? 'Deductions are already recorded in payroll. Close the loan instead.' : undefined} onClick={() => open('delete')}>Delete</Button>
      {!closed && <Button size={size} variant="ghost" icon={Ban} onClick={() => open('close')}>Close loan</Button>}

      <Modal isOpen={mode === 'edit'} onClose={() => setMode(null)} title={`Edit ${number}`}
        footer={(<><Button variant="secondary" onClick={() => setMode(null)}>Cancel</Button><Button loading={busy} onClick={save}>Save changes</Button></>)}>
        <div className="space-y-3 text-[13px]" onClick={stop}>
          <p className="text-[var(--text-2)]">Open Draft payslips for this employee are recalculated with the new values. Finalized payslips are not changed.</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block"><span className="field-label">Loan amount (&#8377;)</span><Input type="number" value={form.original ?? ''} onChange={set('original')} /></label>
            <label className="block"><span className="field-label">Monthly deduction (&#8377;)</span><Input type="number" value={form.monthly ?? ''} onChange={set('monthly')} /></label>
          </div>
          <label className="block"><span className="field-label">Start month</span><Input type="month" value={form.start ?? ''} onChange={set('start')} /></label>
          <label className="block"><span className="field-label">Note</span><Textarea rows={2} value={form.notes ?? ''} onChange={set('notes')} /></label>
          {error && <p className="text-[var(--danger)]" role="alert">{error}</p>}
        </div>
      </Modal>

      <Modal isOpen={mode === 'delete'} onClose={() => setMode(null)} title={`Delete ${number}?`}
        footer={(<><Button variant="secondary" onClick={() => setMode(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={() => run(() => apiRequest(`/loans/${id}`, 'DELETE'))}>Delete loan</Button></>)}>
        <div className="space-y-2 text-[13px]" onClick={stop}>
          <p>This permanently removes the loan of {formatIndianCurrency(loan.original_amount ?? loan.orig ?? 0)}. It has no deductions recorded in payroll. The change is written to the audit log.</p>
          {error && <p className="text-[var(--danger)]" role="alert">{error}</p>}
        </div>
      </Modal>

      <Modal isOpen={mode === 'close'} onClose={() => setMode(null)} title={`Close ${number}?`}
        footer={(<><Button variant="secondary" onClick={() => setMode(null)}>Cancel</Button><Button loading={busy} onClick={() => run(() => apiRequest(`/loans/${id}/close`, 'POST'))}>Close loan</Button></>)}>
        <div className="space-y-2 text-[13px]" onClick={stop}>
          <p>Future payroll deductions for this loan stop. Its repayment history is kept. Open Draft payslips are recalculated.</p>
          {error && <p className="text-[var(--danger)]" role="alert">{error}</p>}
        </div>
      </Modal>
    </span>
  );
}
