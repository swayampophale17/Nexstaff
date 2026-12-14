import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import dotenv from 'dotenv';
import { dbPath, get, all, migrationError } from './db.js';
import { createHealthCache } from './healthCache.js';
import { appVersion, recordSuccessfulStart } from './versionInfo.js';
import { serverDeskSecret } from './deskKey.js';

const isDbHealthy = createHealthCache(() => get(`PRAGMA quick_check`)?.quick_check === 'ok');

import employeeRoutes from '../features/employees/backend/employeeRoutes.js';
import attendanceRoutes from '../features/attendance/backend/attendanceRoutes.js';
import deviceRoutes from '../features/attendance/backend/deviceRoutes.js';
import payrollRoutes from '../features/payroll/backend/payrollRoutes.js';
import loanRoutes from '../features/loans/backend/loanRoutes.js';
import configurationRoutes from '../features/configuration/backend/configurationRoutes.js';
import systemRoutes from '../features/settings/backend/systemRoutes.js';
import auditRoutes from '../features/audit/backend/auditRoutes.js';
import authRoutes from '../features/auth/backend/authRoutes.js';
import { requireAuth } from '../features/auth/backend/authMiddleware.js';
import { getAdmsLogger, admsRequestLogger, attachConnectionDiagnostics } from './admsDiagnostics.js';
import admsAdminRoutes from '../features/attendance/backend/admsAdminRoutes.js';
import jobsRoutes from './jobsRoutes.js';
import { startBackupScheduler, getBackupStatus } from './backupService.js';
import { getAdmsDeviceStatus } from '../features/attendance/backend/deviceStateService.js';
import { resumePendingJobs, pendingJobCount } from '../features/attendance/backend/punchJobs.js';
import { hasActiveJobs } from './jobs.js';
import { createUpdateRouter } from './updateReceiver.js';
import licenseRoutes from './licenseRoutes.js';
import { license, licenseLockGate } from './licenseService.js';
import { featureGate, syncOwnerAllowFlag } from './featureGate.js';
import { createDataTransferRouter } from './dataTransfer.js';
import { startDailyRollover } from '../features/attendance/backend/dailyAttendance.js';

import {
  handleAttendanceEventsStream,
  getActiveSseClientCount,
  broadcastAttendanceEvent
} from '../features/attendance/backend/attendanceEventService.js';

dotenv.config();
// Create the desk key now so the desktop apps (owner + other desks) can read it as soon as the server is up
if (!serverDeskSecret()) console.error('[DeskKey] no desk key: the desktop app cannot sign in until %PROGRAMDATA%\\NexStaff is writable');

const app = express();
// Diagnostics: log every non-loopback request (first thing, so even unmatched/odd requests are seen)
app.use(admsRequestLogger());
const PORT = process.env.PORT || 8888;

// Child-process mode (Electron utilityProcess): tell the parent when we are up; exit when it asks
if (process.parentPort) {
  process.parentPort.on('message', (e) => { if (e?.data?.type === 'shutdown') process.exit(0); });
}
const HOST = process.env.HOST || '0.0.0.0';

// CORS stays open: auth is bearer-token based (no cookies), so cross-origin requests
// (Electron file:// 'null' origin, Vite dev, LAN clients) gain nothing without a valid token.
app.use(cors());
// 10mb: attendance PDF import posts extracted PDF text in the JSON body
app.use(express.json({ limit: '10mb' }));

export const broadcastSseEvent = broadcastAttendanceEvent;

// eSSL MB160 ADMS Hardware Push Router (/iclock/* & /api/devices/push/*)
// MUST be mounted before the auth middleware below: terminals cannot log in.
import admsRoutes from '../features/attendance/backend/admsRoutes.js';
import { queueHistoryForNewDevices } from '../features/attendance/backend/admsCommandService.js';
app.use('/iclock', admsRoutes);
app.use('/api/devices/push', admsRoutes);

import { createLocalRouter } from './localControl.js';
app.use('/api/local', createLocalRouter({
  onShowWindow: () => { if (!process.parentPort) return false; process.parentPort.postMessage({ type: 'show-window' }); return true; }
}));

