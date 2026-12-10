import { db, query, get, all, run, transaction } from '../../../server/db.js';
import { mapHardwareUserIdToEmployeeCode, normalizeVerifyMethod } from './deviceProtocol.js';
import { parseScheduleTimes, dayTimesFor, analyzePunches, attachVerifyMethods, debounceMinutesFrom, statusForWorkedHours, fullDayHoursOf, hourRulesFrom } from './scheduleUtils.js';
import { makeEmployeeResolver } from './employeeMatch.js';
import { broadcastAttendanceUpdated, broadcastPunchReceived } from './attendanceEventService.js';
import { bumpPunchSummary } from './deviceStateService.js';

/**
 * Adaptive PDF Column Matcher & Real Attendance Processing Engine (SQLite)
 */

export function parsePDFText(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];

  const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const records = [];

  for (const line of lines) {
    // Strip dates and times first so their digits are never mistaken for an employee code
    const codeSearchLine = line
      .replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{2}\/\d{2}\/\d{4}\b|\b\d{2}-\d{2}-\d{4}\b/g, ' ')
      .replace(/\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?\b/gi, ' ');
    const empCodeMatch = codeSearchLine.match(/(EMP\d{3,5}|\b[A-Z]{2,4}\d{2,5}\b|\b\d{3,5}\b)/i);
    const dateMatch = line.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{2}\/\d{2}\/\d{4}\b|\b\d{2}-\d{2}-\d{4}\b/);
    const timeMatch = line.match(/\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?\b/i);

    if (empCodeMatch && (dateMatch || timeMatch)) {
      const code = empCodeMatch[0].toUpperCase();
      const dateStr = dateMatch ? dateMatch[0] : new Date().toISOString().split('T')[0];
      const timeStr = timeMatch ? timeMatch[0] : '09:00:00';
      const isOut = /\b(out|exit|leave|checkout)\b/i.test(line);

      records.push({
        employeeCode: code,
        timestamp: `${dateStr} ${timeStr}`,
        direction: isOut ? 'OUT' : 'IN',
        rawLine: line
      });
    }
  }

  return records;
}

let bucketResolver = null;
/** dailyAttendance registers how a day maps to the dashboard lists (present / half / absent / leave), avoiding an import cycle. */
export function setBucketResolver(fn) { bucketResolver = fn; }

/**
 * One employee-day exactly as the screens hold it (same shape as a GET /attendance row, plus the punch list, the
 * verify method of the latest punch and the dashboard list `bucket` the employee now belongs to).
 * Read AFTER the recompute committed; null when the day has no attendance row.
 */
export function dayPayload(employeeId, date, debounceMinutes = undefined) {
  const row = get(
    `SELECT a.*, e.employee_code FROM attendance a LEFT JOIN employees e ON e.id = a.employee_id WHERE a.employee_id = ? AND a.date = ?`,
    [employeeId, date]
  );
  if (!row) return null;
  if (debounceMinutes === undefined) debounceMinutes = debounceMinutesFrom(get('SELECT punch_debounce_minutes FROM configurations ORDER BY id ASC LIMIT 1'));
  const stamps = all(
    `SELECT timestamp, verify_method FROM attendance_punches WHERE employee_id = ? AND timestamp >= ? AND timestamp < ? ORDER BY timestamp ASC, id ASC`,
    [employeeId, date, date + '~']
  );
  const punches = stamps.length ? attachVerifyMethods(analyzePunches(null, stamps.map((x) => x.timestamp), debounceMinutes).punches, stamps) : [];
  return {
    ...row, punches,
    verify_method: stamps.length ? (stamps[stamps.length - 1].verify_method || null) : null,
    bucket: bucketResolver ? bucketResolver(employeeId, date) : undefined
  };
}

