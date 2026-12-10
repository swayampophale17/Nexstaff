import express from 'express';
import path from 'node:path';
import { programDataRoot } from '../../../server/dataLocation.js';
import { get, all, run } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { DEFAULT_SCHEDULE } from '../../payroll/backend/payrollLogic.js';
import { writeOwnerAllowFlag } from '../../../server/ownerAccount.js';
import { enqueueRuleRecompute } from '../../attendance/backend/dailyAttendance.js';

const router = express.Router();


// Column order must match the INSERT / UPDATE statements below.
// kind: text | number | bool. min/max/integer are validation limits for numbers.
const CONFIG_FIELDS = [
  { key: 'company_name', kind: 'text', def: 'NexStaff — Smart Payroll' },
  { key: 'paid_leave_per_month', kind: 'number', min: 0, def: 2 },
  { key: 'half_day_leave_enabled', kind: 'bool', def: 0 },
  { key: 'paid_leave_carry_forward', kind: 'bool', def: 0 },
  { key: 'half_day_uses_paid_leave', kind: 'bool', def: 1 },
  { key: 'daily_salary_method', kind: 'text', def: 'Calendar Days' },
  { key: 'custom_denominator', kind: 'number', min: 1, def: 30 },
  { key: 'working_schedule', kind: 'schedule', def: JSON.stringify(DEFAULT_SCHEDULE) },
  { key: 'full_day_deduction_rate', kind: 'number', min: 0, def: 1.0 },
  { key: 'half_day_deduction_rate', kind: 'number', min: 0, def: 0.5 },
  { key: 'deduction_method', kind: 'text', def: 'Fixed Amount' },
  { key: 'full_day_deduction_amount', kind: 'number', min: 0, def: 500 },
  { key: 'half_day_deduction_amount', kind: 'number', min: 0, def: 250 },
  { key: 'pf_enabled', kind: 'bool', def: 1 },
  { key: 'pf_rate_employee', kind: 'number', min: 0, max: 100, def: 12.0 },
  { key: 'pf_rate_employer', kind: 'number', min: 0, max: 100, def: 12.0 },
  { key: 'pf_wage_ceiling', kind: 'number', min: 0, def: 1500000 },
  { key: 'esic_enabled', kind: 'bool', def: 1 },
  { key: 'esic_rate_employee', kind: 'number', min: 0, max: 100, def: 0.75 },
  { key: 'esic_rate_employer', kind: 'number', min: 0, max: 100, def: 3.25 },
  { key: 'esic_wage_limit', kind: 'number', min: 0, def: 2100000 },
  { key: 'pt_enabled', kind: 'bool', def: 1 },
  { key: 'pt_slab_config', kind: 'text', def: 'Standard' },
  { key: 'lwf_enabled', kind: 'bool', def: 0 },
  { key: 'lwf_amount_employee', kind: 'number', min: 0, def: 2000 },
  { key: 'lwf_amount_employer', kind: 'number', min: 0, def: 4000 },
  { key: 'tds_enabled', kind: 'bool', def: 1 },
  // Attendance rules (migration 8). Defaults are neutral: payroll is unchanged until enabled.
  { key: 'late_grace_minutes', kind: 'number', min: 0, def: 0 },
  { key: 'late_rule_enabled', kind: 'bool', def: 0 },
  { key: 'late_count_per_half_day', kind: 'number', min: 1, def: 3 },
  { key: 'half_day_min_hours', kind: 'nullable_number', min: 0, def: 4 }, // default 4h; null/blank = off
  { key: 'absent_below_hours', kind: 'nullable_number', min: 0, def: null }, // null/blank = off
  { key: 'overtime_enabled', kind: 'bool', def: 0 },
  { key: 'overtime_rate_multiplier', kind: 'number', min: 0, def: 1.0 },
  // Punch pairing (migration 10): punches within this many minutes of the previous kept punch are double taps
  { key: 'punch_debounce_minutes', kind: 'number', min: 0, max: 60, def: 2 },
  // Display preference shared by every PC (migration 21)
  { key: 'time_format', kind: 'text', oneOf: ['12h', '24h'], def: '12h' },
  // Desk guards (migration 24)
  { key: 'allow_other_windows_accounts', kind: 'bool', def: 1 },
  { key: 'allow_browser_access', kind: 'bool', def: 0 },
  { key: 'auto_lock_minutes', kind: 'number', min: 0, max: 1440, def: 10 },
  // Monthly backup retention in years (migration 27)
  { key: 'backup_monthly_years', kind: 'number', integer: true, min: 1, max: 10, def: 4 }
];

