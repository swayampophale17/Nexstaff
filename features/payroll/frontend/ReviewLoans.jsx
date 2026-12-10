import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Card, Badge, Input } from '../../../src/components/Common';
import { apiRequest } from '../../../src/config/api';
import { formatIndianCurrency } from '../../../src/utils/formatters';
import { rupeesToPaise, paiseToRupeeText } from './reviewCore';
import { useApp } from '../../../src/AppContext';
import { LoanHistoryTable } from '../../loans/frontend/LoanHistoryTable';
import { LoanActions } from '../../loans/frontend/LoanActions';

/** Active loans with an editable "Deduct this month" box per loan. Saving stores a manual override for the Draft payslip. */
export function ReviewLoans({ payrollId, itemId, loans, capacityPaise, canEdit, isAdmin, onSaved, onReload }) {
  const [texts, setTexts] = useState({});
  const pending = useRef(null); // payload of an edit not yet sent (flushed on leaving the page)
  const { loanRepayments } = useApp() || {};
  const [openHistory, setOpenHistory] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fmt = formatIndianCurrency;

  // Re-seed the boxes whenever the server's numbers change (after a save, recalculation or another payslip)
  const sig = loans.map((l) => `${l.loanId}:${l.amountPaise}`).join('|');
  useEffect(() => {
    if (pending.current) return; // the user has typed since: keep their text, it is about to be saved
    setTexts(Object.fromEntries(loans.map((l) => [l.loanId, paiseToRupeeText(l.amountPaise)])));
    setError('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, itemId]);

  const parsed = useMemo(() => loans.map((l) => ({ loan: l, paise: rupeesToPaise(texts[l.loanId]) })), [loans, texts]);
  const total = parsed.reduce((a, p) => a + (p.paise || 0), 0);
  const dirty = parsed.some((p) => p.paise !== p.loan.amountPaise);
  const editable = canEdit && isAdmin;

  const problem = (() => {
    for (const { loan, paise } of parsed) {
      if (paise === null) return `Enter a valid amount for ${loan.loanNumber}.`;
      if (paise > loan.remainingPaise) return `${loan.loanNumber}: cannot deduct more than the remaining ${fmt(loan.remainingPaise)}.`;
    }
    if (total > capacityPaise) return `Total ${fmt(total)} would make net pay negative (at most ${fmt(capacityPaise)}).`;
    return '';
  })();

  // Auto-save: a valid edit is sent 500 ms after the last keystroke; leaving the page sends a pending one straight away
  useEffect(() => {
    if (!editable || !dirty || problem) { pending.current = null; return undefined; }
    setSaved(false);
    pending.current = { url: `/payroll/${payrollId}/items/${itemId}/loan-deductions`, body: changed() };
    const timer = setTimeout(() => { save(); }, 500);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texts]);
  useEffect(() => () => {
    const p = pending.current;
    if (p) { pending.current = null; apiRequest(p.url, 'PUT', p.body).catch(() => {}); }
  }, []);
  const changed = () => ({ loans: parsed.filter((p) => p.paise !== p.loan.amountPaise).map((p) => ({ loan_id: p.loan.loanId, amount: p.paise })) }); // only the changed loans
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setBusy(true); setError(''); pending.current = null;
    try {
      const res = await apiRequest(`/payroll/${payrollId}/items/${itemId}/loan-deductions`, 'PUT', changed());
      setSaved(true); setBusy(false); // stored; the refresh below can take a moment
      await onSaved(res);
    } catch (e) {
      setError(e?.message || 'Could not save the loan deductions.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Loans" className="mb-4" actions={loans.length > 0 && <Badge tone="neutral">This month {fmt(total)}</Badge>}>
      {loans.length === 0 ? (
        <p className="text-[13px] text-[var(--text-2)]">No active loans for this employee this month.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-[11px] uppercase text-[var(--text-3)]">
                <th className="py-1.5 pr-3 font-medium">Loan</th>
                <th className="py-1.5 pr-3 text-right font-medium">Original</th>
                <th className="py-1.5 pr-3 text-right font-medium">Repaid</th>
                <th className="py-1.5 pr-3 text-right font-medium">Remaining</th>
                <th className="py-1.5 pr-3 text-right font-medium">Suggested</th>
                <th className="py-1.5 text-right font-medium">Deduct this month {'₹'}</th>
              </tr>
            </thead>
            <tbody>
              {parsed.map(({ loan, paise }) => ([
                <tr key={loan.loanId} className="border-t border-[var(--border)]">
                  <td className="py-2 pr-3 font-mono">
                    {loan.loanNumber}
                    <button type="button" className="ml-2 font-sans text-[11px] text-[var(--primary-text)] underline" onClick={() => setOpenHistory(openHistory === loan.loanId ? null : loan.loanId)}>History</button>
                    {loan.overridden && <Badge tone="primary" size="sm" className="ml-2">Manual</Badge>}
                    {canEdit && <LoanActions loan={{ id: loan.loanId, loan_number: loan.loanNumber, original_amount: loan.originalPaise, monthly_deduction: loan.suggestedPaise, status: 'Active' }} onChanged={onReload} />}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmt(loan.originalPaise)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmt(loan.repaidPaise)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmt(loan.remainingPaise)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-[var(--text-2)]">{fmt(loan.suggestedPaise)}</td>
                  <td className="py-2 text-right">
                    {editable ? (
                      <div className="ml-auto flex w-40 flex-col items-end gap-0.5">
                        <Input
                          inputMode="decimal"
                          className="w-full text-right tabular-nums"
                          aria-label={`Deduct this month for ${loan.loanNumber}`}
                          value={texts[loan.loanId] ?? ''}
                          invalid={paise === null || paise > loan.remainingPaise}
                          onChange={(e) => setTexts((t) => ({ ...t, [loan.loanId]: e.target.value }))}
                        />
                        {paise !== loan.suggestedPaise && (
                          <button
                            type="button"
                            className="whitespace-nowrap text-[11px] text-[var(--primary-text)] underline"
                            onClick={() => setTexts((t) => ({ ...t, [loan.loanId]: paiseToRupeeText(loan.suggestedPaise) }))}
                          >
                            Use suggested
                          </button>
                        )}
                      </div>
                    ) : (
                      <span className="font-semibold tabular-nums">{fmt(loan.amountPaise)}</span>
                    )}
                  </td>
                </tr>,
                openHistory === loan.loanId && (
                  <tr key={`h${loan.loanId}`}>
                    <td colSpan={6} className="bg-[var(--surface-2)] px-3 py-2">
                      <LoanHistoryTable repayments={(loanRepayments || []).filter((r) => r.loan_id === loan.loanId)} />
                    </td>
                  </tr>
                ),
              ]))}
            </tbody>
          </table>
        </div>
      )}
      {loans.length > 0 && editable && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="text-[12px] font-medium text-[var(--text-2)]" role="status">{busy ? 'Saving...' : dirty ? (problem ? 'Not saved' : 'Saving...') : saved ? 'Saved' : 'Changes save automatically'}</span>
          <span className="text-[12px] text-[var(--text-3)]">Up to {fmt(capacityPaise)} can be deducted without net pay going below zero.</span>
        </div>
      )}
      {loans.length > 0 && !canEdit && <p className="mt-2 text-[12px] text-[var(--text-3)]">Finalized payslip: loan amounts are locked.</p>}
      {loans.length > 0 && canEdit && !isAdmin && <p className="mt-2 text-[12px] text-[var(--text-3)]">Only an administrator can change loan deductions.</p>}
      {(dirty && problem) && <p className="mt-2 text-[13px] text-[var(--danger)]" role="alert">{problem}</p>}
      {error && <p className="mt-2 text-[13px] text-[var(--danger)]" role="alert">{error}</p>}
    </Card>
  );
}
