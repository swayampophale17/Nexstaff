// Keeps the database small. Every function takes the connection, is idempotent and safe to repeat.
export const RESOLVED_UNMATCHED_KEEP_DAYS = 30;
const hasTable = (database, name) => Boolean(database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
const hasColumn = (database, table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);

/**
 * attendance_punches.raw_data used to hold a full JSON copy of the parsed punch (employee code, pin, timestamp, direction,
 * the device line, serial), all of which is already in columns. It is cleared; only a PDF line (the one thing not stored
 * elsewhere) is kept as plain text. Rows without a verify_method are left alone (migration 12 derives it from raw_data).
 */
export function slimPunchRawData(database, chunk = 5000) {
  if (!hasTable(database, 'attendance_punches') || !hasColumn(database, 'attendance_punches', 'raw_data')) return 0;
  const hasVerify = hasColumn(database, 'attendance_punches', 'verify_method');
  const where = `raw_data IS NOT NULL AND substr(raw_data, 1, 1) = '{'${hasVerify ? ' AND verify_method IS NOT NULL' : ''}`;
  const stmt = database.prepare(
    `UPDATE attendance_punches
        SET raw_data = CASE WHEN json_valid(raw_data) THEN json_extract(raw_data, '$.rawLine') ELSE raw_data END
      WHERE id IN (SELECT id FROM attendance_punches WHERE ${where} LIMIT ?)`
  );
  let total = 0;
  for (;;) {
    const n = stmt.run(chunk).changes;
    total += n;
    if (n < chunk) break;
  }
  return total;
}

/** Resolved unmatched punches already live in attendance_punches: drop the ones older than `days` days. */
export function purgeResolvedUnmatched(database, days = RESOLVED_UNMATCHED_KEEP_DAYS) {
  if (!hasTable(database, 'unmatched_punches') || !hasColumn(database, 'unmatched_punches', 'resolved_at')) return 0;
  return database.prepare(
    `DELETE FROM unmatched_punches WHERE resolved_at IS NOT NULL AND resolved_at < datetime('now', ?)`
  ).run(`-${Math.max(0, Math.floor(days))} days`).changes;
}

/** Indexes that duplicate another one: idx_unmatched_pin_ts(pin, timestamp) is a prefix of UNIQUE(pin, timestamp, device_sn). */
const REDUNDANT_INDEXES = ['idx_unmatched_pin_ts'];
export function dropRedundantIndexes(database) {
  let n = 0;
  for (const name of REDUNDANT_INDEXES) {
    if (database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name)) {
      database.exec(`DROP INDEX ${name}`);
      n++;
    }
  }
  return n;
}

/** Everything except VACUUM (that one runs in a background job at a quiet time). */
export function slimDatabase(database) {
  const run = database.transaction(() => ({
    rawDataCleared: slimPunchRawData(database),
    unmatchedPurged: purgeResolvedUnmatched(database),
    indexesDropped: dropRedundantIndexes(database)
  }));
  return run();
}

const KEY_DONE = 'vacuum_slim_done_at';
const KEY_MONTH = 'vacuum_last_month';
const monthOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/** First VACUUM after the slimming, then once a month on the 1st. `state` = { doneAt, lastMonth }. */
export function needsVacuum(state, now = new Date()) {
  if (!state || !state.doneAt) return true;
  return now.getDate() === 1 && state.lastMonth !== monthOf(now);
}

export function readVacuumState(database) {
  const get = (k) => database.prepare(`SELECT value FROM app_state WHERE key = ?`).get(k)?.value || null;
  return { doneAt: get(KEY_DONE), lastMonth: get(KEY_MONTH) };
}

/** Slim, VACUUM and checkpoint when due (call from a quiet moment: it holds the connection for a few seconds). */
export function vacuumIfDue(database, now = new Date()) {
  const slim = slimDatabase(database);
  if (!needsVacuum(readVacuumState(database), now)) return { vacuumed: false, slim };
  const before = Number(database.pragma('page_count', { simple: true })) * Number(database.pragma('page_size', { simple: true }));
  database.exec('VACUUM');
  try { database.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* not in WAL mode */ }
  const after = Number(database.pragma('page_count', { simple: true })) * Number(database.pragma('page_size', { simple: true }));
  const put = database.prepare(`INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  put.run(KEY_DONE, now.toISOString());
  put.run(KEY_MONTH, monthOf(now));
  return { vacuumed: true, slim, bytesBefore: before, bytesAfter: after };
}