// Public health check (minimal: no paths, IPs or device details)
app.get('/api/health', (req, res) => {
  try {
    const isDbOk = isDbHealthy();
    const ok = isDbOk && !migrationError;
    res.json({ status: ok ? 'OK' : 'DEGRADED', ok, version: appVersion() });
  } catch (err) {
    res.status(500).json({ status: 'ERROR', ok: false });
  }
});

// Authentication gate for every other /api route (login + health are exempted inside the middleware)
app.use('/api', requireAuth);
// Locked app (trial ended / subscription over / PC date wrong): everything but sign-in, license, export, update and health answers 402
app.use('/api', licenseLockGate);
// Plan gating: routes of features that are not in the installed licence answer 403 feature_not_in_plan
app.use('/api', featureGate);

// Authenticated detailed health report
app.get('/api/health/details', (req, res) => {
  try {
    const isDbOk = isDbHealthy();
    const device = get(`SELECT * FROM attendance_devices LIMIT 1`);
    const isConfigured = Boolean(device && device.ip_address && device.ip_address.trim());
    const isReachable = device ? (device.status === 'Connected' || device.status === 'Protocol Verified' || device.status === 'Sync Successful') : false;

    res.json({
      status: migrationError ? 'DEGRADED' : 'OK',
      migrationsOk: !migrationError,
      app: 'NexStaff — Smart Payroll',
      database: {
        type: 'SQLite',
        status: isDbOk ? 'Healthy' : 'Degraded',
        integrity: isDbOk ? 'ok' : 'check_failed',
        path: dbPath
      },
      attendanceDevice: {
        configured: isConfigured,
        reachable: isReachable,
        status: device ? device.status : 'Not Configured',
        deviceName: device ? device.device_name : null,
        ipAddress: device ? device.ip_address : null,
        lastSuccessfulConnection: device ? device.last_sync : null
      },
      attendanceService: 'Running',
      active_sse_clients: getActiveSseClientCount(),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ status: 'ERROR', error: err.message });
  }
});

// Single Authoritative SSE Real-Time Event Stream Endpoint (token via ?token=)
app.get('/api/events', handleAttendanceEventsStream);

