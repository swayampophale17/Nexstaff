import express from 'express';
import { getServerAddresses } from '../../../server/serverAddresses.js';
import { get, all, run } from '../../../server/db.js';
import { 
  discoverLanDevices, 
  performFullConnectionTest, 
  syncAttendanceFromTerminal,
  isValidIPv4,
  isValidPort
} from './deviceAdapter.js';
import { getAdmsLogger } from '../../../server/admsDiagnostics.js';
import { getAdmsDeviceStatus } from './deviceStateService.js';
import { probeDevice } from './devicePing.js';
import { diagnoseCheck, secondsSince } from './deviceStatusLogic.js';
import { ADMS_OPTION_VALUES } from './deviceProtocol.js';
import { isTcpAccessEnabled, isPushDevice, TCP_DISABLED_MESSAGE } from './deviceProtocol.js';

const router = express.Router();

// GET /api/devices/adms-log?lines=100 - recent ADMS diagnostic log lines (newest last)
router.get('/adms-log', (req, res) => {
  try {
    const logger = getAdmsLogger();
    res.json({ file: logger.file, lines: logger.tail(req.query.lines) });
  } catch (err) {
    res.status(500).json({ error: `Failed to read ADMS log: ${err.message}` });
  }
});

// GET /api/devices/adms-status
router.get('/adms-status', (req, res) => {
  try {
    const status = getAdmsDeviceStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch ADMS device status' });
  }
});

// POST /api/devices/:sn/check - TCP connect probe (no protocol spoken) of the IP this SN last called from
router.post('/:sn/check', async (req, res) => {
  try {
    const sn = String(req.params.sn);
    const row = get(`SELECT ip, last_seen FROM adms_device_state WHERE sn = ?`, [sn]);
    if (!row) return res.status(404).json({ error: 'Unknown device serial number' });
    const lastSeenSecondsAgo = secondsSince(row.last_seen);
    const pollIntervalSeconds = ADMS_OPTION_VALUES.Delay;
    const reachable = row.ip && isValidIPv4(row.ip) ? await probeDevice(row.ip, [4370, 80], 2000) : false;
    res.json({ reachable, ip: row.ip || null, lastSeenSecondsAgo, pollIntervalSeconds, ...diagnoseCheck({ reachable, lastSeenSecondsAgo, pollIntervalSeconds }) });
  } catch (err) {
    res.status(500).json({ error: 'Connection check failed' });
  }
});

// GET /api/devices/adms-config — what the UI needs to show terminal setup hints
router.get('/adms-config', async (req, res) => {
  const serverAddresses = await getServerAddresses().catch(() => []);
  res.json({
    serverAddresses,
    admsPort: Number(process.env.PORT) || 8888,
    tcpAutoSync: isTcpAccessEnabled()
  });
});

// GET /api/devices
router.get('/', (req, res) => {
  try {
    const devices = all(`SELECT * FROM attendance_devices ORDER BY id ASC`);
    res.json(devices);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch Attendance Devices' });
  }
});

// GET /api/devices/discover
router.get('/discover', async (req, res) => {
  try {
    const discovered = await discoverLanDevices();
    res.json(discovered);
  } catch (err) {
    res.status(500).json({ error: `LAN device discovery failed: ${err.message}` });
  }
});