/** Broadcast one `attendance:updated` per recomputed day (call AFTER the transaction committed). */
export function broadcastDayUpdates(days) {
  if (!days.length) return;
  const debounce = debounceMinutesFrom(get('SELECT punch_debounce_minutes FROM configurations ORDER BY id ASC LIMIT 1'));
  for (const d of days) {
    const payload = dayPayload(d.employeeId, d.date, debounce);
    if (payload) broadcastAttendanceUpdated(payload);
  }
}

/** Live notifications of a small import, sent once its transaction has committed: punch hints, then the finished days. */
function flushLive(ctx) {
  for (const ev of ctx.punchEvents) broadcastPunchReceived(ev);
  ctx.punchEvents.length = 0;
  if (ctx.touched.size <= 200) broadcastDayUpdates([...ctx.touched.values()]);
}

/**
 * Recomputes one employee-day of `attendance` from ALL stored attendance_punches of that day (never incrementally),
 * so out-of-order arrivals give the same result as in-order ones. Raw punches are never modified: double-tap
 * collapsing happens only in the calculation. Pairing rules: see analyzePunches (scheduleUtils.js).
 */
export function recomputeAttendanceDay(employeeId, date, scheduleTimes = undefined, debounceMinutes = undefined, hourRules = undefined) {
  if (scheduleTimes === undefined || debounceMinutes === undefined || hourRules === undefined) {
    const cfg = get('SELECT working_schedule, punch_debounce_minutes, half_day_min_hours, absent_below_hours FROM configurations ORDER BY id ASC LIMIT 1');
    if (scheduleTimes === undefined) scheduleTimes = parseScheduleTimes(cfg);
    if (debounceMinutes === undefined) debounceMinutes = debounceMinutesFrom(cfg);
    if (hourRules === undefined) hourRules = hourRulesFrom(cfg);
  }
  const stamps = all(
    `SELECT timestamp FROM attendance_punches WHERE employee_id = ? AND timestamp >= ? AND timestamp < ? ORDER BY timestamp ASC, id ASC`,
    [employeeId, date, date + '~']
  ).map(r => r.timestamp);
  if (!stamps.length) return null;

  const dayTimes = dayTimesFor(scheduleTimes, date);
  const a = analyzePunches(dayTimes, stamps, debounceMinutes);
  // Half Day / Absent for a short but complete day, from the configured thresholds (see statusForWorkedHours: a Half Day
  // schedule day such as Tuesday is always Present); a day with a missing punch stays Present (flagged for review)
  const status = a.missingPunch ? 'Present' : statusForWorkedHours(a.workedHours, dayTimes, { ...hourRules, fullDayHours: fullDayHoursOf(scheduleTimes) });
  const existing = get(`SELECT id FROM attendance WHERE employee_id = ? AND date = ?`, [employeeId, date]);
  const missing = a.missingPunch ? 1 : 0;
  if (existing) {
    run(
      `UPDATE attendance SET check_in = ?, check_out = ?, total_hours = ?, worked_hours = ?, late_minutes = ?, status = ?, missing_punch = ? WHERE id = ?`,
      [a.checkIn, a.checkOut, a.workedHours, a.workedHours, a.lateMinutes, status, missing, existing.id]
    );
  } else {
    run(
      `INSERT INTO attendance (employee_id, date, status, check_in, check_out, total_hours, worked_hours, late_minutes, missing_punch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [employeeId, date, status, a.checkIn, a.checkOut, a.workedHours, a.workedHours, a.lateMinutes, missing]
    );
  }
  return a;
}

const isAdmsSource = (source) => /ADMS/i.test(String(source || ''));
const tick = () => new Promise((resolve) => setImmediate(resolve));

function createImport(importSource, fileName, deviceId, total) {
  return run(
    `INSERT INTO import_history (source, file_name, device_id, imported_at, total_records, status)
     VALUES (?, ?, ?, datetime('now'), ?, 'Processing')`,
    [importSource, fileName, deviceId, total]
  ).lastInsertRowid;
}

function makeStoreCtx(importSource, deviceId, importId, { broadcast = false, touchDuplicates = false } = {}) {
  return {
    importSource, deviceId, importId, broadcast, touchDuplicates,
    isAdms: isAdmsSource(importSource),
    resolver: makeEmployeeResolver(),
    stmtPunch: db.prepare(
      `INSERT INTO attendance_punches (employee_id, device_id, timestamp, direction, raw_data, import_id, verify_method)
       VALUES (?, ?, ?, ?, ?, ?, ?)`),
    stmtUnmatched: db.prepare(
      `INSERT OR IGNORE INTO unmatched_punches (device_sn, device_id, pin, mapped_code, timestamp, status, raw_line, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    counts: { stored: 0, duplicates: 0, unmatched: 0 },
    unmatchedCodes: new Set(),
    touched: new Map(),
    punchEvents: [],
    latest: null
  };
}

/** Stores one chunk of punches (call inside a transaction). Days to recompute accumulate in ctx.touched (deduplicated). */
function storePunchChunk(ctx, chunk) {
  let newMatched = 0;
  let newUnmatched = 0;
  for (const p of chunk) {
    // Tolerant lookup (EMP30 / EMP030 / whitespace / case), exact code first
    const empId = ctx.resolver.resolve(p.employeeCode)?.id ?? null;
    // Unknown employee code: never auto-create employees; keep the punch for recovery (reprocessUnmatchedPunches).
    // device_sn is '' (not NULL) when unknown so UNIQUE(pin, timestamp, device_sn) can de-duplicate replays.
    if (empId === null) {
      ctx.counts.unmatched++;
      if (p.employeeCode) ctx.unmatchedCodes.add(String(p.employeeCode));
      const pin = String(p.hardwareUserId ?? p.employeeCode ?? '');
      const info = ctx.stmtUnmatched.run(
        p.deviceSn || '', ctx.deviceId, pin, p.employeeCode ? String(p.employeeCode) : null,
        p.timestamp, p.direction || 'IN', p.rawData || p.rawLine || null, ctx.importSource
      );
      if (info.changes > 0) {
        newUnmatched++;
        if (ctx.isAdms && (!ctx.latest || p.timestamp >= ctx.latest.ts)) ctx.latest = { ts: p.timestamp, code: null, pin };
      }
      continue;
    }
    const verifyMethod = p.verifyMethod ? normalizeVerifyMethod(p.verifyMethod) : 'other';
    const date = p.timestamp.substring(0, 10);
    try {
      // raw_data keeps only what no column holds (a PDF line); device punches are fully described by the columns
      ctx.stmtPunch.run(empId, ctx.deviceId, p.timestamp, p.direction || 'IN', p.rawLine || null, ctx.importId, verifyMethod);
      ctx.touched.set(`${empId}|${date}`, { employeeId: empId, date });
      if (ctx.broadcast) {
        ctx.punchEvents.push({ employeeCode: p.employeeCode, employee_id: empId, date, timestamp: p.timestamp, direction: p.direction || 'IN', verifyMethod });
      }
      ctx.counts.stored++;
      newMatched++;
      if (ctx.isAdms && (!ctx.latest || p.timestamp >= ctx.latest.ts)) ctx.latest = { ts: p.timestamp, code: p.employeeCode, pin: null };
    } catch (err) {
      if (err.code === 'SQLITE_CONSTRAINT' || (err.message && err.message.includes('UNIQUE constraint failed'))) {
        ctx.counts.duplicates++;
        if (ctx.touchDuplicates) ctx.touched.set(`${empId}|${date}`, { employeeId: empId, date });
      } else {
        throw err;
      }
    }
  }
  if (ctx.isAdms && (newMatched || newUnmatched || ctx.latest)) {
    bumpPunchSummary(newMatched + newUnmatched, ctx.latest);
    ctx.latest = null;
  }
}

function recomputeTouched(ctx, scheduleTimes, debounceMinutes, days = [...ctx.touched.values()]) {
  for (const d of days) recomputeAttendanceDay(d.employeeId, d.date, scheduleTimes, debounceMinutes, ctx.hourRules);
}

function finishResult(ctx, total) {
  const matchedCount = ctx.counts.stored + ctx.counts.duplicates;
  const codesList = [...ctx.unmatchedCodes];
  if (codesList.length > 0) {
    console.warn(`[Attendance Import #${ctx.importId}] Unmatched employee codes (no employee created): ${codesList.slice(0, 50).join(', ')}${codesList.length > 50 ? ` (+${codesList.length - 50} more)` : ''}`);
  }
  return {
    success: true,
    importId: ctx.importId,
    totalRecords: total,
    matchedCount,
    unmatchedCount: ctx.counts.unmatched,
    duplicatesCount: ctx.counts.duplicates,
    unmatchedCodes: codesList,
    message: `Import completed: ${matchedCount} matched (${ctx.counts.duplicates} duplicates skipped), ${ctx.counts.unmatched} unmatched.` +
      (codesList.length ? ` Unmatched codes: ${codesList.slice(0, 50).join(', ')}` : '')
  };
}

function completeImport(ctx) {
  const matchedCount = ctx.counts.stored + ctx.counts.duplicates;
  run(
    `UPDATE import_history SET matched_count = ?, unmatched_count = ?, duplicates_count = ?, status = 'Completed' WHERE id = ?`,
    [matchedCount, ctx.counts.unmatched, ctx.counts.duplicates, ctx.importId]
  );
  return matchedCount;
}

/** Synchronous import (PDF, TCP sync: small batches). Big batches use processRawPunchesAsync. */
export function processRawPunches(punches, importSource = 'PDF', deviceId = null, fileName = null) {
  if (!Array.isArray(punches) || punches.length === 0) {
    throw new Error('No valid attendance records found in the provided PDF file text.');
  }
  const importId = createImport(importSource, fileName, deviceId, punches.length);
  const configRow = get('SELECT working_schedule, punch_debounce_minutes, half_day_min_hours, absent_below_hours FROM configurations ORDER BY id ASC LIMIT 1');
  const scheduleTimes = parseScheduleTimes(configRow);
  const debounceMinutes = debounceMinutesFrom(configRow);
  const ctx = makeStoreCtx(importSource, deviceId, importId, { broadcast: punches.length <= 100 });
  try {
    transaction(() => {
      storePunchChunk(ctx, punches);
      recomputeTouched(ctx, scheduleTimes, debounceMinutes);
      completeImport(ctx);
    })();
  } catch (err) {
    try { run(`UPDATE import_history SET status = 'Failed' WHERE id = ?`, [importId]); } catch { /* ignore */ }
    throw err;
  }
  flushLive(ctx);
  // the days were announced one by one above (live: true), so screens must not refresh for this summary
  broadcastAttendanceUpdated({ importId, matchedCount: ctx.counts.stored + ctx.counts.duplicates, duplicatesCount: ctx.counts.duplicates, live: ctx.touched.size <= 200 });
  return finishResult(ctx, punches.length);
}

/**
 * Chunked import for big batches: stores punches in short transactions (yielding to the event loop between
 * chunks), then recomputes each affected (employee, date) exactly once, also in chunks.
 * Idempotent: a re-run after a crash skips stored punches (UNIQUE) and, with touchDuplicates, still recomputes their days.
 * opts: { chunkSize, dayChunkSize, onProgress({phase, done, total}), importId, touchDuplicates }
 */
export async function processRawPunchesAsync(punches, importSource = 'PDF', deviceId = null, fileName = null, opts = {}) {
  if (!Array.isArray(punches) || punches.length === 0) {
    throw new Error('No valid attendance records found in the provided PDF file text.');
  }
  const { chunkSize = 1000, dayChunkSize = 200, onProgress = () => {}, touchDuplicates = false } = opts;
  const importId = opts.importId || createImport(importSource, fileName, deviceId, punches.length);
  if (opts.onImportId) opts.onImportId(importId);
  const configRow = get('SELECT working_schedule, punch_debounce_minutes FROM configurations ORDER BY id ASC LIMIT 1');
  const scheduleTimes = parseScheduleTimes(configRow);
  const debounceMinutes = debounceMinutesFrom(configRow);
  const ctx = makeStoreCtx(importSource, deviceId, importId, { broadcast: false, touchDuplicates });
  try {
    for (let i = 0; i < punches.length; i += chunkSize) {
      const chunk = punches.slice(i, i + chunkSize);
      transaction(() => storePunchChunk(ctx, chunk))();
      onProgress({ phase: 'Storing punches', done: Math.min(i + chunkSize, punches.length), total: punches.length });
      await tick();
    }
    const days = [...ctx.touched.values()];
    ctx.touched.clear();
    for (let i = 0; i < days.length; i += dayChunkSize) {
      const part = days.slice(i, i + dayChunkSize);
      transaction(() => recomputeTouched(ctx, scheduleTimes, debounceMinutes, part))();
      onProgress({ phase: 'Recomputing attendance', done: Math.min(i + dayChunkSize, days.length), total: days.length });
      await tick();
    }
    completeImport(ctx);
  } catch (err) {
    try { run(`UPDATE import_history SET status = 'Failed' WHERE id = ?`, [importId]); } catch { /* ignore */ }
    throw err;
  }
  broadcastAttendanceUpdated({ importId, matchedCount: ctx.counts.stored + ctx.counts.duplicates, duplicatesCount: ctx.counts.duplicates, bulk: true });
  return finishResult(ctx, punches.length);
}

function resolveUnmatchedRow(row, cache) {
  const code = mapHardwareUserIdToEmployeeCode(row.pin) || row.mapped_code;
  if (!code) return null;
  // Returns the employee's actual stored code (it may be spelled differently from the PIN-derived one)
  return cache.resolver.resolve(code)?.code ?? null;
}

/**
 * Re-run unresolved unmatched punches: rows whose (re-derived) employee code now matches an employee are stored as
 * normal punches and marked resolved; the rest stay pending. Chunked (~1000 rows per short transaction, event-loop
 * yield between chunks); each chunk stores, recomputes its affected days and marks rows resolved atomically, so a
 * crash at any point leaves a consistent state and a re-run simply continues. Safe to run repeatedly.
 * opts: { chunkSize, onProgress({phase, done, total}) }
 */
export async function reprocessUnmatchedPunchesAsync(opts = {}) {
  const { chunkSize = 1000, onProgress = () => {} } = opts;
  const total = get(`SELECT COUNT(*) AS c FROM unmatched_punches WHERE resolved_at IS NULL`)?.c || 0;
  const configRow = get('SELECT working_schedule, punch_debounce_minutes FROM configurations ORDER BY id ASC LIMIT 1');
  const scheduleTimes = parseScheduleTimes(configRow);
  const debounceMinutes = debounceMinutesFrom(configRow);
  const cache = { resolver: makeEmployeeResolver(), dev: new Map() };
  const groups = new Map(); // `${deviceId}|${source}` -> ctx (one import_history row per group)
  const selectChunk = db.prepare(`SELECT * FROM unmatched_punches WHERE resolved_at IS NULL AND id > ? ORDER BY id ASC LIMIT ?`);
  const markResolved = db.prepare(`UPDATE unmatched_punches SET mapped_code = ?, resolved_at = datetime('now') WHERE id = ?`);
  let lastId = 0;
  let examined = 0;
  let resolved = 0;
  let remaining = 0;
  onProgress({ phase: 'Linking punches', done: 0, total });
  for (;;) {
    const rows = selectChunk.all(lastId, chunkSize);
    if (!rows.length) break;
    lastId = rows[rows.length - 1].id;
    transaction(() => {
      const byGroup = new Map();
      for (const row of rows) {
        const code = resolveUnmatchedRow(row, cache);
        if (!code) { remaining++; continue; }
        let deviceId = null;
        if (row.device_id) {
          if (!cache.dev.has(row.device_id)) cache.dev.set(row.device_id, !!get(`SELECT id FROM attendance_devices WHERE id = ?`, [row.device_id]));
          deviceId = cache.dev.get(row.device_id) ? row.device_id : null;
        }
        const source = row.source || 'ADMS Reprocess';
        const key = `${deviceId}|${source}`;
        let ctx = groups.get(key);
        if (!ctx) {
          const importId = createImport(source, 'Unmatched punch reprocess', deviceId, 0);
          ctx = makeStoreCtx(source, deviceId, importId);
          groups.set(key, ctx);
        }
        if (!byGroup.has(key)) byGroup.set(key, { ctx, punches: [], ids: [] });
        const g = byGroup.get(key);
        g.punches.push({
          employeeCode: code, hardwareUserId: row.pin, timestamp: row.timestamp,
          direction: row.status === 'OUT' ? 'OUT' : 'IN', rawData: row.raw_line, deviceSn: row.device_sn
        });
        g.ids.push({ id: row.id, code });
      }
      for (const g of byGroup.values()) {
        storePunchChunk(g.ctx, g.punches);
        recomputeTouched(g.ctx, scheduleTimes, debounceMinutes);
        g.ctx.touched.clear();
        for (const r of g.ids) markResolved.run(r.code, r.id);
        resolved += g.ids.length;
        // moved out of the "unmatched" pile: the received total only keeps the ones that were newly stored above
        if (g.ctx.isAdms) bumpPunchSummary(-g.ids.length);
      }
    })();
    examined += rows.length;
    onProgress({ phase: 'Linking punches', done: examined, total });
    await tick();
  }
  for (const ctx of groups.values()) {
    run(
      `UPDATE import_history SET total_records = ?, matched_count = ?, unmatched_count = 0, duplicates_count = ?, status = 'Completed' WHERE id = ?`,
      [ctx.counts.stored + ctx.counts.duplicates, ctx.counts.stored + ctx.counts.duplicates, ctx.counts.duplicates, ctx.importId]
    );
  }
  if (resolved > 0) broadcastAttendanceUpdated({ reprocessed: resolved, bulk: true });
  return { success: true, examined, resolved, remaining };
}

/** Synchronous variant kept for callers that need an immediate result (runs the same logic in one go). */
export function reprocessUnmatchedPunches() {
  const rows = all(`SELECT * FROM unmatched_punches WHERE resolved_at IS NULL ORDER BY timestamp ASC, id ASC`);
  const groups = new Map();
  const cache = { resolver: makeEmployeeResolver() };
  let remaining = 0;
  for (const row of rows) {
    const code = resolveUnmatchedRow(row, cache);
    if (!code) { remaining++; continue; }
    const device = row.device_id ? get(`SELECT id FROM attendance_devices WHERE id = ?`, [row.device_id]) : null;
    const deviceId = device ? device.id : null;
    const source = row.source || 'ADMS Reprocess';
    const key = `${deviceId}|${source}`;
    if (!groups.has(key)) groups.set(key, { deviceId, source, punches: [], rowIds: [] });
    const g = groups.get(key);
    g.punches.push({
      employeeCode: code, hardwareUserId: row.pin, timestamp: row.timestamp,
      direction: row.status === 'OUT' ? 'OUT' : 'IN', rawData: row.raw_line, deviceSn: row.device_sn
    });
    g.rowIds.push({ id: row.id, code });
  }
  let resolved = 0;
  for (const g of groups.values()) {
    processRawPunches(g.punches, g.source, g.deviceId, 'Unmatched punch reprocess');
    for (const r of g.rowIds) {
      run(`UPDATE unmatched_punches SET mapped_code = ?, resolved_at = datetime('now') WHERE id = ?`, [r.code, r.id]);
      resolved++;
    }
    if (isAdmsSource(g.source)) bumpPunchSummary(-g.rowIds.length);
  }
  return { success: true, examined: rows.length, resolved, remaining };
}