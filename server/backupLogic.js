// Pure helpers for the scheduled backups (no I/O, unit tested).
export const DAILY_HOUR = 23;
export const DAILY_MINUTE = 30;
export const CATCHUP_AFTER_MS = 24 * 60 * 60 * 1000;
export const WARN_AFTER_MS = 36 * 60 * 60 * 1000;
export const KEEP_DAILY = 30;
export const KEEP_PREUPGRADE = 3;
export const KEEP_WEEKLY = 12;
export const DEFAULT_MONTHLY_YEARS = 4; // configurable 1-10 (backup_monthly_years)

const p2 = (n) => String(n).padStart(2, '0');

/** Local YYYY-MM-DD */
export function localDateStr(d) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

export const dailyFileName = (d) => `nexstaff_daily_${localDateStr(d)}.sqlite`;

export function preupgradeFileName(d) {
  return `nexstaff_preupgrade_${localDateStr(d)}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.sqlite`;
}

export function monthlyFileName(d) {
  return `monthly_backup_${d.getFullYear()}_${p2(d.getMonth() + 1)}.sqlite`;
}

// Backups are gzip-compressed (*.sqlite.gz); legacy uncompressed *.sqlite files are still recognised
export const isDailyFile = (f) => /^nexstaff_daily_\d{4}-\d{2}-\d{2}\.sqlite(\.gz(\.enc)?)?$/.test(f);
export const isMonthlyFile = (f) => /^monthly_backup_\d{4}_\d{2}\.sqlite(\.gz(\.enc)?)?$/.test(f);
export const isPreupgradeFile = (f) => /^nexstaff_preupgrade_\d{4}-\d{2}-\d{2}_\d{6}\.sqlite(\.gz(\.enc)?)?$/.test(f);
export const isWeeklyFile = (f) => /^nexstaff_weekly_\d{4}-\d{2}-\d{2}\.sqlite(\.gz(\.enc)?)?$/.test(f);
export const weeklyFileName = (d) => `nexstaff_weekly_${localDateStr(d)}.sqlite`;

export const isBackupFile = (f) => /\.sqlite(\.gz(\.enc)?)?$/.test(f);
export const isGzipped = (f) => /\.gz(\.enc)?$/.test(f);
export const isEncrypted = (f) => /\.enc$/.test(f);
/** Name of the compressed form of a backup file name (the .enc suffix is added separately when encrypting). */
export const gzName = (f) => (isGzipped(f) ? f : `${f}.gz`);

/** 'preupgrade_20261108_144534' (old folder layout) -> 'nexstaff_preupgrade_2026-11-08_144534.sqlite', else null. */
export function legacyPreupgradeName(dirName) {
  const m = /^preupgrade_(\d{4})(\d{2})(\d{2})_(\d{6})$/.exec(dirName);
  return m ? `nexstaff_preupgrade_${m[1]}-${m[2]}-${m[3]}_${m[4]}.sqlite` : null;
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (y, m, d) => `${Number(d)} ${MON[Number(m) - 1]} ${y}`;

/** Kind and friendly name of a backup from its path inside the backups folder (any separator). */
export function describeBackup(relPath) {
  const f = String(relPath).split(/[\\/]/).pop();
  let m;
  if ((m = /^nexstaff_daily_(\d{4})-(\d{2})-(\d{2})\./.exec(f))) return { type: 'Daily', label: `Daily backup, ${dayLabel(m[1], m[2], m[3])}` };
  if ((m = /^nexstaff_weekly_(\d{4})-(\d{2})-(\d{2})\./.exec(f))) return { type: 'Weekly', label: `Weekly backup, ${dayLabel(m[1], m[2], m[3])}` };
  if ((m = /^monthly_backup_(\d{4})_(\d{2})\./.exec(f))) return { type: 'Monthly', label: `Monthly backup, ${MON[Number(m[2]) - 1]} ${m[1]}` };
  if ((m = /^nexstaff_preupgrade_(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})/.exec(f))) return { type: 'Before update', label: `Before update, ${dayLabel(m[1], m[2], m[3])} ${m[4]}:${m[5]}` };
  if (/^preupgrade_\d{8}_\d{6}$/.test(String(relPath).split(/[\\/]/).slice(-2, -1)[0] || '')) return { type: 'Before update', label: 'Before update (old format)' };
  if (/^safety_pre_restore_/.test(f)) return { type: 'Before restore', label: 'Safety copy before a restore' };
  if ((m = /^nexstaff_backup_(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})/.exec(f))) return { type: 'Manual', label: `Manual backup, ${dayLabel(m[1], m[2], m[3])} ${m[4]}:${m[5]}` };
  return { type: 'Other', label: f };
}

/** Milliseconds until the next HH:MM local time (strictly in the future). */
export function msUntilNextRun(now, hour = DAILY_HOUR, minute = DAILY_MINUTE) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** Catch-up on startup: nothing recorded, or the last successful daily backup is older than 24 h. */
export function needsCatchUp(lastOkMs, nowMs, afterMs = CATCHUP_AFTER_MS) {
  if (!Number.isFinite(lastOkMs)) return true;
  return nowMs - lastOkMs > afterMs;
}

/** Names (matching `match`) to delete so only the newest `keep` remain. Names sort chronologically. */
export function selectOldestToPrune(files, match, keep) {
  const sorted = files.filter(match).sort();
  return sorted.slice(0, Math.max(0, sorted.length - keep));
}

/** Monthly files beyond the newest `years` x 12 (by the month in the file name). */
export function selectMonthlyToPrune(files, years = DEFAULT_MONTHLY_YEARS) {
  const y = Math.min(10, Math.max(1, Math.floor(Number(years)) || DEFAULT_MONTHLY_YEARS));
  const dated = files.map((f) => {
    const m = f.match(/^monthly_backup_(\d{4})_(\d{2})\.sqlite(\.gz(\.enc)?)?$/);
    return m ? { f, k: Number(m[1]) * 12 + Number(m[2]) } : null;
  }).filter(Boolean).sort((p, q) => q.k - p.k);
  return dated.slice(y * 12).map((d) => d.f);
}

/**
 * Health of the daily backups from the persisted state { lastOkAt, lastError, lastErrorAt }.
 * state: 'ok' | 'warning' (older than 36 h, or never) | 'failed' (last attempt failed and no newer success)
 */
export function backupHealth(s, nowMs) {
  const ok = s?.lastOkAt ? Date.parse(s.lastOkAt) : NaN;
  const err = s?.lastErrorAt ? Date.parse(s.lastErrorAt) : NaN;
  if (Number.isFinite(err) && (!Number.isFinite(ok) || err > ok)) return { state: 'failed', message: s.lastError || 'Backup failed' };
  if (!Number.isFinite(ok)) return { state: 'warning', message: 'No daily backup has run yet' };
  if (nowMs - ok > WARN_AFTER_MS) return { state: 'warning', message: 'Last daily backup is more than 36 hours old' };
  return { state: 'ok', message: '' };
}