// Merges the provided body fields over `existing` (the current DB row, or null on first insert,
// in which case the insert defaults are used). Absent (undefined) fields keep their existing value.
// Returns { values } (ordered like CONFIG_FIELDS) or { error } with a 400-suitable message.
function buildConfigurationValues(body, existing) {
  const values = [];
  for (const field of CONFIG_FIELDS) {
    const { key, kind } = field;
    const raw = body[key];
    // A blank nullable rule is stored as NULL on purpose, so an existing row keeps its NULL (only a missing row gets the default)
    const current = kind === 'nullable_number' && existing
      ? (existing[key] === undefined ? field.def : existing[key])
      : (existing && existing[key] !== undefined && existing[key] !== null ? existing[key] : field.def);

    if (raw === undefined) {
      values.push(current);
      continue;
    }

    if (kind === 'nullable_number') {
      // null / blank explicitly turns the rule off (stored as NULL)
      if (raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        values.push(null);
        continue;
      }
      const n = Number(raw);
      if (typeof raw === 'boolean' || !Number.isFinite(n)) return { error: `${key} must be a valid number or empty` };
      if (field.min !== undefined && n < field.min) return { error: `${key} must be zero or greater` };
      values.push(n);
    } else if (kind === 'number') {
      // null / blank means "not provided" (empty input, or NaN serialised as null): keep existing
      if (raw === null || (typeof raw === 'string' && raw.trim() === '')) {
        values.push(current);
        continue;
      }
      const n = Number(raw);
      if (typeof raw === 'boolean' || !Number.isFinite(n)) {
        return { error: `${key} must be a valid number` };
      }
      if (field.integer && !Number.isInteger(n)) return { error: `${key} must be a whole number` };
      if (field.min !== undefined && n < field.min) {
        return { error: `${key} must be ${field.min === 0 ? 'zero or greater' : `at least ${field.min}`}` };
      }
      if (field.max !== undefined && n > field.max) {
        return { error: `${key} must not exceed ${field.max}` };
      }
      values.push(n);
    } else if (kind === 'bool') {
      if (raw === true || raw === 1 || raw === '1' || raw === 'true') values.push(1);
      else if (raw === false || raw === 0 || raw === '0' || raw === 'false') values.push(0);
      else return { error: `${key} must be true, false, 1 or 0` };
    } else if (kind === 'schedule') {
      if (raw === null) {
        values.push(current);
      } else if (typeof raw === 'object') {
        values.push(JSON.stringify(raw));
      } else if (typeof raw === 'string') {
        try {
          JSON.parse(raw);
        } catch {
          return { error: 'working_schedule must be valid JSON' };
        }
        values.push(raw);
      } else {
        return { error: 'working_schedule must be an object or a JSON string' };
      }
    } else {
      if (raw !== null && typeof raw !== 'string') {
        return { error: `${key} must be a string` };
      }
      if (field.oneOf && raw && !field.oneOf.includes(raw)) {
        return { error: `${key} must be one of: ${field.oneOf.join(', ')}` };
      }
      // Blank text keeps the current value (text columns have no meaningful empty state)
      values.push(raw && raw.trim() !== '' ? raw : current);
    }
  }
  return { values };
}

function handleSaveConfiguration(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  try {
    const existing = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`);
    const { values, error } = buildConfigurationValues(body, existing);
    if (error) {
      return res.status(400).json({ error });
    }

    const cols = CONFIG_FIELDS.map(f => f.key);
    if (!existing) {
      run(
        `INSERT INTO configurations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        values
      );
    } else {
      run(
        `UPDATE configurations SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [...values, existing.id]
      );
    }
    const updated = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`);
    const rulesChanged = !existing || existing.half_day_min_hours !== updated.half_day_min_hours
      || existing.absent_below_hours !== updated.absent_below_hours || existing.working_schedule !== updated.working_schedule;
    if (rulesChanged) {
      try { enqueueRuleRecompute(); } catch (e) { console.error('[Config] attendance rule recompute not queued:', e.message); }
    }
    try { writeOwnerAllowFlag(Boolean(updated.allow_other_windows_accounts), path.join(programDataRoot(), 'NexStaff')); } catch (e) { console.error('[Config] owner flag not mirrored:', e.message); }
    writeAudit(req.user?.username || null, 'config.update', 'configuration', updated.id, { fields: Object.keys(body) });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: `Failed to update configuration: ${err.message}` });
  }
}

