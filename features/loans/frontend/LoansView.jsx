import React, { useState, useMemo } from 'react';
import { useApp } from '../../../src/AppContext';
import { PageHeader, Button, KpiCard, DataTable, StatusBadge, ProgressBar, Card, EmptyState, Modal } from '../../../src/components/Common';
import { Plus, Wallet, TrendingDown, CheckCircle2, Receipt, History } from 'lucide-react';
import { LoanModal } from './LoanModal';
import { LoanActions } from './LoanActions';
import { LoanHistoryTable } from './LoanHistoryTable';
import { formatIndianCurrency, formatDate, formatMonthLabel } from '../../../src/utils/formatters';

export function LoansView() {
  const { loans, loanRepayments, employees, selectedMonth } = useApp();
  const [isLoanModalOpen, setIsLoanModalOpen] = useState(false);
  const [historyLoan, setHistoryLoan] = useState(null);

  const empById = useMemo(() => new Map((employees || []).map(e => [e.id, e])), [employees]);
  const nameOf = (id) => empById.get(id)?.name || `Employee #${id}`;

  // Active loans first, then completed ones (so a finished loan stays visible with its real status)
  const loanRows = useMemo(() => [...(loans || [])]
    .sort((a, b) => {
      const ra = a.status === 'Active' ? 0 : 1;
      const rb = b.status === 'Active' ? 0 : 1;
      return ra - rb || b.id - a.id;
    })
    .map(loan => {
      const orig = Number(loan.original_amount ?? loan.originalAmount ?? 0);
      const repaid = Number(loan.amount_repaid ?? loan.amountRepaid ?? 0);
      const monthly = Number(loan.monthly_deduction ?? loan.monthlyDeduction ?? 0);
      return {
        ...loan,
        empName: nameOf(loan.employee_id),
        orig, repaid, monthly,
        outstanding: Math.max(0, orig - repaid),
        progress: orig ? Math.min(100, Math.round((repaid / orig) * 100)) : 100,
      };
    }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [loans, empById]);

  const loanById = new Map((loans || []).map(l => [l.id, l]));

  const repRows = useMemo(() => (loanRepayments || []).map(rep => {
    const emp = empById.get(rep.employee_id);
    const code = emp ? (emp.employee_code || emp.employeeId) : null;
    return {
      ...rep,
      empLabel: `${emp ? emp.name : `Employee #${rep.employee_id}`}${code ? ` (${code})` : ''}`,
      deduction: rep.deduction_amount ?? rep.deductionAmount ?? 0,
      balance: rep.balance_after ?? rep.balanceAfter ?? 0,
      loanStatus: loanById.get(rep.loan_id)?.status || 'Active',
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [loanRepayments, empById, loans]);

  const activeLoans = loanRows.filter(l => l.status === 'Active');
  const totalOutstanding = activeLoans.reduce((s, l) => s + l.outstanding, 0);
  const recoveredThisMonth = repRows
    .filter(r => r.month === selectedMonth)
    .reduce((s, r) => s + Number(r.deduction || 0), 0);

  const loanColumns = [
    {
      key: 'empName', header: 'Employee', sortable: true,
      render: (l) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-[var(--text)]">{l.empName}</div>
          <div className="truncate text-xs text-[var(--text-3)]">{l.loan_number} &middot; Started {formatDate(l.start_date, { fallback: l.start_date || '—' })}</div>
        </div>
      ),
      csv: (l) => l.empName,
    },
    { key: 'orig', header: 'Original', numeric: true, sortable: true, render: (l) => formatIndianCurrency(l.orig), csv: (l) => l.orig / 100 },
    { key: 'monthly', header: 'Monthly', numeric: true, sortable: true, render: (l) => formatIndianCurrency(l.monthly), csv: (l) => l.monthly / 100 },
    { key: 'repaid', header: 'Repaid', numeric: true, sortable: true, render: (l) => formatIndianCurrency(l.repaid), csv: (l) => l.repaid / 100 },
    { key: 'outstanding', header: 'Outstanding', numeric: true, sortable: true, render: (l) => formatIndianCurrency(l.outstanding), csv: (l) => l.outstanding / 100 },
    {
      key: 'progress', header: 'Progress', sortable: true, width: 170,
      render: (l) => (
        <div className="flex items-center gap-2">
          <ProgressBar className="min-w-[80px] flex-1" value={l.progress} tone={l.progress >= 100 ? 'success' : 'primary'} />
          <span className="w-9 text-right text-xs tabular-nums text-[var(--text-2)]">{l.progress}%</span>
        </div>
      ),
      csv: (l) => `${l.progress}%`,
    },
    { key: 'status', header: 'Status', sortable: true, render: (l) => <StatusBadge status={l.status} size="sm" /> },
    {
      key: 'history', header: '', align: 'right',
      render: (l) => <Button size="sm" variant="ghost" icon={History} onClick={(e) => { e.stopPropagation(); setHistoryLoan(l); }}>History</Button>,
      csv: () => '',
    },
    { key: 'actions', header: '', align: 'right', render: (l) => <LoanActions loan={l} />, csv: () => '' },
  ];

  // Month-by-month deductions of the loan whose history is open (oldest first)
  const historyRows = historyLoan
    ? repRows.filter((r) => r.loan_id === historyLoan.id).sort((a, b) => String(a.month).localeCompare(String(b.month)))
    : [];

  const repColumns = [
    { key: 'empLabel', header: 'Employee', sortable: true },
    { key: 'month', header: 'Payroll month', sortable: true, render: (r) => formatMonthLabel(r.month, { fallback: r.month }) },
    { key: 'deduction', header: 'Deduction', numeric: true, sortable: true, render: (r) => formatIndianCurrency(r.deduction), csv: (r) => r.deduction / 100 },
    { key: 'balance', header: 'Outstanding balance', numeric: true, sortable: true, render: (r) => formatIndianCurrency(r.balance), csv: (r) => r.balance / 100 },
    { key: 'loanStatus', header: 'Status', render: (r) => <StatusBadge status={r.loanStatus} size="sm" /> },
  ];

  return (
    <div className="min-w-0 space-y-6 pb-10">
      <PageHeader
        title="Loans"
        subtitle="Employee loan accounts, monthly payroll deductions and repayment history."
        actions={<Button icon={Plus} onClick={() => setIsLoanModalOpen(true)}>Add Loan</Button>}
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
        <KpiCard label="Active loans" value={activeLoans.length} icon={Wallet} hint={`${loanRows.length} in total`} />
        <KpiCard label="Outstanding" value={formatIndianCurrency(totalOutstanding)} icon={TrendingDown} hint="Across active loans" />
        <KpiCard label="Recovered this month" value={formatIndianCurrency(recoveredThisMonth)} icon={CheckCircle2} hint={formatMonthLabel(selectedMonth)} />
      </div>

      <section className="min-w-0 space-y-3">
        <h2 className="text-base font-semibold text-[var(--text)]">Employee loans</h2>
        <DataTable
          columns={loanColumns}
          rows={loanRows}
          searchable
          searchPlaceholder="Search loans..."
          pageSize={10}
          exportName="loans"
          emptyTitle="No loans yet"
          emptyDescription="Add a loan to start tracking payroll deductions."
        />
      </section>

      <section className="min-w-0 space-y-3">
        <h2 className="text-base font-semibold text-[var(--text)]">Repayment log</h2>
        {repRows.length === 0 ? (
          <Card>
            <EmptyState icon={Receipt} title="No repayments recorded" description="Deductions appear here once payroll is processed for an active loan." />
          </Card>
        ) : (
          <DataTable columns={repColumns} rows={repRows} pageSize={10} exportName="loan-repayments" />
        )}
      </section>

      <Modal
        isOpen={Boolean(historyLoan)}
        onClose={() => setHistoryLoan(null)}
        size="lg"
        title={historyLoan ? `${historyLoan.loan_number} - ${historyLoan.empName}` : 'Loan history'}
        footer={<Button variant="secondary" onClick={() => setHistoryLoan(null)}>Close</Button>}
      >
        {historyLoan && (
          <div className="space-y-3 text-[13px]">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div><div className="text-[11px] uppercase text-[var(--text-3)]">Original</div><div className="font-medium tabular-nums">{formatIndianCurrency(historyLoan.orig)}</div></div>
              <div><div className="text-[11px] uppercase text-[var(--text-3)]">Monthly</div><div className="font-medium tabular-nums">{formatIndianCurrency(historyLoan.monthly)}</div></div>
              <div><div className="text-[11px] uppercase text-[var(--text-3)]">Repaid</div><div className="font-medium tabular-nums">{formatIndianCurrency(historyLoan.repaid)}</div></div>
              <div><div className="text-[11px] uppercase text-[var(--text-3)]">Outstanding</div><div className="font-medium tabular-nums">{formatIndianCurrency(historyLoan.outstanding)}</div></div>
            </div>
            <LoanHistoryTable repayments={historyRows} />
          </div>
        )}
      </Modal>

      <LoanModal isOpen={isLoanModalOpen} onClose={() => setIsLoanModalOpen(false)} />
    </div>
  );
}
