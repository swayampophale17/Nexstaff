import express from 'express';
import { writeAudit } from '../../../server/audit.js';
import {
  generateMonthlyPayrollBackend, finalizePayrollRun, lockPayrollRun, getPayrollRun, PayrollValidationError,
  PayrollNotFoundError, PayrollConflictError, getEmployeeDayBreakdown, markPayrollItemPaid, unmarkPayrollItemPaid,
  finalizePayrollItem, unlockPayrollItem, getPayrollItemLoans, setPayrollItemLoanDeductions
} from './payrollLogic.js';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';
import { requireLicenseActive } from '../../../server/licenseService.js';

const router = express.Router();

function currentMonthLocal() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
}

// Known validation errors -> 400; anything unexpected -> logged 500.
function sendError(res, err, label) {
  if (err instanceof PayrollValidationError) {
    return res.status(400).json({ error: err.message });
  }
  if (err instanceof PayrollNotFoundError) return res.status(404).json({ error: err.message });
  if (err instanceof PayrollConflictError) return res.status(409).json({ error: err.message });
  console.error(`[Payroll] ${label}:`, err);
  return res.status(500).json({ error: `${label}. See server log for details.` });
}

// GET /api/payroll?month=YYYY-MM
router.get('/', (req, res) => {
  try {
    const month = req.query.month || currentMonthLocal();
    res.json(getPayrollRun(month));
  } catch (err) {
    sendError(res, err, 'Failed to fetch payroll data');
  }
});

// POST /api/payroll/generate
router.post('/generate', requireLicenseActive, (req, res) => {
  const { month } = req.body;
  if (!month) {
    return res.status(400).json({ error: 'Month parameter (YYYY-MM) is required' });
  }
  try {
    const result = generateMonthlyPayrollBackend(month);
    writeAudit(req.user?.username || null, 'payroll.generate', 'payroll', month, { month });
    res.json(result);
  } catch (err) {
    sendError(res, err, 'Failed to generate payroll');
  }
});

// POST /api/payroll/:month/employees/:id/generate - draft payslip for ONE employee (creates the month's run if missing)
router.post('/:month/employees/:id/generate', requireLicenseActive, (req, res) => {
  const { month, id } = req.params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ error: 'Month must be in YYYY-MM format.' });
  }
  if (!/^\d+$/.test(id)) return res.status(400).json({ error: 'Invalid employee id.' });
  try {
    const result = generateMonthlyPayrollBackend(month, { employeeId: Number(id) });
    writeAudit(req.user?.username || null, 'payroll.generate_employee', 'payroll', month, { month, employeeId: Number(id) });
    const item = result.items.find(i => i.employee_id === Number(id)) || null;
    res.json({ ...result, item });
  } catch (err) {
    sendError(res, err, 'Failed to generate payroll for employee');
  }
});

// GET /api/payroll/:month/employee/:employeeId - day-by-day breakdown for reviewing a month with the employee
router.get('/:month/employee/:employeeId', (req, res) => {
  const { month, employeeId } = req.params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ error: 'Month must be in YYYY-MM format.' });
  }
  try {
    const result = getEmployeeDayBreakdown(month, employeeId);
    if (!result) return res.status(404).json({ error: 'Employee not found.' });
    res.json(result);
  } catch (err) {
    sendError(res, err, 'Failed to build employee day breakdown');
  }
});

// GET /api/payroll/:id/items/:itemId - the item plus its loans (balance, suggestion, amount used) for the review screen
router.get('/:id/items/:itemId', (req, res) => {
  try {
    res.json(getPayrollItemLoans(req.params.id, req.params.itemId));
  } catch (err) {
    sendError(res, err, 'Failed to load payroll item');
  }
});

// PUT /api/payroll/:id/items/:itemId/loan-deductions  { loans: [{ loan_id, amount (paise) }] }  (admin only, Draft items only)
router.put('/:id/items/:itemId/loan-deductions', requireAdmin, (req, res) => {
  try {
    res.json(setPayrollItemLoanDeductions(req.params.id, req.params.itemId, req.body?.loans, req.user?.username || null));
  } catch (err) {
    sendError(res, err, 'Failed to set loan deductions');
  }
});

// POST /api/payroll/:id/items/:itemId/mark-paid  { payment_mode?, payment_note?, paid_at? }
router.post('/:id/items/:itemId/mark-paid', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const item = markPayrollItemPaid(req.params.id, req.params.itemId, {
      paymentMode: body.payment_mode, paymentNote: body.payment_note, paidAt: body.paid_at
    }, req.user?.username || null);
    res.json(item);
  } catch (err) {
    sendError(res, err, 'Failed to mark payslip as paid');
  }
});

// POST /api/payroll/:id/items/:itemId/unmark-paid
router.post(['/:id/items/:itemId/unmark-paid', '/:id/items/:itemId/unmark'], (req, res) => {
  try {
    res.json(unmarkPayrollItemPaid(req.params.id, req.params.itemId, req.user?.username || null));
  } catch (err) {
    sendError(res, err, 'Failed to unmark payslip');
  }
});

// POST /api/payroll/:id/items/:itemId/finalize  (admin only) - locks one employee's payslip and applies their loan repayments
router.post('/:id/items/:itemId/finalize', requireAdmin, requireLicenseActive, (req, res) => {
  try {
    res.json(finalizePayrollItem(req.params.id, req.params.itemId, req.user?.username || null));
  } catch (err) {
    sendError(res, err, 'Failed to finalize payslip');
  }
});

// POST /api/payroll/:id/items/:itemId/unlock  { reason }  (admin only, run must not be Locked)
router.post('/:id/items/:itemId/unlock', requireAdmin, (req, res) => {
  try {
    res.json(unlockPayrollItem(req.params.id, req.params.itemId, req.body?.reason, req.user?.username || null));
  } catch (err) {
    sendError(res, err, 'Failed to unlock payslip');
  }
});

// POST /api/payroll/:id/finalize  ("Finalize all remaining")
router.post('/:id/finalize', requireLicenseActive, (req, res) => {
  const { id } = req.params;
  try {
    const result = finalizePayrollRun(id, req.body.finalizedBy || 'Admin');
    writeAudit(req.user?.username || null, 'payroll.finalize', 'payroll', id, null);
    res.json(result);
  } catch (err) {
    sendError(res, err, 'Failed to finalize payroll run');
  }
});

// POST /api/payroll/:id/lock
router.post('/:id/lock', (req, res) => {
  const { id } = req.params;
  try {
    const result = lockPayrollRun(id);
    writeAudit(req.user?.username || null, 'payroll.lock', 'payroll', id, null);
    res.json(result);
  } catch (err) {
    sendError(res, err, 'Failed to lock payroll run');
  }
});

export default router;