// GET /api/configurations
router.get('/', (req, res) => {
  try {
    let config = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`);
    if (!config) {
      run(
        `INSERT INTO configurations (company_name, paid_leave_per_month, half_day_leave_enabled, paid_leave_carry_forward, daily_salary_method, custom_denominator, working_schedule, full_day_deduction_rate, half_day_deduction_rate, deduction_method, full_day_deduction_amount, half_day_deduction_amount, half_day_min_hours)
         VALUES ('NexStaff — Smart Payroll', 2, 1, 0, 'Fixed 30 Days', 30, ?, 1.0, 0.5, 'Fixed Amount', 500, 250, 4)`,
        [JSON.stringify(DEFAULT_SCHEDULE)]
      );
      config = get(`SELECT * FROM configurations ORDER BY id ASC LIMIT 1`);
    }
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch configuration' });
  }
});

// ---- Holidays: /api/configurations/holidays ----
const isoDateOk = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return false;
  const [y, m, d] = v.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
const parseBool01 = (v, def) => {
  if (v === undefined || v === null || v === '') return def;
  if (v === true || v === 1 || v === '1' || v === 'true') return 1;
  if (v === false || v === 0 || v === '0' || v === 'false') return 0;
  return null;
};

router.get('/holidays', (req, res) => {
  try {
    const { month, year } = req.query;
    if (month !== undefined) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))) return res.status(400).json({ error: 'Invalid month. Use YYYY-MM.' });
      return res.json(all(`SELECT * FROM holidays WHERE date >= ? AND date <= ? ORDER BY date ASC`, [`${month}-01`, `${month}-31`]));
    }
    if (year !== undefined) {
      if (!/^\d{4}$/.test(String(year))) return res.status(400).json({ error: 'Invalid year.' });
      return res.json(all(`SELECT * FROM holidays WHERE date >= ? AND date <= ? ORDER BY date ASC`, [`${year}-01-01`, `${year}-12-31`]));
    }
    res.json(all(`SELECT * FROM holidays ORDER BY date ASC`));
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch holidays: ${err.message}` });
  }
});

function saveHoliday(req, res, id) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const existing = id ? get(`SELECT * FROM holidays WHERE id = ?`, [id]) : null;
  if (id && !existing) return res.status(404).json({ error: 'Holiday not found.' });
  const date = b.date !== undefined ? b.date : existing?.date;
  const name = b.name !== undefined ? b.name : existing?.name;
  const paid = parseBool01(b.paid, existing ? existing.paid : 1);
  if (!isoDateOk(date)) return res.status(400).json({ error: 'Holiday date must be a valid YYYY-MM-DD date.' });
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Holiday name is required.' });
  if (paid === null) return res.status(400).json({ error: 'paid must be true, false, 1 or 0.' });
  try {
    if (id) {
      run(`UPDATE holidays SET date = ?, name = ?, paid = ? WHERE id = ?`, [date.trim(), name.trim(), paid, id]);
      writeAudit(req.user?.username || null, 'holiday.update', 'holiday', id, { date: date.trim(), name: name.trim(), paid });
      return res.json(get(`SELECT * FROM holidays WHERE id = ?`, [id]));
    }
    const info = run(`INSERT INTO holidays (date, name, paid) VALUES (?, ?, ?)`, [date.trim(), name.trim(), paid]);
    writeAudit(req.user?.username || null, 'holiday.create', 'holiday', info.lastInsertRowid, { date: date.trim(), name: name.trim(), paid });
    res.status(201).json(get(`SELECT * FROM holidays WHERE id = ?`, [info.lastInsertRowid]));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: `A holiday already exists on ${date}.` });
    res.status(500).json({ error: `Failed to save holiday: ${err.message}` });
  }
}
router.post('/holidays', (req, res) => saveHoliday(req, res, null));
router.put('/holidays/:id', (req, res) => saveHoliday(req, res, Number(req.params.id)));
router.delete('/holidays/:id', (req, res) => {
  const info = run(`DELETE FROM holidays WHERE id = ?`, [Number(req.params.id)]);
  if (!info.changes) return res.status(404).json({ error: 'Holiday not found.' });
  writeAudit(req.user?.username || null, 'holiday.delete', 'holiday', req.params.id, null);
  res.json({ success: true });
});

