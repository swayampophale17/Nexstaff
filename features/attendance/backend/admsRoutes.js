import express from 'express';
import { stripAspx } from '../../../server/admsDiagnostics.js';
import { parseADMSBody, buildADMSOptionsResponse } from './deviceProtocol.js';
import { enqueueAttlogBatch, processAttlogNow, LIVE_BATCH_MAX } from './punchJobs.js';
import { recordAdmsActivity, getAdmsDeviceStatus } from './deviceStateService.js';
import { parseDeviceOptions, parseInfoParam } from './deviceStatusLogic.js';
import { get, run } from '../../../server/db.js';
import { checkAdmsSender, isBoundSn, senderIp } from './admsTrust.js';
import {
  autoQueueOnFirstHandshake, takeNextCommand, applyCommandResults, parseUserRecords, importDeviceUsers,
  handleOperlogDeletions, reconcileFullUserList, storeBackupTemplates, ingestHistoryRows
} from './admsCommandService.js';

const router = express.Router();

// Some terminal firmwares request /iclock/cdata.aspx, /getrequest.aspx, ...: serve them with the same handlers
router.use((req, res, next) => { req.url = stripAspx(req.url); next(); });

// Sender trust (see admsTrust.js). State-changing / data endpoints only answer a bound terminal; anything else gets a
// plain OK (so a stray terminal does not loop) and NOTHING is stored or executed. The peer address comes from the
// socket only: x-forwarded-for is never trusted on these pre-auth routes.
const GUARDED = new Set(['/cdata', '/getrequest', '/devicecmd', '/fdata', '/registry', '/querydata']);
router.use((req, res, next) => {
  if (!GUARDED.has(req.path) || (req.path === '/querydata' && req.method === 'GET')) return next();
  const verdict = checkAdmsSender(req);
  if (!verdict.ok) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send('OK');
  }
  req.admsTrusted = true;
  req.admsDeviceId = verdict.deviceId;
  next();
});

// EVERY trusted request from a terminal (any path, .aspx or not, any table) refreshes the one persisted status row.
// Terminals send SN on every request; requests without SN (browsers, curl) are not device traffic.
router.use((req, res, next) => {
  const sn = req.query.SN || req.query.sn;
  if (sn && req.path !== '/status' && (req.admsTrusted || isBoundSn(String(sn)))) {
    const table = req.query.table || req.query.Table;
    const pathOnly = String(req.originalUrl || req.url).split('?')[0];
    const remoteIp = senderIp(req);
    try {
      recordAdmsActivity({
        ip: remoteIp,
        sn: String(sn),
        requestType: `${req.method} ${pathOnly}${table ? ` (table=${table})` : ''}`,
        info: req.query.INFO ? parseInfoParam(String(req.query.INFO)) : null
      });
    } catch (e) {
      console.error('[ADMS] status update failed:', e.message);
    }
  }
  next();
});

/**
 * Helper to log ADMS hardware requests
 */
function logADMS(type, req, extra = {}) {
  const timestamp = new Date().toISOString();
  const remoteIp = senderIp(req) || 'Unknown IP';
  const sn = req.query.SN || req.query.sn || extra.sn || 'UNKNOWN_SN';
  const table = req.query.table || req.query.Table || extra.table || 'N/A';
  
  console.log(`[ADMS ${type}] [${timestamp}] Remote: ${remoteIp} | SN: ${sn} | Table: ${table} | Query: ${JSON.stringify(req.query)}`, extra);
}

/**
 * Persisted per-terminal data stamps (adms_device_state). A stamp is only advanced AFTER the
 * corresponding push was stored, so a failed push is re-sent by the device.
 */
function getDeviceStamps(sn) {
  try {
    const row = get(`SELECT attlog_stamp, operlog_stamp, users_received_at, request_full_history FROM adms_device_state WHERE sn = ?`, [sn]);
    // Hold OPERLOG at None until device users arrived, so the device uploads its existing USER lines
    return {
      fullHistory: Number(row?.request_full_history) === 1,
      attlogStamp: row?.attlog_stamp || null,
      operlogStamp: row?.users_received_at ? (row?.operlog_stamp || null) : null
    };
  } catch (e) {
    console.error('[ADMS] Failed to read device stamps:', e.message);
    return {};
  }
}

function saveDeviceStamp(sn, table, stamp) {
  const column = table === 'ATTLOG' ? 'attlog_stamp' : table === 'OPERLOG' ? 'operlog_stamp' : null;
  if (!column || !stamp || !sn || sn === 'UNKNOWN_SN') return;
  try {
    // column is chosen from a fixed whitelist above, never from user input
    run(
      `INSERT INTO adms_device_state (sn, ${column}, last_seen) VALUES (?, ?, ?)
       ON CONFLICT(sn) DO UPDATE SET ${column} = excluded.${column}, last_seen = excluded.last_seen${table === 'ATTLOG' ? ', request_full_history = 0' : ''}`,
      [sn, String(stamp), new Date().toISOString()]
    );
  } catch (e) {
    // Data is already stored; a missed stamp only causes a harmless (de-duplicated) re-send.
    console.error('[ADMS] Failed to persist device stamp:', e.message);
  }
}

