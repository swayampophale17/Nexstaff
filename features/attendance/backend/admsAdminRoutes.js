import express from 'express';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';
import { writeAudit } from '../../../server/audit.js';
import {
  USER_QUERY_COMMANDS, DEFAULT_USER_QUERY, isValidSn, queueUserImport, listKnownDevices,
  queueUserRemoval, queueUserRestore, listEmployeeCommands, hasBackup, requestHistory
} from './admsCommandService.js';
import { get } from '../../../server/db.js';

// Mounted at /api/devices/adms, behind requireAuth.
const router = express.Router();

// GET /api/devices/adms/devices - known terminal serial numbers + status of their last command
router.get('/devices', (req, res) => {
  try {
    res.json(listKnownDevices());
  } catch (err) {
    res.status(500).json({ error: 'Failed to list ADMS devices' });
  }
});

const fail = (res, err) => res.status(err.status || 500).json({ error: err.status ? err.message : 'Device sync request failed' });

// GET /api/devices/adms/employees/:id/sync - command status + whether a backup exists (admin only)
router.get('/employees/:id/sync', requireAdmin, (req, res) => {
  const emp = get(`SELECT * FROM employees WHERE id = ?`, [Number(req.params.id) || -1]);
  if (!emp) return res.status(404).json({ error: 'Employee not found.' });
  res.json({ commands: listEmployeeCommands(emp.id), hasBackup: hasBackup(emp), removedFromMachine: Number(emp.removed_from_machine) === 1 });
});

// POST /api/devices/adms/employees/:id/remove-from-machine - back up templates, then delete the user on the machine
router.post('/employees/:id/remove-from-machine', requireAdmin, (req, res) => {
  try {
    res.status(202).json({ success: true, ...queueUserRemoval(Number(req.params.id) || -1, { sn: req.body?.sn, requestedBy: req.user?.username || null }) });
  } catch (err) {
    console.error('[ADMS] remove-from-machine failed:', err.message);
    fail(res, err);
  }
});

// POST /api/devices/adms/employees/:id/restore-to-machine - re-create the user and its fingerprints from the backup
router.post('/employees/:id/restore-to-machine', requireAdmin, (req, res) => {
  try {
    res.status(202).json({ success: true, ...queueUserRestore(Number(req.params.id) || -1, { sn: req.body?.sn, requestedBy: req.user?.username || null }) });
  } catch (err) {
    console.error('[ADMS] restore-to-machine failed:', err.message);
    fail(res, err);
  }
});

// POST /api/devices/adms/:sn/import-users - queue a user-list query for the terminal
router.post('/:sn/import-users', requireAdmin, (req, res) => {
  const { sn } = req.params;
  if (!isValidSn(sn)) return res.status(400).json({ error: 'Invalid device serial number.' });
  const command = req.body?.command || DEFAULT_USER_QUERY;
  if (!USER_QUERY_COMMANDS.includes(command)) {
    return res.status(400).json({ error: 'Unsupported command.' });
  }
  try {
    const { command: cmd, alreadyQueued } = queueUserImport(sn, command);
    if (!alreadyQueued) writeAudit(req, 'adms.queue_import_users', 'device', sn, { sn, commandId: cmd.id, command });
    res.status(alreadyQueued ? 200 : 202).json({ success: true, alreadyQueued, command: cmd });
  } catch (err) {
    res.status(500).json({ error: 'Failed to queue import command' });
  }
});

// POST /api/devices/adms/:sn/request-history { from: 'YYYY-MM-DD' } - ask the machine to upload its stored punches
router.post('/:sn/request-history', requireAdmin, (req, res) => {
  try {
    const { command } = requestHistory(req.params.sn, String(req.body?.from || ''), { requestedBy: req.user?.username || null });
    res.status(202).json({ success: true, command });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