// POST /api/devices/test-connection
router.post('/test-connection', async (req, res) => {
  if (!isTcpAccessEnabled() || isPushDevice(req.body)) {
    return res.status(409).json({ error: TCP_DISABLED_MESSAGE });
  }
  try {
    const result = await performFullConnectionTest(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Connection test failed' });
  }
});

// POST /api/devices/:id/test-connection
router.post('/:id/test-connection', async (req, res) => {
  const { id } = req.params;
  try {
    const device = get(`SELECT * FROM attendance_devices WHERE id = ?`, [id]);
    if (!device) return res.status(404).json({ error: 'Attendance Device not found' });
    if (!isTcpAccessEnabled() || isPushDevice(device)) {
      return res.status(409).json({ error: TCP_DISABLED_MESSAGE });
    }

    const result = await performFullConnectionTest(device);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Connection test failed' });
  }
});

// POST /api/devices/:id/sync
router.post('/:id/sync', async (req, res) => {
  const { id } = req.params;
  try {
    const device = get(`SELECT * FROM attendance_devices WHERE id = ?`, [id]);
    if (!device) return res.status(404).json({ error: 'Attendance Device not found' });
    if (!isTcpAccessEnabled() || isPushDevice(device)) {
      return res.status(409).json({ error: TCP_DISABLED_MESSAGE });
    }
    const result = await syncAttendanceFromTerminal(id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Attendance Device sync failed' });
  }
});

// GET /api/devices/:id/status
router.get('/:id/status', (req, res) => {
  const { id } = req.params;
  try {
    const device = get(`SELECT * FROM attendance_devices WHERE id = ?`, [id]);
    if (!device) return res.status(404).json({ error: 'Attendance Device not found' });
    const lastImport = get(`SELECT * FROM import_history WHERE device_id = ? ORDER BY id DESC LIMIT 1`, [id]);
    
    res.json({
      success: true,
      deviceId: device.id,
      deviceName: device.device_name,
      ipAddress: device.ip_address,
      port: device.port,
      deviceStatus: device.status,
      lastSync: device.last_sync,
      lastImport: lastImport ? {
        totalRecords: lastImport.total_records,
        matchedCount: lastImport.matched_count,
        unmatchedCount: lastImport.unmatched_count,
        duplicatesCount: lastImport.duplicates_count,
        status: lastImport.status
      } : null
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch device status' });
  }
});

// POST /api/devices
router.post('/', (req, res) => {
  const { device_name, device_type, ip_address, port } = req.body;
  
  // ADMS push devices connect to the server, so no device IP is needed (stored as '')
  const isPush = isPushDevice({ device_type });
  const ip = isPush ? String(ip_address || '').trim() : ip_address;
  if (!(isPush && !ip) && !isValidIPv4(ip) && ip !== 'localhost') {
    return res.status(400).json({ error: 'Invalid IPv4 address format.' });
  }
  if (!(isPush && !port) && !isValidPort(port)) {
    return res.status(400).json({ error: 'Invalid port range (must be 1-65535).' });
  }

  try {
    const info = run(
      `INSERT INTO attendance_devices (device_name, device_type, ip_address, port, status, last_sync)
       VALUES (?, ?, ?, ?, 'Not Tested', 'Never')`,
      [device_name || 'Attendance Device', device_type || 'Attendance Device', ip, Number(port) || 4370]
    );
    const newDev = get(`SELECT * FROM attendance_devices WHERE id = ?`, [info.lastInsertRowid]);
    res.json(newDev);
  } catch (err) {
    res.status(500).json({ error: 'Failed to add Attendance Device' });
  }
});

// PUT /api/devices/:id
router.put('/:id', (req, res) => {
  const { id } = req.params;
  const { device_name, device_type, ip_address, port, status } = req.body;

  const ipForUpdate = isPushDevice({ device_type }) ? String(ip_address || '').trim() : ip_address;
  if (ipForUpdate && !isValidIPv4(ipForUpdate) && ipForUpdate !== 'localhost') {
    return res.status(400).json({ error: 'Invalid IPv4 address format.' });
  }
  if (port && !isValidPort(port)) {
    return res.status(400).json({ error: 'Invalid port range.' });
  }

  try {
    run(
      `UPDATE attendance_devices SET device_name = ?, device_type = ?, ip_address = ?, port = ?, status = ?
       WHERE id = ?`,
      [device_name, device_type, ipForUpdate || '', Number(port) || 4370, status || 'Not Tested', id]
    );
    const updated = get(`SELECT * FROM attendance_devices WHERE id = ?`, [id]);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update Attendance Device' });
  }
});

// POST /api/devices/:id/unbind  (re-pair: the next terminal to push is bound when no device has a serial)
router.post('/:id/unbind', (req, res) => {
  try {
    run(`UPDATE attendance_devices SET serial_number = NULL WHERE id = ?`, [req.params.id]);
    res.json(get(`SELECT * FROM attendance_devices WHERE id = ?`, [req.params.id]));
  } catch (err) {
    res.status(500).json({ error: 'Failed to unbind device' });
  }
});

// DELETE /api/devices/:id
router.delete('/:id', (req, res) => {
  const { id } = req.params;
  try {
    run(`DELETE FROM attendance_devices WHERE id = ?`, [id]);
    res.json({ success: true, message: 'Attendance Device deleted' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete Attendance Device' });
  }
});

export default router;
