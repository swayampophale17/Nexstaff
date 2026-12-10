import express from 'express';
import { get, all, run, transaction } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';
import { enqueueReprocessUnmatched } from '../../attendance/backend/punchJobs.js';
import { broadcastAttendanceEvent } from '../../attendance/backend/attendanceEventService.js';

const router = express.Router();

/** A new employee / a changed code may match punches that were stored as unmatched: link them in the background. */
function reprocessIfUnmatched() {
  try {
    if (get(`SELECT 1 AS x FROM unmatched_punches WHERE resolved_at IS NULL LIMIT 1`)) enqueueReprocessUnmatched();
  } catch (e) {
    console.error('[Employees] queueing unmatched punch reprocess failed:', e.message);
  }
  try { broadcastAttendanceEvent('employees:updated', {}); } catch { /* SSE is best effort */ }
}

// Returns { value } (YYYY-MM-DD or null) or { error }.
function normalizeRelievingDate(raw) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return { value: null };
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return { error: 'Relieving date must be in YYYY-MM-DD format.' };
  }
  const s = raw.trim();
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { error: 'Relieving date is not a valid calendar date.' };
  }
  return { value: s };
}

export const EMPLOYEE_TYPES = ['Staff', 'Owner', 'Admin'];
// Returns { value } (null when absent) or { error }.
function normalizeType(raw) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  const v = typeof raw === 'string' ? EMPLOYEE_TYPES.find(t => t.toLowerCase() === raw.trim().toLowerCase()) : null;
  return v ? { value: v } : { error: 'Employee type must be Staff, Owner or Admin.' };
}

// GET /api/employees
router.get('/', (req, res) => {
  try {
    const includeInactive = req.query.include_inactive === 'true';
    const sql = includeInactive
      ? `SELECT * FROM employees ORDER BY employee_code ASC`
      : `SELECT * FROM employees WHERE status != 'Inactive' ORDER BY employee_code ASC`;
    const rows = all(sql);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch employees' });
  }
});

// GET /api/employees/:id
router.get('/:id', (req, res) => {
  const { id } = req.params;
  try {
    const emp = get(`SELECT * FROM employees WHERE id = ? OR employee_code = ?`, [id, id]);
    if (!emp) {
      return res.status(404).json({ error: 'Employee not found' });
    }
    const salHistory = all(`SELECT * FROM salary_history WHERE employee_id = ? ORDER BY id DESC`, [emp.id]);
    res.json({ ...emp, salary_history: salHistory });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch employee details' });
  }
});

// POST /api/employees
router.post('/', (req, res) => {
  const { employee_code, name, department, designation, joining_date, phone, current_salary, relieving_date } = req.body;
  const typeRes = normalizeType(req.body.employee_type);
  if (typeRes.error) return res.status(400).json({ error: typeRes.error });
  const empType = typeRes.value || 'Staff';
  
  const code = typeof employee_code === 'string' ? employee_code.trim().toUpperCase() : '';
  const empName = typeof name === 'string' ? name.trim() : '';

  if (!code) {
    return res.status(400).json({ error: 'Employee code is required.' });
  }
  if (!empName) {
    return res.status(400).json({ error: 'Employee name is required.' });
  }

  const salPaise = Math.round(Number(current_salary));
  if (isNaN(salPaise) || salPaise < 0) {
    return res.status(400).json({ error: 'Salary must be a valid non-negative number in paise.' });
  }

  const joinValue = joining_date ? String(joining_date).trim() : null; // optional
  const relRes = normalizeRelievingDate(relieving_date);
  if (relRes.error) {
    return res.status(400).json({ error: relRes.error });
  }
  if (relRes.value && joinValue && relRes.value < String(joinValue).slice(0, 10)) {
    return res.status(400).json({ error: 'Relieving date cannot be before the joining date.' });
  }

  // Check duplicate employee_code
  const existingCode = get(`SELECT id FROM employees WHERE employee_code = ?`, [code]);
  if (existingCode) {
    return res.status(400).json({ error: `Employee code '${code}' already exists.` });
  }

  try {
    let newEmpId;
    transaction(() => {
      const info = run(
        `INSERT INTO employees (employee_code, name, department, designation, joining_date, phone, current_salary, status, relieving_date, employee_type, needs_setup)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, 0)`,
        [
          code,
          empName,
          (department || 'General').trim(),
          (designation || 'Staff').trim(),
          joinValue,
          phone ? phone.trim() : '',
          salPaise,
          relRes.value,
          empType
        ]
      );
      newEmpId = info.lastInsertRowid;

      // Log initial baseline salary history
      run(
        `INSERT INTO salary_history (employee_id, effective_date, monthly_salary, notes)
         VALUES (?, ?, ?, 'Initial Baseline Salary')`,
        [newEmpId, String(joinValue).slice(0, 10), salPaise]
      );
    })();

    const emp = get(`SELECT * FROM employees WHERE id = ?`, [newEmpId]);
    reprocessIfUnmatched();
    res.status(201).json(emp);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT' || (err.message && err.message.includes('UNIQUE constraint failed'))) {
      return res.status(400).json({ error: `Employee code '${code}' already exists.` });
    }
    res.status(500).json({ error: 'Failed to create employee.' });
  }
});

