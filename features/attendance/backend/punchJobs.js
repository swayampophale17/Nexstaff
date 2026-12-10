import { get, run, all } from '../../../server/db.js';
import { startJob, listJobs } from '../../../server/jobs.js';
import { parseADMSBody } from './deviceProtocol.js';
import { processRawPunches, processRawPunchesAsync, reprocessUnmatchedPunchesAsync } from './attendanceLogic.js';

/**
 * Background punch jobs. The raw ATTLOG body (or the "reprocess" intent) is stored in pending_jobs BEFORE the
 * device is acknowledged and removed only after the job finished. All work is idempotent, so a crash simply
 * means resumePendingJobs() runs it again on the next start.
 */
const ATTLOG_SOURCE = 'eSSL MB160 ADMS Push';

function savePending(type, payload) {
  return run(`INSERT INTO pending_jobs (type, payload) VALUES (?, ?)`, [type, JSON.stringify(payload)]).lastInsertRowid;
}
const dropPending = (id) => { try { run(`DELETE FROM pending_jobs WHERE id = ?`, [id]); } catch (e) { console.error('[Jobs] pending cleanup failed:', e.message); } };

function runAttlog(pendingId, payload, { punches = null, resumed = false } = {}) {
  const { sn, deviceId, query, body } = payload;
  const list = punches || parseADMSBody(body, query || {}).map((p) => ({ ...p, deviceSn: sn }));
  return startJob({
    type: 'attlog',
    label: 'Processing device history',
    run: async (progress) => {
      if (!list.length) { dropPending(pendingId); return { totalRecords: 0 }; }
      const result = await processRawPunchesAsync(list, ATTLOG_SOURCE, deviceId ?? null, sn ? `Device SN: ${sn}` : 'ADMS Push', {
        onProgress: progress, touchDuplicates: resumed
      });
      dropPending(pendingId);
      console.log(`[ADMS PUSH_SUCCESS] SN: ${sn} | parsed: ${list.length} | matched: ${result.matchedCount} | duplicates: ${result.duplicatesCount} | unmatched: ${result.unmatchedCount}`);
      return result;
    }
  });
}

/** Store the raw batch durably, queue the recompute and return immediately (the caller then acks the device). */
export function enqueueAttlogBatch({ sn, deviceId, query, body, punches }) {
  const payload = { sn, deviceId: deviceId ?? null, query: { ...query }, body };
  const pendingId = savePending('attlog', payload);
  return runAttlog(pendingId, payload, { punches }).job;
}

/** Largest ATTLOG push handled inside the HTTP request; bigger batches (device history) go to the background job. */
export const LIVE_BATCH_MAX = 200;

/**
 * Live path for a normal push (a few punches): store + recompute those employee-days in ONE short transaction and
 * broadcast the finished days, all before the device is acknowledged. The commit is the durability point, so no
 * pending job row is needed. Returns the import summary.
 */
export function processAttlogNow({ sn, deviceId, punches }) {
  const result = processRawPunches(punches, ATTLOG_SOURCE, deviceId ?? null, sn ? `Device SN: ${sn}` : 'ADMS Push');
  console.log(`[ADMS PUSH_SUCCESS] SN: ${sn} | parsed: ${punches.length} | matched: ${result.matchedCount} | duplicates: ${result.duplicatesCount} | unmatched: ${result.unmatchedCount} | live`);
  return result;
}

function runReprocess(pendingId) {
  return startJob({
    type: 'reprocess',
    label: 'Linking punches',
    run: async (progress) => {
      const result = await reprocessUnmatchedPunchesAsync({ onProgress: progress });
      dropPending(pendingId);
      return result;
    }
  });
}

/** Queue "link unmatched punches to employees" unless one is already waiting to start. */
export function enqueueReprocessUnmatched() {
  const waiting = listJobs({ active: true }).find((j) => j.type === 'reprocess' && j.status === 'queued');
  if (waiting) return waiting;
  const pendingId = savePending('reprocess', {});
  return runReprocess(pendingId).job;
}

/** Startup: re-run every job that was queued or interrupted by a restart/crash. Returns the number resumed. */
export function resumePendingJobs() {
  let rows = [];
  try { rows = all(`SELECT id, type, payload FROM pending_jobs ORDER BY id ASC`); } catch (e) { console.error('[Jobs] cannot read pending jobs:', e.message); return 0; }
  for (const row of rows) {
    try {
      if (row.type === 'attlog') runAttlog(row.id, JSON.parse(row.payload), { resumed: true });
      else if (row.type === 'reprocess') runReprocess(row.id);
      else dropPending(row.id);
    } catch (e) {
      console.error(`[Jobs] could not resume pending job ${row.id}:`, e.message);
    }
  }
  // Installs from before this job system: unmatched punches may already be waiting although employees exist now
  try {
    const hasReprocess = rows.some((r) => r.type === 'reprocess');
    if (!hasReprocess && get(`SELECT 1 AS x FROM unmatched_punches WHERE resolved_at IS NULL LIMIT 1`)
        && get(`SELECT 1 AS x FROM employees LIMIT 1`)) {
      enqueueReprocessUnmatched();
      rows.push({ type: 'reprocess-auto' });
    }
  } catch (e) { console.error('[Jobs] startup reprocess check failed:', e.message); }
  if (rows.length) console.log(`[Jobs] Resumed ${rows.length} pending background job(s) after restart`);
  return rows.length;
}

export const pendingJobCount = () => get(`SELECT COUNT(*) AS c FROM pending_jobs`)?.c || 0;