// Register Feature Module Routes
app.use('/api/admin/update', createUpdateRouter({
  dataDir: path.dirname(dbPath),
  getVersion: appVersion,
  isBusy: () => hasActiveJobs() || pendingJobCount() > 0,
  broadcast: broadcastAttendanceEvent
}));
app.use('/api/admin', createDataTransferRouter({ dataDir: path.dirname(dbPath) }));
app.use('/api/auth', authRoutes);
app.use('/api/license', licenseRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/devices/adms', admsAdminRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/payroll', payrollRoutes);
app.use('/api/loans', loanRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/configurations', configurationRoutes);
app.use('/api', systemRoutes);

// Built UI for browser clients (dev: <repo>/dist, packaged: app.asar/dist). Non-API GETs fall back to index.html (SPA).
const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const hasUi = fs.existsSync(path.join(distDir, 'index.html'));
if (hasUi) {
  app.use(express.static(distDir, {
    index: 'index.html',
    setHeaders: (res, file) => { if (/manifest\.json$/i.test(file)) res.type('application/manifest+json').set('Cache-Control', 'no-cache'); }
  }));
  app.get(/^\/(?!api(\/|$)|iclock(\/|$)).*/, (req, res) => res.sendFile(path.join(distDir, 'index.html')));
}

// Status page when no built UI exists (Prevents "Cannot GET /")
app.get('/', (req, res) => {
  res.json({
    status: 'ONLINE',
    service: 'NexStaff Smart Payroll & Attendance Backend API',
    version: '1.0.0',
    database: 'SQLite Connected',
    endpoints: {
      health: '/api/health',
      configurations: '/api/configurations',
      employees: '/api/employees',
      payroll: '/api/payroll',
      adms: '/iclock/cdata'
    }
  });
});

const mainServer = app.listen(PORT, HOST, () => {
  console.log(`[Server] NexStaff REST API backend listening on http://${HOST}:${PORT}`);
  console.log(`[Server] SQLite Database File: ${dbPath}`);
  try { getAdmsLogger().log(`SERVER_START pid=${process.pid} port=${PORT}`); } catch { /* diagnostics only */ }
  try { const q = queueHistoryForNewDevices(); if (q.length) getAdmsLogger().log(`HISTORY_REQUEST_ON_START queued for ${q.map((c) => c.sn).join(',')}`); } catch (e) { console.error('[ADMS] history request on start failed:', e.message); }
  // Re-run background punch work that a restart/crash interrupted (raw rows are already stored; idempotent)
  setTimeout(() => { try { resumePendingJobs(); } catch (e) { console.error('[Jobs] resume failed:', e.message); } }, 1000).unref?.();
  // Absent rows for missed past days on startup + every day at 00:05 local time (background job, idempotent)
  try { startDailyRollover(); } catch (e) { console.error('[Rollover] could not start:', e.message); }
  // Daily 23:30 backup + startup catch-up + monthly (8 years) + pre-upgrade snapshot; deferred so the startup burst is not competing
  license.init(); syncOwnerAllowFlag(); // starts the 15-day trial clock on first start (also right after updating from an unlicensed version)
  try { recordSuccessfulStart(dbPath, appVersion()); } catch (e) { console.error('[Version]', e.message); }
  try { startBackupScheduler({ appVersion: process.env.NEXSTAFF_VERSION || null }); } catch (e) { console.error('[Backup] could not start:', e.message); }
  // Desktop tray status (Electron utilityProcess only): device connection, last punch, last backup
  if (process.parentPort) {
    const publish = () => {
      try {
        const d = getAdmsDeviceStatus();
        const b = getBackupStatus();
        process.parentPort.postMessage({ type: 'status', device: { connected: d.status === 'Connected', status: d.status }, lastPunchAt: d.sync?.lastAttlogAt || null, backup: { lastOkAt: b.lastOkAt, state: b.state } });
      } catch { /* status is best effort */ }
    };
    publish();
    setInterval(publish, 30000).unref?.();
  }
});
attachConnectionDiagnostics(mainServer);
mainServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[Server Error] Port ${PORT} is already in use. Another NexStaff server is probably already running on this PC.`);
  } else {
    console.error(`[Server Error] Could not start REST API on ${HOST}:${PORT}: ${err.message}`);
  }
});

// ADMS_PORT is a deprecated alias: one port (PORT) serves both the UI/API and ADMS device push.
if (process.env.ADMS_PORT && Number(process.env.ADMS_PORT) !== Number(PORT)) {
  console.warn(`[Server] ADMS_PORT=${process.env.ADMS_PORT} is deprecated and ignored; everything is served on PORT ${PORT}.`);
}

// Automatic Background Attendance Device Sync Engine (Server PC Polling Fallback)
import { syncAttendanceFromTerminal } from '../features/attendance/backend/deviceAdapter.js';
import { isTcpAccessEnabled, isPushDevice } from '../features/attendance/backend/deviceProtocol.js';

let isAutoSyncRunning = false;
const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes fallback

async function runAutoAttendanceSync() {
  if (isAutoSyncRunning) return;
  isAutoSyncRunning = true;
  try {
    const devices = all(`SELECT * FROM attendance_devices WHERE ip_address IS NOT NULL AND ip_address != ''`);
    for (const dev of devices) {
      if (isPushDevice(dev)) continue; // ADMS push devices are never polled over TCP
      try {
        await syncAttendanceFromTerminal(dev.id);
      } catch (err) {
        console.warn(`[AutoSync Notice] Terminal ${dev.device_name} (${dev.ip_address}): ${err.message}`);
      }
    }
  } catch (err) {
    console.error('[AutoSync Error]:', err.message);
  } finally {
    isAutoSyncRunning = false;
  }
}

// TCP polling is OFF by default: the terminal is already connected over TCP (port 4370) to another
// attendance application that must not be disturbed. Punches arrive via ADMS push (/iclock) only.
if (isTcpAccessEnabled()) {
  console.log('[AutoSync] TCP_AUTO_SYNC=true: TCP polling of non-push devices ENABLED (every 5 minutes)');
  setInterval(runAutoAttendanceSync, AUTO_SYNC_INTERVAL_MS);
} else {
  console.log('[AutoSync] ADMS push mode: TCP polling/test/sync DISABLED (set TCP_AUTO_SYNC=true to enable)');
}

export default app;