/**
 * Endpoint to get current live ADMS device connection status
 * GET /iclock/status or /api/devices/adms-status
 */
router.get('/status', (req, res) => {
  res.json(getAdmsDeviceStatus());
});

/**
 * 1. Device Handshake / Options Registry Endpoint
 * GET /iclock/cdata?SN=...&options=all&pushver=...
 */
router.get('/cdata', (req, res) => {
  const sn = req.query.SN || req.query.sn || 'MB160';
  const options = req.query.options || req.query.PushOptionsFlag;
  const remoteIp = senderIp(req);

  logADMS('HANDSHAKE_GET', req, { sn, options });
  if (req.query.SN || req.query.sn) {
    try {
      autoQueueOnFirstHandshake(sn);
    } catch (e) {
      console.error('[ADMS] Failed to auto-queue user import:', e.message);
    }
  }

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (sn || options) {
    const configBody = buildADMSOptionsResponse(sn, getDeviceStamps(sn));
    res.send(configBody);
  } else {
    res.send('OK');
  }
});

/**
 * 2. Heartbeat & Remote Command Polling Endpoint
 * GET /iclock/getrequest?SN=...
 */
router.get('/getrequest', (req, res) => {
  const sn = req.query.SN || req.query.sn;
  const remoteIp = senderIp(req);

  logADMS('HEARTBEAT_GET', req, { sn });

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  let cmdLine = null;
  try {
    cmdLine = takeNextCommand(sn);
  } catch (e) {
    console.error('[ADMS] Failed to fetch pending command:', e.message);
  }
  res.send(cmdLine || 'OK');
});

/**
 * 3. Attendance Log & Data Push Endpoint
 * POST /iclock/cdata?SN=...&table=ATTLOG&Stamp=...
 */
router.post('/cdata', express.text({ type: '*/*', limit: '50mb' }), (req, res) => {
  const sn = req.query.SN || req.query.sn || 'UNKNOWN_SN';
  const tableParam = req.query.table || req.query.Table;
  const table = (tableParam || 'ATTLOG').toUpperCase();
  const remoteIp = senderIp(req);
  const bodyText = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || '');
  const stamp = req.query.Stamp || req.query.stamp;

  logADMS('PUSH_POST', req, { sn, table, payloadLength: bodyText.length });

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');

  // Only ATTLOG carries punches. Other tables (OPERLOG, USERINFO, ...) are acknowledged
  // but never stored. If the table param is missing, fall back to a strict content check:
  // a line starting with a PIN, a tab/comma/space separator and a YYYY-MM-DD HH:MM timestamp.
  const looksLikePunchData = /^\s*[^\s,]+[\t, ]+\d{4}[-/]\d{2}[-/]\d{2}[ T]+\d{1,2}:\d{2}/m.test(bodyText);
  const isAttlog = tableParam ? String(tableParam).toUpperCase() === 'ATTLOG' : looksLikePunchData;

  try {
    if (isAttlog) {
      const punches = parseADMSBody(bodyText, req.query).map(p => ({ ...p, deviceSn: sn }));

      if (punches.length > 0) {
        // The trust check already resolved (or paired) the registered device for this SN
        const deviceId = req.admsDeviceId || null;
        try {
          if (deviceId) run(`UPDATE attendance_devices SET last_sync = datetime('now'), status = 'Connected' WHERE id = ?`, [deviceId]);
        } catch (e) {
          // Non-critical
        }

        // Durable first, expensive later: the raw batch is stored in ONE insert and the punch storage + day
        // recompute run as a background job (chunked, resumed on startup if the app stops meanwhile).
        // Throws on storage failure -> caught below -> HTTP 500 so the device retries.
        // Small pushes (the normal case: one live punch) are stored AND recomputed right here, so the screens get the
        // finished day before the device even receives its OK. Big batches (device history) run as a background job.
        let job = null;
        if (punches.length <= LIVE_BATCH_MAX) processAttlogNow({ sn, deviceId, punches });
        else job = enqueueAttlogBatch({ sn, deviceId, query: req.query, body: bodyText, punches });

        // Batch is stored at this point; failures below must not trigger a retry.
        try {
          recordAdmsActivity({ ip: remoteIp, sn, requestType: `POST ${String(req.originalUrl).split('?')[0]} (${table})`, attlog: true });
        } catch (e) {
          console.error('[ADMS PUSH] Non-critical post-store activity error:', e);
        }

        logADMS('PUSH_QUEUED', req, { sn, table, parsedRecords: punches.length, jobId: job ? job.id : 'live' });
        // Storage succeeded: advance the stamp, then acknowledge with plain OK
        saveDeviceStamp(sn, 'ATTLOG', stamp);
        return res.send('OK');
      }

      // Batch with data lines of which none parsed: acknowledge but do NOT advance the stamp
      if (/\S/.test(bodyText)) {
        console.warn(`[ADMS PUSH] SN: ${sn} | ATTLOG batch had no parsable punch lines; stamp not advanced`);
      } else {
        saveDeviceStamp(sn, 'ATTLOG', stamp);
      }
    } else if (table === 'OPERLOG' || table === 'USERINFO') {
      // Operation log carries USER lines when users are enrolled/queried (FP lines are ignored).
      // Import them, then remember the stamp so the log is not re-sent forever.
      const users = parseUserRecords(bodyText);
      if (users.length > 0) importDeviceUsers(users, { sn });
      if (table === 'OPERLOG') {
        // user deleted on the machine (OPLOG 103 / 9): flag the employee, never change the status automatically
        handleOperlogDeletions(bodyText, { sn });
        storeBackupTemplates(sn, bodyText);
        saveDeviceStamp(sn, 'OPERLOG', stamp);
      } else if (users.length > 0) {
        reconcileFullUserList(users, { sn }); // a USERINFO push is the full list: users missing from it were removed
      }
    }

    if (table === 'OPTIONS') {
      recordAdmsActivity({ ip: remoteIp, sn, requestType: `POST ${String(req.originalUrl).split('?')[0]} (table=options)`, info: parseDeviceOptions(bodyText) });
    }
    res.send('OK');
  } catch (err) {
    // Do NOT reply OK here: a non-OK status makes the device keep the records and retry.
    console.error(`[ADMS PUSH_ERROR] SN: ${sn} | Table: ${table} | Failed to process push:`, err);
    logADMS('PUSH_ERROR', req, { sn, table, error: err.message });
    res.status(500).send('ERROR');
  }
});