// PUT /api/employees/:id
router.put('/:id', (req, res) => {
  const { id } = req.params;
  const { name, department, designation, phone, status, relieving_date, effective_date, joining_date } = req.body;
  // `salary` is accepted as an alias of `current_salary` (paise)
  const current_salary = req.body.current_salary !== undefined ? req.body.current_salary : req.body.salary;

  const typeRes = normalizeType(req.body.employee_type);
  if (typeRes.error) return res.status(400).json({ error: typeRes.error });
  const empName = typeof name === 'string' ? name.trim() : '';
  if (name !== undefined && !empName) {
    return res.status(400).json({ error: 'Employee name cannot be empty.' });
  }

  const salPaise = current_salary !== undefined ? Math.round(Number(current_salary)) : undefined;
  if (salPaise !== undefined && (isNaN(salPaise) || salPaise < 0)) {
    return res.status(400).json({ error: 'Salary must be a valid non-negative number in paise.' });
  }

  let effDate = null; // YYYY-MM-DD, null = today
  if (effective_date !== undefined && effective_date !== null && String(effective_date).trim() !== '') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(effective_date).trim());
    const dt = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
    if (!dt || dt.getUTCMonth() !== +m[2] - 1) {
      return res.status(400).json({ error: 'Effective date must be a valid YYYY-MM-DD date.' });
    }
    effDate = String(effective_date).trim();
  }

  try {
    const currEmp = get(`SELECT * FROM employees WHERE id = ?`, [id]);
    if (!currEmp) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    let updatedJoining = currEmp.joining_date;
    let joiningManual = currEmp.joining_date_manual ? 1 : 0; // a user-edited joining date is never auto-corrected
    if (joining_date === null || (joining_date !== undefined && String(joining_date).trim() === '')) {
      if (currEmp.joining_date) joiningManual = 1;
      updatedJoining = null; // cleared: joining date is optional
    } else if (joining_date !== undefined) {
      const jd = String(joining_date).trim();
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(jd);
      const dt = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
      if (!dt || dt.getUTCMonth() !== +m[2] - 1) {
        return res.status(400).json({ error: 'Joining date must be a valid YYYY-MM-DD date.' });
      }
      if (jd > new Date().toISOString().slice(0, 10)) {
        return res.status(400).json({ error: 'Joining date cannot be in the future.' });
      }
      if (jd !== String(currEmp.joining_date || '').slice(0, 10)) joiningManual = 1;
      updatedJoining = jd;
    }

    let updatedRelieving = currEmp.relieving_date || null;
    if (relieving_date !== undefined) {
      const relRes = normalizeRelievingDate(relieving_date);
      if (relRes.error) {
        return res.status(400).json({ error: relRes.error });
      }
      if (relRes.value && relRes.value < String(updatedJoining || '').slice(0, 10)) {
        return res.status(400).json({ error: 'Relieving date cannot be before the joining date.' });
      }
      updatedRelieving = relRes.value;
    }
    if (updatedRelieving && updatedJoining && updatedRelieving < String(updatedJoining).slice(0, 10)) {
      return res.status(400).json({ error: 'Relieving date cannot be before the joining date.' });
    }

    const newType = typeRes.value || currEmp.employee_type || 'Staff';

    // Optional code change (trimmed, upper-case, unique)
    let newCode = currEmp.employee_code;
    if (req.body.employee_code !== undefined) {
      newCode = typeof req.body.employee_code === 'string' ? req.body.employee_code.trim().toUpperCase() : '';
      if (!newCode) return res.status(400).json({ error: 'Employee code cannot be empty.' });
      if (newCode !== currEmp.employee_code && get(`SELECT id FROM employees WHERE employee_code = ? AND id != ?`, [newCode, currEmp.id])) {
        return res.status(400).json({ error: `Employee code '${newCode}' already exists.` });
      }
    }
    const codeChanged = newCode !== currEmp.employee_code;

    transaction(() => {
      if (codeChanged) {
        run(`UPDATE employees SET employee_code = ? WHERE id = ?`, [newCode, currEmp.id]);
        writeAudit(req.user?.username || null, 'employee.code_change', 'employee', currEmp.id, { from: currEmp.employee_code, to: newCode });
      }
      let updatedSalPaise = salPaise !== undefined ? salPaise : currEmp.current_salary;

      const salaryChanged = salPaise !== undefined && (Math.round(Number(currEmp.current_salary)) !== salPaise || effDate !== null);
      if (salaryChanged) {
        run(
          `INSERT INTO salary_history (employee_id, effective_date, monthly_salary, notes)
           VALUES (?, COALESCE(?, date('now')), ?, 'Salary updated')`,
          [currEmp.id, effDate, salPaise]
        );
        // current_salary follows the revision effective as of today (a future-dated revision is applied by payroll later)
        const eff = get(
          `SELECT monthly_salary FROM salary_history WHERE employee_id = ? AND effective_date <= date('now')
           ORDER BY effective_date DESC, id DESC LIMIT 1`,
          [currEmp.id]
        );
        updatedSalPaise = eff ? eff.monthly_salary : currEmp.current_salary;
        writeAudit(req.user?.username || null, 'employee.salary_change', 'employee', currEmp.id, {
          employeeCode: currEmp.employee_code, from: currEmp.current_salary, to: salPaise,
          effectiveDate: effDate || new Date().toISOString().slice(0, 10)
        });
      }

      run(
        `UPDATE employees SET 
          name = COALESCE(?, name), 
          department = COALESCE(?, department), 
          designation = COALESCE(?, designation), 
          phone = COALESCE(?, phone), 
          status = COALESCE(?, status), 
          current_salary = ?, 
          relieving_date = ?, 
          joining_date = ?,
          joining_date_manual = ?,
          employee_type = ?,
          needs_setup = CASE WHEN ? > 0 OR ? = 'Owner' THEN 0 ELSE needs_setup END,
          source = CASE WHEN source = 'device' AND (? != name OR ? != COALESCE(employee_type, 'Staff')) THEN 'device-edited' ELSE source END,
          updated_at = datetime('now')
         WHERE id = ?`,
        [
          empName || currEmp.name,
          department !== undefined ? department.trim() : currEmp.department,
          designation !== undefined ? designation.trim() : currEmp.designation,
          phone !== undefined ? phone.trim() : currEmp.phone,
          status || currEmp.status,
          updatedSalPaise,
          updatedRelieving,
          updatedJoining,
          joiningManual,
          newType,
          updatedSalPaise,
          newType,
          empName || currEmp.name,
          newType,
          id
        ]
      );
      if (currEmp.needs_setup === 1 && updatedSalPaise > 0) {
        writeAudit(req.user?.username || null, 'employee.setup_complete', 'employee', currEmp.id, { employeeCode: currEmp.employee_code });
      }
      if (status === 'Inactive' && currEmp.status !== 'Inactive') {
        // the boss confirmed the deactivation: the "removed from machine" banner has done its job
        run(`UPDATE employees SET removed_from_machine = 0 WHERE id = ?`, [currEmp.id]);
        writeAudit(req.user?.username || null, 'employee.deactivate', 'employee', currEmp.id, { employeeCode: newCode });
      } else if (status === 'Active' && currEmp.status === 'Inactive') {
        writeAudit(req.user?.username || null, 'employee.reactivate', 'employee', currEmp.id, { employeeCode: newCode });
      }
    })();

    if (codeChanged) reprocessIfUnmatched();
    const updatedEmp = get(`SELECT * FROM employees WHERE id = ?`, [id]);
    res.json(updatedEmp);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update employee.' });
  }
});

