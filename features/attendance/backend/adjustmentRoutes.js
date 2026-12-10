import express from 'express';
import { get, all, run } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';
import { isEmployeeMonthClosed } from '../../payroll/backend/payrollLogic.js';
import { toMinutes } from './scheduleUtils.js';

const router = express.Router();

const ADMIN_ROLES = ['Administrator', 'Super Administrator'];
const BASE_STATUSES = ['Present', 'Half Day', 'Absent', 'On Duty', 'Outstation', 'Holiday'];
const isAdmin = (req) => Boolean(req.user && ADMIN_ROLES.includes(req.user.role));

function validDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Canonical status name (base statuses or any configured leave type), or null. */
function canonicalStatus(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  if (!t) return null;
  const base = BASE_STATUSES.find(s => s.toLowerCase() === t);
  if (base) return base;
  const lt = get(`SELECT name FROM leave_types WHERE lower(name) = ?`, [t]);
  return lt ? lt.name : null;
}

function normTime(v) {
  if (v === undefined || v === null || String(v).trim() === '') return { value: null };
  const m = toMinutes(v);
  if (m === null) return { error: true };
  return { value: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` };
}

const closedMsg = (month) => `Payroll for ${month} is Finalized/Locked for this employee; attendance adjustments for that month can no longer change. Unlock the employee's payslip first.`;

// GET /api/attendance/adjustments?month=YYYY-MM&employee=<id|code>&status=<approval status>
router.get('/', (req, res) => {
  try {
    const { month, employee, status } = req.query;
    const where = [];
    const params = [];
    if (month !== undefined) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))) return res.status(400).json({ error: 'Invalid month. Use YYYY-MM.' });
      where.push('a.date >= ? AND a.date <= ?');
      params.push(`${month}-01`, `${month}-31`);
    }
    if (employee !== undefined && employee !== '') {
      where.push('(a.employee_id = ? OR e.employee_code = ?)');
      params.push(Number(employee) || -1, String(employee));
    }
    if (status !== undefined && status !== '') {
      const st = ['Pending', 'Approved', 'Rejected'].find(s => s.toLowerCase() === String(status).toLowerCase());
      if (!st) return res.status(400).json({ error: 'Invalid status. Use Pending, Approved or Rejected.' });
      where.push('a.approval_status = ?');
      params.push(st);
    }
    const rows = all(
      `SELECT a.*, e.employee_code, e.name AS employee_name
         FROM attendance_adjustments a LEFT JOIN employees e ON e.id = a.employee_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.date DESC, a.id DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch adjustments: ${err.message}` });
  }
});