// ---- Leave types: /api/configurations/leave-types ----
const RESERVED_STATUS_NAMES = new Set(['present', 'half day', 'leave', 'absent', 'unpaid leave', 'holiday', 'weekly off', 'on duty', 'outstation']);

router.get('/leave-types', (req, res) => {
  try {
    res.json(all(`SELECT * FROM leave_types ORDER BY id ASC`));
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch leave types: ${err.message}` });
  }
});

function saveLeaveType(req, res, id) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const existing = id ? get(`SELECT * FROM leave_types WHERE id = ?`, [id]) : null;
  if (id && !existing) return res.status(404).json({ error: 'Leave type not found.' });
  const name = b.name !== undefined ? b.name : existing?.name;
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Leave type name is required.' });
  if (RESERVED_STATUS_NAMES.has(name.trim().toLowerCase())) {
    return res.status(400).json({ error: `'${name.trim()}' is a reserved attendance status name.` });
  }
  const dupName = get(`SELECT id FROM leave_types WHERE lower(name) = lower(?) AND id != ?`, [name.trim(), id || -1]);
  if (dupName) return res.status(409).json({ error: `Leave type '${name.trim()}' already exists.` });
  const quotaRaw = b.monthly_quota !== undefined ? b.monthly_quota : (existing ? existing.monthly_quota : 0);
  const quota = Number(quotaRaw);
  if (typeof quotaRaw === 'boolean' || quotaRaw === '' || !Number.isFinite(quota) || quota < 0) {
    return res.status(400).json({ error: 'monthly_quota must be zero or greater.' });
  }
  const carry = parseBool01(b.carry_forward, existing ? existing.carry_forward : 0);
  const paid = parseBool01(b.paid, existing ? existing.paid : 1);
  if (carry === null || paid === null) return res.status(400).json({ error: 'carry_forward and paid must be true, false, 1 or 0.' });
  try {
    if (id) {
      run(`UPDATE leave_types SET name = ?, monthly_quota = ?, carry_forward = ?, paid = ? WHERE id = ?`, [name.trim(), quota, carry, paid, id]);
      writeAudit(req.user?.username || null, 'leave_type.update', 'leave_type', id, { name: name.trim(), quota, carry, paid });
      return res.json(get(`SELECT * FROM leave_types WHERE id = ?`, [id]));
    }
    const info = run(`INSERT INTO leave_types (name, monthly_quota, carry_forward, paid) VALUES (?, ?, ?, ?)`, [name.trim(), quota, carry, paid]);
    writeAudit(req.user?.username || null, 'leave_type.create', 'leave_type', info.lastInsertRowid, { name: name.trim(), quota, carry, paid });
    res.status(201).json(get(`SELECT * FROM leave_types WHERE id = ?`, [info.lastInsertRowid]));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: `Leave type '${name.trim()}' already exists.` });
    res.status(500).json({ error: `Failed to save leave type: ${err.message}` });
  }
}
router.post('/leave-types', (req, res) => saveLeaveType(req, res, null));
router.put('/leave-types/:id', (req, res) => saveLeaveType(req, res, Number(req.params.id)));
router.delete('/leave-types/:id', (req, res) => {
  const id = Number(req.params.id);
  const used = get(`SELECT 1 AS x FROM leave_balances WHERE leave_type_id = ? LIMIT 1`, [id]);
  if (used) return res.status(409).json({ error: 'Leave type has recorded balances (finalized payrolls) and cannot be deleted.' });
  const info = run(`DELETE FROM leave_types WHERE id = ?`, [id]);
  if (!info.changes) return res.status(404).json({ error: 'Leave type not found.' });
  writeAudit(req.user?.username || null, 'leave_type.delete', 'leave_type', id, null);
  res.json({ success: true });
});

// PUT /api/configurations
router.put('/', handleSaveConfiguration);

// POST /api/configurations
router.post('/', handleSaveConfiguration);

export default router;
