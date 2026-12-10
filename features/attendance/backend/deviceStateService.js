import { get, run } from '../../../server/db.js';
import { ADMS_OPTION_VALUES } from './deviceProtocol.js';
import { broadcastAttendanceEvent } from './attendanceEventService.js';
import {
  computeConnection, isReceiving, describePunch, cleanIp, secondsSince
} from './deviceStatusLogic.js';

/**
 * The ONE source of ADMS device status: table adms_device_state (survives restarts).
 * Every request from the machine (/iclock/*, .aspx variants, table=options, ...) goes through
 * recordAdmsActivity; the Devices card, dashboard and SSE all read getAdmsDeviceStatus.
 */
const SERVER_PORT = () => Number(process.env.PORT) || 8888;
const isRealSn = (sn) => !!sn && sn !== 'UNKNOWN_SN' && sn !== 'MB160';

/**
 * Record an incoming ADMS request.
 * info: { deviceName, userCount, transactionCount } (only provided fields overwrite);
 * attlog: true when the request carried ATTLOG punches.
 */
export function recordAdmsActivity({ ip, sn, requestType, info = null, attlog = false }) {
  if (!isRealSn(sn)) return null;
  const nowIso = new Date().toISOString();
  const cleaned = cleanIp(ip);
  try {
    run(
      `INSERT INTO adms_device_state
         (sn, last_seen, ip, last_request_type, last_request_at, device_name, user_count, transaction_count, last_attlog_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sn) DO UPDATE SET
         last_seen = excluded.last_seen,
         ip = COALESCE(excluded.ip, adms_device_state.ip),
         last_request_type = excluded.last_request_type,
         last_request_at = excluded.last_request_at,
         device_name = COALESCE(excluded.device_name, adms_device_state.device_name),
         user_count = COALESCE(excluded.user_count, adms_device_state.user_count),
         transaction_count = COALESCE(excluded.transaction_count, adms_device_state.transaction_count),
         last_attlog_at = COALESCE(excluded.last_attlog_at, adms_device_state.last_attlog_at)`,
      [
        sn, nowIso, cleaned, requestType || null, nowIso,
        info?.deviceName ?? null, info?.userCount ?? null, info?.transactionCount ?? null,
        attlog ? nowIso : null
      ]
    );
  } catch (e) {
    console.error('[ADMS] Failed to persist device status:', e.message);
    return null;
  }

  // Keep the legacy device list in step (non-blocking)
  try {
    if (cleaned) {
      run(`UPDATE attendance_devices SET last_sync = datetime('now'), status = 'Connected' WHERE ip_address = ?`, [cleaned]);
    }
  } catch { /* non-blocking */ }

  const status = getAdmsDeviceStatus();
  try {
    broadcastAttendanceEvent('adms:status-updated', status);
    broadcastAttendanceEvent('device:status-changed', status);
  } catch { /* SSE is best effort */ }
  return status;
}

/**
 * Received-so-far totals and latest punch: O(1) reads of the adms_punch_summary counter row
 * (maintained by bumpPunchSummary as punches are stored). Never scans the punch tables.
 */
export function getReceivedPunchSummary() {
  const row = get(`SELECT received_count, latest_ts, latest_code, latest_pin FROM adms_punch_summary WHERE id = 1`);
  if (!row) return { receivedCount: 0, latestTimestamp: null, lastPunch: null };
  let name = null;
  if (row.latest_code) name = get(`SELECT name FROM employees WHERE employee_code = ?`, [row.latest_code])?.name || null;
  return {
    receivedCount: row.received_count || 0,
    latestTimestamp: row.latest_ts || null,
    lastPunch: row.latest_ts
      ? {
          timestamp: row.latest_ts,
          employeeCode: row.latest_code || null,
          employeeName: name,
          pin: row.latest_pin || null,
          matched: !!row.latest_code,
          label: describePunch({ employeeCode: row.latest_code, employeeName: name, pin: row.latest_pin })
        }
      : null
  };
}

/** Adjust the received counter by `delta` newly stored ADMS punches and advance the latest punch if newer. */
export function bumpPunchSummary(delta, latest = null) {
  run(`INSERT OR IGNORE INTO adms_punch_summary (id, received_count) VALUES (1, 0)`);
  if (delta) run(`UPDATE adms_punch_summary SET received_count = MAX(0, received_count + ?) WHERE id = 1`, [delta]);
  if (latest?.ts) {
    run(
      `UPDATE adms_punch_summary SET latest_ts = ?, latest_code = ?, latest_pin = ? WHERE id = 1 AND (latest_ts IS NULL OR latest_ts <= ?)`,
      [latest.ts, latest.code || null, latest.pin || null, latest.ts]
    );
  }
}
/** Live device status computed from the persisted adms_device_state. */
export function getAdmsDeviceStatus(nowMs = Date.now()) {
  let row = null;
  let summary = { receivedCount: 0, latestTimestamp: null, lastPunch: null };
  try {
    row = get(`SELECT * FROM adms_device_state WHERE last_seen IS NOT NULL ORDER BY last_seen DESC LIMIT 1`) || null;
    summary = getReceivedPunchSummary();
  } catch (e) {
    console.error('[ADMS] Failed to read device status:', e.message);
  }
  const { status, isAlive } = computeConnection(row?.last_seen, nowMs);
  let lastSeenFormatted = 'Never';
  if (row?.last_seen) {
    const ms = Date.parse(row.last_seen.includes('T') ? row.last_seen : `${row.last_seen.replace(' ', 'T')}Z`);
    if (!Number.isNaN(ms)) {
      lastSeenFormatted = new Date(ms).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
      });
    }
  }
  return {
    deviceName: row?.device_name || null,
    model: row?.device_name || null,
    ipAddress: row?.ip || null,
    serialNumber: row?.sn || null,
    lastSeen: row?.last_seen || null,
    lastSeenFormatted,
    lastSeenSecondsAgo: secondsSince(row?.last_seen, nowMs),
    pollIntervalSeconds: ADMS_OPTION_VALUES.Delay,
    lastRequestType: row?.last_request_type || null,
    lastRequestAt: row?.last_request_at || null,
    userCount: row?.user_count ?? null,
    transactionCount: row?.transaction_count ?? null,
    lastPunch: summary.lastPunch,
    sync: {
      receivedCount: summary.receivedCount,
      latestTimestamp: summary.latestTimestamp,
      receiving: isReceiving(row?.last_attlog_at, nowMs),
      lastAttlogAt: row?.last_attlog_at || null
    },
    protocol: 'ADMS',
    serverPort: SERVER_PORT(),
    status,
    isAlive
  };
}