/**
 * 4. Device Command Result Endpoint
 * POST /iclock/devicecmd?SN=...
 */
router.post('/devicecmd', express.text({ type: '*/*' }), (req, res) => {
  const remoteIp = senderIp(req);
  const sn = req.query.SN || req.query.sn || null;
  const bodyText = typeof req.body === 'string' ? req.body : '';
  logADMS('CMD_RESULT_POST', req, { body: bodyText });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  try {
    storeBackupTemplates(sn, bodyText);
    applyCommandResults(sn, bodyText);
    ingestHistoryRows(sn, bodyText);
    // Some firmware returns the queried rows in the result body itself
    const users = parseUserRecords(bodyText);
    if (users.length > 0) {
      importDeviceUsers(users, { sn });
      reconcileFullUserList(users, { sn });
    }
  } catch (e) {
    console.error('[ADMS] Failed to record command result:', e.message);
  }
  res.send('OK');
});

/**
 * 5. Photo Upload Endpoint
 * POST /iclock/fdata
 */
router.post('/fdata', (req, res) => {
  const remoteIp = senderIp(req);
  logADMS('PHOTO_POST', req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send('OK');
});

/**
 * 6. Misc ADMS stubs (connectivity checks, registry, push-config, realtime, query data)
 */
router.get('/ping', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send('OK');
});

router.post('/registry', express.text({ type: '*/*' }), (req, res) => {
  const sn = req.query.SN || req.query.sn || 'UNKNOWN_SN';
  logADMS('REGISTRY_POST', req, { sn });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(`RegistryCode=${sn}`);
});

router.all('/push', express.text({ type: '*/*' }), (req, res) => {
  logADMS('PUSH_CONFIG', req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send('OK');
});

// Realtime events: logged only. Punches are stored from the ATTLOG push, never parsed from rtdata.
router.all('/rtdata', express.text({ type: '*/*', limit: '10mb' }), (req, res) => {
  const bodyText = typeof req.body === 'string' ? req.body : '';
  logADMS('RTDATA', req, { payloadLength: bodyText.length, preview: bodyText.slice(0, 200) });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send('OK');
});

router.get('/querydata', (req, res) => {
  logADMS('QUERYDATA_GET', req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send('OK');
});

// Newer firmware posts "DATA QUERY" rows here (USERINFO PIN=.. Name=..)
router.post('/querydata', express.text({ type: '*/*', limit: '10mb' }), (req, res) => {
  const sn = req.query.SN || req.query.sn || null;
  const bodyText = typeof req.body === 'string' ? req.body : '';
  logADMS('QUERYDATA_POST', req, { payloadLength: bodyText.length });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  try {
    storeBackupTemplates(sn, bodyText);
    ingestHistoryRows(sn, bodyText);
    const users = parseUserRecords(bodyText);
    if (users.length > 0) {
      importDeviceUsers(users, { sn });
      reconcileFullUserList(users, { sn });
    }
    res.send('OK');
  } catch (err) {
    console.error('[ADMS QUERYDATA_ERROR]', err);
    res.status(500).send('ERROR');
  }
});

// Catch-all (must stay after every specific route): log unknown iclock paths and reply OK instead of 404
router.all('*', express.text({ type: '*/*' }), (req, res) => {
  logADMS('UNKNOWN_PATH', req, { method: req.method, path: req.path });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send('OK');
});

export default router;
