import express from 'express';
import { get, all, run, transaction } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';
import { generateMonthlyPayrollBackend } from '../../payroll/backend/payrollLogic.js';

const router = express.Router();

const isPaise = (v) => typeof v === 'number' && Number.isSafeInteger(v);

// Accepts a number or numeric string; returns an integer or null when not a whole number.
function toInt(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) && Number.isInteger(n) ? n : null;
}

// Resolve employee by numeric id, or by employee_code string (e.g. "EMP001").
function resolveEmployee(input) {
  if (input === undefined || input === null || input === '') return null;
  const asId = typeof input === 'number' || /^\d+$/.test(String(input).trim()) ? Number(input) : null;
  if (asId !== null) {
    const byId = get(`SELECT id, status FROM employees WHERE id = ?`, [asId]);
    if (byId) return byId;
    // A purely numeric code (e.g. "1001") is still a valid employee_code
    return get(`SELECT id, status FROM employees WHERE employee_code = ?`, [String(input).trim()]) || null;
  }
  return get(`SELECT id, status FROM employees WHERE employee_code = ?`, [String(input).trim()]) || null;
}

function nextLoanNumber() {
  const rows = all(`SELECT loan_number FROM loans`);
  let max = 0;
  for (const r of rows) {
    const m = /^LN(\d+)$/.exec(r.loan_number || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `LN${String(max + 1).padStart(3, '0')}`;
}

function normalizeStartDate(startDate, startMonth) {
  const d = startDate || (startMonth ? `${startMonth}-01` : null);
  if (!d) return new Date().toISOString().split('T')[0].slice(0, 8) + '01';
  if (/^\d{4}-\d{2}$/.test(d)) return `${d}-01`;
  return d;
}

// GET /api/loans
router.get('/', (req, res) => {
  try {
    const loans = all(`SELECT * FROM loans ORDER BY id DESC`);
    const repayments = all(`SELECT * FROM loan_repayments ORDER BY id DESC`);
    res.json({ loans, repayments });
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch loans: ${err.message}` });
  }
});

// POST /api/loans
router.post('/', (req, res) => {
  const body = req.body || {};
  try {
    const empInput = body.employee_id ?? body.employeeId ?? body.employee_code ?? body.employeeCode;
    const origInput = body.original_amount ?? body.originalAmount;
    const dedInput = body.monthly_deduction ?? body.monthlyDeduction;
    const sDate = normalizeStartDate(body.start_date || body.startDate, body.start_month || body.startMonth);

    if (empInput === undefined || empInput === null || empInput === '') {
      return res.status(400).json({ error: 'Employee is required for loan creation.' });
    }

    const origPaise = toInt(origInput);
    const dedPaise = toInt(dedInput);
    if (origPaise === null || dedPaise === null || !isPaise(origPaise) || !isPaise(dedPaise)) {
      return res.status(400).json({ error: 'Loan amount and monthly deduction must be whole numbers (paise).' });
    }
    if (origPaise <= 0 || dedPaise <= 0) {
      return res.status(400).json({ error: 'Loan amount and monthly deduction must be greater than 0.' });
    }
    if (dedPaise > origPaise) {
      return res.status(400).json({ error: 'Monthly deduction cannot exceed the loan amount.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sDate) || Number.isNaN(Date.parse(sDate))) {
      return res.status(400).json({ error: 'Invalid loan start date.' });
    }

    const emp = resolveEmployee(empInput);
    if (!emp) {
      return res.status(404).json({ error: 'Employee not found. Please select a valid employee.' });
    }

    const create = transaction(() => {
      const loanNum = nextLoanNumber();
      const info = run(
        `INSERT INTO loans (loan_number, employee_id, original_amount, monthly_deduction, amount_repaid, start_date, status, notes)
         VALUES (?, ?, ?, ?, 0, ?, 'Active', ?)`,
        [loanNum, emp.id, origPaise, dedPaise, sDate, body.notes || '']
      );
      return get(`SELECT * FROM loans WHERE id = ?`, [info.lastInsertRowid]);
    });
    res.status(201).json(create());
  } catch (err) {
    res.status(500).json({ error: `Failed to add loan: ${err.message}` });
  }
});

// A loan change re-runs the employee's open Draft payslips so they pick up the new amount / start / closure.
function recalcDrafts(employeeId) {
  const months = all(
    `SELECT DISTINCT p.month AS month FROM payroll_items i JOIN payrolls p ON p.id = i.payroll_id
      WHERE i.employee_id = ? AND i.status = 'Draft' AND p.status NOT IN ('Finalized', 'Locked') ORDER BY p.month`, [employeeId]);
  const done = [];
  for (const { month } of months) {
    try { generateMonthlyPayrollBackend(month, { employeeId }); done.push(month); } catch { /* a run that cannot be regenerated is left as it is */ }
  }
  return done;
}
const deductionsOf = (loanId) => get(`SELECT COUNT(*) AS n, COALESCE(SUM(deduction_amount), 0) AS total FROM loan_repayments WHERE loan_id = ?`, [loanId]);

// PUT /api/loans/:id  { original_amount, monthly_deduction, start_date | start_month, notes } (paise)
router.put('/:id', requireAdmin, (req, res) => {
  try {
    const loan = get(`SELECT * FROM loans WHERE id = ?`, [Number(req.params.id)]);
    if (!loan) return res.status(404).json({ error: 'Loan not found.' });
    if (loan.status === 'Closed') return res.status(409).json({ error: 'This loan is closed and cannot be edited.' });
    const b = req.body || {};
    const orig = b.original_amount !== undefined || b.originalAmount !== undefined ? toInt(b.original_amount ?? b.originalAmount) : loan.original_amount;
    const ded = b.monthly_deduction !== undefined || b.monthlyDeduction !== undefined ? toInt(b.monthly_deduction ?? b.monthlyDeduction) : loan.monthly_deduction;
    const sDate = b.start_date || b.startDate || b.start_month || b.startMonth ? normalizeStartDate(b.start_date || b.startDate, b.start_month || b.startMonth) : loan.start_date;
    const notes = b.notes !== undefined ? String(b.notes ?? '') : loan.notes;
    if (orig === null || ded === null || !isPaise(orig) || !isPaise(ded) || orig <= 0 || ded <= 0) return res.status(400).json({ error: 'Loan amount and monthly deduction must be whole numbers (paise) above 0.' });
    if (ded > orig) return res.status(400).json({ error: 'Monthly deduction cannot exceed the loan amount.' });
    if (orig < (Number(loan.amount_repaid) || 0)) return res.status(400).json({ error: 'The loan amount cannot be less than what is already repaid.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sDate) || Number.isNaN(Date.parse(sDate))) return res.status(400).json({ error: 'Invalid loan start date.' });
    const status = orig - (Number(loan.amount_repaid) || 0) > 0 ? 'Active' : 'Completed';
    let recalculated = [];
    transaction(() => {
      run(`UPDATE loans SET original_amount = ?, monthly_deduction = ?, start_date = ?, notes = ?, status = ? WHERE id = ?`, [orig, ded, sDate, notes, status, loan.id]);
      writeAudit(req, 'loan.edit', 'loan', loan.id, {
        loan_number: loan.loan_number,
        old: { original_amount: loan.original_amount, monthly_deduction: loan.monthly_deduction, start_date: loan.start_date, notes: loan.notes },
        new: { original_amount: orig, monthly_deduction: ded, start_date: sDate, notes }
      });
      recalculated = recalcDrafts(loan.employee_id);
    })();
    res.json({ loan: get(`SELECT * FROM loans WHERE id = ?`, [loan.id]), recalculated });
  } catch (err) {
    res.status(500).json({ error: `Failed to edit loan: ${err.message}` });
  }
});

// POST /api/loans/:id/close  stops future deductions, keeps the history
router.post('/:id/close', requireAdmin, (req, res) => {
  try {
    const loan = get(`SELECT * FROM loans WHERE id = ?`, [Number(req.params.id)]);
    if (!loan) return res.status(404).json({ error: 'Loan not found.' });
    if (loan.status === 'Closed') return res.status(409).json({ error: 'This loan is already closed.' });
    let recalculated = [];
    transaction(() => {
      run(`UPDATE loans SET status = 'Closed' WHERE id = ?`, [loan.id]);
      run(`DELETE FROM payroll_loan_overrides WHERE loan_id = ?`, [loan.id]);
      writeAudit(req, 'loan.close', 'loan', loan.id, { loan_number: loan.loan_number, previous_status: loan.status, outstanding: loan.original_amount - (loan.amount_repaid || 0) });
      recalculated = recalcDrafts(loan.employee_id);
    })();
    res.json({ loan: get(`SELECT * FROM loans WHERE id = ?`, [loan.id]), recalculated });
  } catch (err) {
    res.status(500).json({ error: `Failed to close loan: ${err.message}` });
  }
});

// DELETE /api/loans/:id  only while no payroll deduction has been recorded for it
router.delete('/:id', requireAdmin, (req, res) => {
  try {
    const loan = get(`SELECT * FROM loans WHERE id = ?`, [Number(req.params.id)]);
    if (!loan) return res.status(404).json({ error: 'Loan not found.' });
    const d = deductionsOf(loan.id);
    if (d.n > 0) return res.status(409).json({ error: `${loan.loan_number} already has ${d.n} deduction(s) recorded in payroll, so it cannot be deleted. Close the loan instead to stop future deductions.`, canClose: true });
    let recalculated = [];
    transaction(() => {
      run(`DELETE FROM payroll_loan_overrides WHERE loan_id = ?`, [loan.id]);
      run(`DELETE FROM loans WHERE id = ?`, [loan.id]);
      writeAudit(req, 'loan.delete', 'loan', loan.id, { ...loan });
      recalculated = recalcDrafts(loan.employee_id);
    })();
    res.json({ success: true, recalculated });
  } catch (err) {
    res.status(500).json({ error: `Failed to delete loan: ${err.message}` });
  }
});

export default router;
