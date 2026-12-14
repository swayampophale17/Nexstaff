import express from 'express';
import path from 'node:path';
import { license } from './licenseService.js';
import { requireAdmin } from '../features/auth/backend/authMiddleware.js';
import { writeAudit } from './audit.js';
import { db, get } from './db.js';
import { deskGuardConfig, readBinding, isPushRequest, BROWSER_BLOCKED_MESSAGE } from '../features/auth/backend/authMiddleware.js';
import { createManualBackup } from './backupService.js';
import { syncOwnerAllowFlag } from './featureGate.js';

const router = express.Router();

// ---- Public (before sign-in): the activation screen. Exposes only the machine code and what step to show; no business data. ----
const userCount = () => Number(get(`SELECT COUNT(*) AS n FROM users`)?.n || 0);

// GET /api/license/public
router.get('/public', (req, res) => {
  try {
    const st = license.status();
    res.json({
      machineCode: st.machineCode, contact: st.contact, state: st.state, locked: Boolean(st.locked),
      needsActivation: st.state === 'not-activated',
      needsAdminSetup: !st.locked && userCount() === 0,
      message: st.locked ? st.message : ''
    });
  } catch { res.status(500).json({ error: 'Could not read the license status.' }); }
});

// POST /api/license/activate { text } : import a license before sign-in. Only while the app is locked / not activated, or
// while no user exists yet; otherwise an administrator must use Settings > License (a valid license cannot be swapped anonymously).
router.post('/activate', (req, res) => {
  if (!readBinding(req) && !isPushRequest(req) && !deskGuardConfig().allowBrowser) {
    return res.status(401).json({ error: BROWSER_BLOCKED_MESSAGE, code: 'browser_blocked' });
  }
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim() || text.length > 20000) return res.status(400).json({ error: 'Choose a license file or paste its text.' });
  try {
    const before = license.status();
    if (!before.locked && userCount() > 0) return res.status(403).json({ error: 'This PC is already activated. Sign in as an administrator and use Settings > License to import a new file.' });
    const st = license.importLicense(text);
    syncOwnerAllowFlag();
    res.json({ machineCode: st.machineCode, state: st.state, locked: Boolean(st.locked), needsAdminSetup: !st.locked && userCount() === 0 });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// GET /api/license : status for the banner, the lock screen and Settings > License (any signed-in user)
router.get('/', (req, res) => {
  try { res.json(license.status()); } catch { res.status(500).json({ error: 'Could not read the license status.' }); }
});

// POST /api/license/import { text } : verify and store a .nexlic file's text; unlocks immediately
router.post('/import', requireAdmin, (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim() || text.length > 20000) return res.status(400).json({ error: 'Choose a license file or paste its text.' });
  try {
    const st = license.importLicense(text);
    syncOwnerAllowFlag(); // multi-desk may have been switched on/off by the new licence
    try { writeAudit(req.user?.username || null, 'license.import', 'license', null, { licenseId: st.licenseId, plan: st.plan }); } catch { /* audit is best effort */ }
    res.json(st);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---- Data export (works while the app is locked; administrator only, so salary data stays behind the admin password) ----

// GET /api/license/export/backup : a fresh, verified, compressed copy of the whole database
router.get('/export/backup', requireAdmin, async (req, res) => {
  try {
    const file = await createManualBackup();
    try { writeAudit(req.user?.username || null, 'license.export_backup', 'license', null, { file: path.basename(file) }); } catch { /* best effort */ }
    res.download(file, path.basename(file), (err) => { if (err && !res.headersSent) res.status(500).json({ error: 'Could not send the backup.' }); });
  } catch (e) {
    res.status(500).json({ error: `Backup failed: ${e.message}` });
  }
});

const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+@]/.test(s)) s = `'${s}`; // never let a spreadsheet run a typed formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rupees = (paise) => (Number(paise || 0) / 100).toFixed(2);
const EXPORTS = {
  employees: {
    header: ['Employee code', 'Name', 'Department', 'Designation', 'Type', 'Status', 'Phone', 'Joining date', 'Relieving date', 'Monthly salary (Rs)'],
    sql: `SELECT employee_code, name, department, designation, COALESCE(employee_type,'Staff') AS t, COALESCE(status,'Active') AS s, phone, joining_date, relieving_date, current_salary
            FROM employees ORDER BY employee_code`,
    row: (r) => [r.employee_code, r.name, r.department, r.designation, r.t, r.s, r.phone, r.joining_date, r.relieving_date, rupees(r.current_salary)]
  },
  attendance: {
    header: ['Date', 'Employee code', 'Name', 'Status', 'Check in', 'Check out', 'Worked hours', 'Late minutes', 'Overtime hours', 'Notes'],
    sql: `SELECT a.date, e.employee_code, e.name, a.status, a.check_in, a.check_out, a.worked_hours, a.late_minutes, a.overtime, a.notes
            FROM attendance a JOIN employees e ON e.id = a.employee_id ORDER BY a.date, e.employee_code`,
    row: (r) => [r.date, r.employee_code, r.name, r.status, r.check_in, r.check_out, r.worked_hours, r.late_minutes, r.overtime, r.notes]
  },
  punches: {
    header: ['Timestamp', 'Employee code', 'Name', 'Direction', 'Verified by'],
    sql: `SELECT p.timestamp, e.employee_code, e.name, p.direction, p.verify_method
            FROM attendance_punches p JOIN employees e ON e.id = p.employee_id ORDER BY p.timestamp, p.id`,
    row: (r) => [r.timestamp, r.employee_code, r.name, r.direction, r.verify_method]
  }
};

// GET /api/license/export/data?kind=employees|attendance|punches : CSV (opens in Excel)
router.get('/export/data', requireAdmin, (req, res) => {
  const spec = EXPORTS[String(req.query.kind || '')];
  if (!spec) return res.status(400).json({ error: `kind must be one of: ${Object.keys(EXPORTS).join(', ')}.` });
  try {
    const name = `nexstaff-${req.query.kind}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
    res.write('﻿' + spec.header.map(csvCell).join(',') + '\r\n');
    let chunk = [];
    for (const r of db.prepare(spec.sql).iterate()) {
      chunk.push(spec.row(r).map(csvCell).join(','));
      if (chunk.length >= 2000) { res.write(chunk.join('\r\n') + '\r\n'); chunk = []; }
    }
    if (chunk.length) res.write(chunk.join('\r\n') + '\r\n');
    res.end();
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: `Export failed: ${e.message}` }); else res.end();
  }
});

export default router;