// POST /api/employees/:id/machine-removed/dismiss - keep the employee Active and clear the "Removed from machine" banner
router.post('/:id/machine-removed/dismiss', requireAdmin, (req, res) => {
  const emp = get(`SELECT id, employee_code FROM employees WHERE id = ?`, [Number(req.params.id) || -1]);
  if (!emp) return res.status(404).json({ error: 'Employee not found.' });
  run(`UPDATE employees SET removed_from_machine = 0 WHERE id = ?`, [emp.id]);
  writeAudit(req.user?.username || null, 'employee.machine_removed_dismiss', 'employee', emp.id, { employeeCode: emp.employee_code });
  res.json(get(`SELECT * FROM employees WHERE id = ?`, [emp.id]));
});

// DELETE /api/employees/:id
router.delete('/:id', (req, res) => {
  const { id } = req.params;
  try {
    const currEmp = get(`SELECT * FROM employees WHERE id = ? OR employee_code = ?`, [id, id]);
    if (!currEmp) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    const empId = currEmp.id;

    // Check if employee has finalized or locked payrolls
    const finalizedItem = get(`
      SELECT pi.id FROM payroll_items pi
      JOIN payrolls p ON pi.payroll_id = p.id
      WHERE pi.employee_id = ? AND (p.status = 'Finalized' OR p.status = 'Locked')
    `, [empId]);

    if (finalizedItem) {
      // Soft-deactivate if employee has locked historical payrolls
      run(`UPDATE employees SET status = 'Inactive', updated_at = datetime('now') WHERE id = ?`, [empId]);
      return res.json({ success: true, message: 'Employee set to Inactive to preserve finalized payroll records.' });
    }

    // Hard delete if no finalized payrolls exist (e.g. test employees)
    transaction(() => {
      run(`DELETE FROM salary_history WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM attendance_punches WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM attendance WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM loan_repayments WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM loans WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM payroll_items WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM attendance_adjustments WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM leave_balances WHERE employee_id = ?`, [empId]);
      run(`DELETE FROM employees WHERE id = ?`, [empId]);
    })();

    res.json({ success: true, message: 'Employee deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to delete employee.' });
  }
});

export default router;