// POST /api/attendance/adjustments  (any user -> Pending; admins may pass approval_status: 'Approved')
router.post('/', (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const emp = get(`SELECT id, employee_code FROM employees WHERE id = ?`, [Number(b.employee_id) || -1]);
  if (!emp) return res.status(400).json({ error: 'A valid employee_id is required.' });
  if (!validDate(b.date)) return res.status(400).json({ error: 'date must be a valid YYYY-MM-DD date.' });
  const status = canonicalStatus(b.status);
  if (!status) {
    return res.status(400).json({ error: `status must be one of ${BASE_STATUSES.join(', ')} or a configured leave type.` });
  }
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (!reason) return res.status(400).json({ error: 'reason is required.' });
  const ci = normTime(b.check_in);
  const co = normTime(b.check_out);
  if (ci.error || co.error) return res.status(400).json({ error: 'check_in / check_out must be times like HH:MM.' });

  let approval = 'Pending';
  if (b.approval_status !== undefined && b.approval_status !== null && b.approval_status !== '' && b.approval_status !== 'Pending') {
    if (b.approval_status !== 'Approved') return res.status(400).json({ error: "approval_status can only be 'Pending' or 'Approved'." });
    if (!isAdmin(req)) return res.status(403).json({ error: 'Only an Administrator can create an already-approved adjustment.' });
    approval = 'Approved';
  }

  const month = b.date.slice(0, 7);
  if (isEmployeeMonthClosed(emp.id, month)) return res.status(409).json({ error: closedMsg(month) });

  const dup = get(`SELECT id, approval_status FROM attendance_adjustments WHERE employee_id = ? AND date = ? AND approval_status != 'Rejected'`, [emp.id, b.date]);
  if (dup && !(approval === 'Approved' && isAdmin(req))) {
    return res.status(409).json({ error: `An ${dup.approval_status} adjustment already exists for this employee and date.` });
  }

  try {
    const user = req.user?.username || null;
    if (dup) {
      // An administrator re-changing an already adjusted day replaces that adjustment in place (audited old -> new)
      const before = get(`SELECT * FROM attendance_adjustments WHERE id = ?`, [dup.id]);
      run(
        `UPDATE attendance_adjustments SET status = ?, check_in = ?, check_out = ?, reason = ?, requested_by = ?, requested_at = datetime('now'),
           approval_status = 'Approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?`,
        [status, ci.value, co.value, reason, user, user, dup.id]
      );
      const updated = get(`SELECT * FROM attendance_adjustments WHERE id = ?`, [dup.id]);
      writeAudit(user, 'adjustment.update', 'attendance_adjustment', dup.id, {
        employeeId: emp.id, employeeCode: emp.employee_code, date: b.date,
        old: { status: before.status, check_in: before.check_in, check_out: before.check_out, reason: before.reason, approval_status: before.approval_status },
        new: { status, check_in: ci.value, check_out: co.value, reason, approval_status: 'Approved' }
      });
      return res.status(200).json(updated);
    }
    const info = run(
      `INSERT INTO attendance_adjustments
         (employee_id, date, status, check_in, check_out, reason, requested_by, requested_at, approval_status, approved_by, approved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ${approval === 'Approved' ? "datetime('now')" : 'NULL'})`,
      [emp.id, b.date, status, ci.value, co.value, reason, user, approval, approval === 'Approved' ? user : null]
    );
    const row = get(`SELECT * FROM attendance_adjustments WHERE id = ?`, [info.lastInsertRowid]);
    writeAudit(user, approval === 'Approved' ? 'adjustment.create_approved' : 'adjustment.create', 'attendance_adjustment', row.id, {
      employeeId: emp.id, employeeCode: emp.employee_code, date: row.date, status, reason, approval_status: approval
    });
    res.status(201).json(row);
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'An adjustment already exists for this employee and date.' });
    res.status(500).json({ error: `Failed to create adjustment: ${err.message}` });
  }
});

function decide(decision) {
  return (req, res) => {
    const row = get(`SELECT * FROM attendance_adjustments WHERE id = ?`, [Number(req.params.id)]);
    if (!row) return res.status(404).json({ error: 'Adjustment not found.' });
    if (row.approval_status !== 'Pending') {
      return res.status(409).json({ error: `Adjustment is already ${row.approval_status}.` });
    }
    const month = row.date.slice(0, 7);
    if (isEmployeeMonthClosed(row.employee_id, month)) return res.status(409).json({ error: closedMsg(month) });
    const user = req.user?.username || null;
    run(
      `UPDATE attendance_adjustments SET approval_status = ?, approved_by = ?, approved_at = datetime('now') WHERE id = ?`,
      [decision, user, row.id]
    );
    writeAudit(user, decision === 'Approved' ? 'adjustment.approve' : 'adjustment.reject', 'attendance_adjustment', row.id, {
      employeeId: row.employee_id, date: row.date, status: row.status, note: req.body?.note ?? null
    });
    res.json(get(`SELECT * FROM attendance_adjustments WHERE id = ?`, [row.id]));
  };
}

router.post('/:id/approve', requireAdmin, decide('Approved'));
router.post('/:id/reject', requireAdmin, decide('Rejected'));

// DELETE /api/attendance/adjustments/:id  (Pending only; requester or an administrator)
router.delete('/:id', (req, res) => {
  const row = get(`SELECT * FROM attendance_adjustments WHERE id = ?`, [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Adjustment not found.' });
  if (row.approval_status !== 'Pending') {
    return res.status(409).json({ error: `Only Pending adjustments can be deleted (this one is ${row.approval_status}).` });
  }
  if (!isAdmin(req) && row.requested_by !== req.user?.username) {
    return res.status(403).json({ error: 'Only the requester or an Administrator can delete this adjustment.' });
  }
  const month = row.date.slice(0, 7);
  if (isEmployeeMonthClosed(row.employee_id, month)) return res.status(409).json({ error: closedMsg(month) });
  run(`DELETE FROM attendance_adjustments WHERE id = ?`, [row.id]);
  writeAudit(req.user?.username || null, 'adjustment.delete', 'attendance_adjustment', row.id, {
    employeeId: row.employee_id, date: row.date, status: row.status
  });
  res.json({ success: true });
});

export default router;
