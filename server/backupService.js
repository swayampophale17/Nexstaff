import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { pipeline } from 'stream/promises';
import Database from 'better-sqlite3';
import { db, dbPath } from './db.js';
import { vacuumIfDue } from './dbSlim.js';
import { encryptFile, decryptFile } from './backupCrypto.js';
import { getBackupKey } from './backupSecurity.js';
import { startJob } from './jobs.js';
import { writeAudit } from './audit.js';
import { needsPreupgradeBackup } from './versionLogic.js';
import {
  dailyFileName, preupgradeFileName, monthlyFileName, isDailyFile, isMonthlyFile, isPreupgradeFile, isWeeklyFile, weeklyFileName, legacyPreupgradeName, gzName, isGzipped, isEncrypted,
  msUntilNextRun, needsCatchUp, selectOldestToPrune, selectMonthlyToPrune, backupHealth,
  KEEP_DAILY, KEEP_PREUPGRADE, KEEP_WEEKLY
} from './backupLogic.js';

const root = () => path.join(path.dirname(dbPath), 'backups');
const sub = (n) => { const d = path.join(root(), n); fs.mkdirSync(d, { recursive: true }); return d; };
const statePath = () => path.join(root(), 'backup-status.json');

export function readState() {
  try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch { return {}; }
}
function writeState(patch) {
  try {
    fs.mkdirSync(root(), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }));
  } catch (e) { console.error('[Backup] could not save status:', e.message); }
}

export function getBackupStatus(now = Date.now()) {
  const s = readState();
  return {
    lastOkAt: s.lastOkAt || null, lastFile: s.lastFile || null,
    lastError: s.lastError || null, lastErrorAt: s.lastErrorAt || null, ...backupHealth(s, now),
    restoreTest: s.restoreTest || null
  };
}

/** Checks the file and switches it to rollback-journal mode so no -wal / -shm sidecar files are left behind. */
function quickCheck(file) {
  const d = new Database(file);
  try {
    d.pragma('journal_mode = DELETE');
    return d.pragma('quick_check', { simple: true }) === 'ok';
  } finally { d.close(); }
}

const rmTmp = (tmp) => { for (const s of ['', '-wal', '-shm', '-journal']) { try { fs.rmSync(tmp + s, { force: true }); } catch { /* ignore */ } } };

/** Removes orphaned *.tmp / *.tmp-wal / *.tmp-shm snapshot leftovers (startup only, before any backup runs). */
export function cleanBackupTempFiles() {
  let n = 0;
  try {
    const r = root();
    if (!fs.existsSync(r)) return 0;
    for (const dir of [r, ...fs.readdirSync(r, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(r, e.name))]) {
      for (const f of fs.readdirSync(dir)) {
        if (/\.tmp(-wal|-shm|-journal)?$/.test(f)) { try { fs.rmSync(path.join(dir, f), { force: true }); n++; } catch { /* in use */ } }
      }
    }
  } catch (e) { console.error('[Backup] temp cleanup:', e.message); }
  return n;
}

/** Streams src -> dest as gzip level 9 (zlib runs on the thread pool, the event loop is never blocked). */
export async function gzipFile(src, dest) {
  await pipeline(fs.createReadStream(src), zlib.createGzip({ level: 9 }), fs.createWriteStream(dest));
}

/** Streams a .gz file out to `dest` (used to restore from a compressed backup). */
export async function gunzipFile(src, dest) {
  await pipeline(fs.createReadStream(src), zlib.createGunzip(), fs.createWriteStream(dest));
}

/** Reads a whole .gz stream and returns the number of bytes it expands to (throws when it is corrupt). */
async function gunzippedSize(file) {
  let n = 0;
  await pipeline(fs.createReadStream(file), zlib.createGunzip(), async function (source) { for await (const c of source) n += c.length; });
  return n;
}

/**
 * Snapshot -> integrity check -> gzip (level 9) -> remove the uncompressed copy. `name` is the plain *.sqlite name;
 * the file written is <name>.gz. Returns its path.
 */
export async function createCompressedBackup(dir, name) {
  const key = await getBackupKey(); // null = encryption off; throws when it is on but the key is not available
  const dest = path.join(dir, gzName(name) + (key ? '.enc' : ''));
  const tmp = `${path.join(dir, name.replace(/\.gz$/, ''))}.tmp`;
  const tmpGz = `${path.join(dir, gzName(name))}.tmp`;
  rmTmp(tmp);
  try { fs.rmSync(tmpGz, { force: true }); } catch { /* ignore */ }
  try {
    await db.backup(tmp);
    if (!quickCheck(tmp)) throw new Error('Integrity check failed on the new backup');
    for (const s of ['-wal', '-shm', '-journal']) { try { fs.rmSync(tmp + s, { force: true }); } catch { /* ignore */ } }
    await gzipFile(tmp, tmpGz);
    if (key) {
      const tmpEnc = `${dest}.tmp`;
      await encryptFile(tmpGz, tmpEnc, key);
      fs.rmSync(tmpGz, { force: true });
      fs.renameSync(tmpEnc, dest);
    } else {
      fs.renameSync(tmpGz, dest);
    }
    fs.rmSync(tmp, { force: true });
  } catch (e) {
    rmTmp(tmp);
    try { fs.rmSync(tmpGz, { force: true }); } catch { /* ignore */ }
    throw e;
  }
  return dest;
}
const snapshot = createCompressedBackup;

/**
 * Turns an existing plain database file into a backup: integrity check, gzip (level 9, verified), encrypt when enabled,
 * then writes <destDir>/<baseName>.gz[.enc]. The source is not removed here. Returns { dest, savedBytes }.
 */
export async function compressFileToBackup(src, destDir, baseName) {
  const key = await getBackupKey();
  const size = fs.statSync(src).size;
  const dest = path.join(destDir, gzName(baseName) + (key ? '.enc' : ''));
  const tmpGz = path.join(destDir, gzName(baseName)) + '.tmp';
  const tmpEnc = `${dest}.tmp`;
  try {
    await gzipFile(src, tmpGz);
    if ((await gunzippedSize(tmpGz)) !== size) throw new Error('verification failed');
    if (key) {
      await encryptFile(tmpGz, tmpEnc, key);
      fs.rmSync(tmpGz, { force: true });
      fs.renameSync(tmpEnc, dest);
    } else {
      fs.renameSync(tmpGz, dest);
    }
  } catch (e) {
    for (const t of [tmpGz, tmpEnc]) { try { fs.rmSync(t, { force: true }); } catch { /* ignore */ } }
    throw e;
  }
  return { dest, savedBytes: size - fs.statSync(dest).size };
}

const rmTree = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };

/**
 * Old-format pre-update backups are FOLDERS (backups\preupgrade_<ts>\nexstaff.sqlite, also inside backups\preupgrade\).
 * Move them into backups\preupgrade\ as one compressed (and, when enabled, encrypted) file each, then keep the newest 3.
 * Idempotent: a folder is removed only after its file was written and verified.
 */
export async function migrateLegacyPreupgrade() {
  const r = root();
  if (!fs.existsSync(r)) return { converted: 0, pruned: 0 };
  const destDir = sub('preupgrade');
  const folders = [];
  for (const e of fs.readdirSync(r, { withFileTypes: true })) if (e.isDirectory() && legacyPreupgradeName(e.name)) folders.push(path.join(r, e.name));
  for (const e of fs.readdirSync(destDir, { withFileTypes: true })) if (e.isDirectory() && legacyPreupgradeName(e.name)) folders.push(path.join(destDir, e.name));
  let converted = 0;
  for (const folder of folders) {
    const base = legacyPreupgradeName(path.basename(folder));
    const src = path.join(folder, 'nexstaff.sqlite');
    try {
      const exists = fs.readdirSync(destDir).some((f) => f.startsWith(base));
      if (!exists && fs.existsSync(src)) {
        if (!quickCheck(src)) throw new Error('integrity check failed');
        await compressFileToBackup(src, destDir, base);
        converted++;
      }
      rmTree(folder);
    } catch (e) {
      console.error(`[Backup] could not convert ${path.basename(folder)}:`, e.message);
    }
  }
  const pruned = prune(destDir, isPreupgradeFile, KEEP_PREUPGRADE);
  return { converted, pruned: pruned.length };
}

/** Startup tidy-up (idempotent): legacy pre-update folders, then every plain daily / weekly / monthly / pre-update / manual .sqlite -> .gz. */
export async function compressLegacyBackups() {
  const pre = await migrateLegacyPreupgrade();
  let files = pre.converted;
  let savedBytes = 0;
  const r = root();
  if (!fs.existsSync(r)) return { files, savedBytes };
  const dirs = [r, ...fs.readdirSync(r, { withFileTypes: true }).filter((e) => e.isDirectory() && ['daily', 'weekly', 'monthly', 'preupgrade'].includes(e.name)).map((e) => path.join(r, e.name))];
  for (const dir of dirs) {
    for (const f of fs.readdirSync(dir)) {
      if (!/\.sqlite$/.test(f) || !(isDailyFile(f) || isWeeklyFile(f) || isMonthlyFile(f) || isPreupgradeFile(f) || /^nexstaff_backup_/.test(f))) continue;
      const src = path.join(dir, f);
      try {
        if (isPreupgradeFile(f) && !quickCheck(src)) throw new Error('integrity check failed');
        const out = await compressFileToBackup(src, dir, f);
        fs.rmSync(src, { force: true });
        files++;
        savedBytes += out.savedBytes;
      } catch (e) {
        console.error(`[Backup] could not compress ${f}:`, e.message);
      }
    }
  }
  const sd = path.join(r, 'preupgrade');
  if (fs.existsSync(sd)) prune(sd, isPreupgradeFile, KEEP_PREUPGRADE);
  return { files, savedBytes };
}

/** Creates a compressed manual backup (Settings "Back up now" / API). */
export function createManualBackup(now = new Date()) {
  const dir = sub('');
  return createCompressedBackup(dir, `nexstaff_backup_${now.toISOString().replace(/[:.]/g, '-')}.sqlite`);
}

function removeFiles(dir, names) {
  const removed = [];
  for (const f of names) {
    try { fs.unlinkSync(path.join(dir, f)); removed.push(f); } catch { /* in use */ }
  }
  return removed;
}
const prune = (dir, match, keep) => removeFiles(dir, selectOldestToPrune(fs.readdirSync(dir), match, keep));

/** Moves legacy monthly_backup_*.sqlite from backups\ into backups\monthly\ (never overwrites). */
export function migrateMonthlyFiles() {
  const r = root();
  if (!fs.existsSync(r)) return 0;
  const dest = sub('monthly');
  let n = 0;
  for (const f of fs.readdirSync(r).filter(isMonthlyFile)) {
    const to = path.join(dest, f);
    if (fs.existsSync(to)) continue;
    try { fs.renameSync(path.join(r, f), to); n++; } catch { /* ignore */ }
  }
  return n;
}

/** Creates this month's backup in backups\monthly\ if missing; keeps the newest backup_monthly_years x 12 (default 4 years). */
export async function monthlyBackup(now = new Date()) {
  migrateMonthlyFiles();
  const dir = sub('monthly');
  const name = monthlyFileName(now);
  if (!fs.existsSync(path.join(dir, name)) && !fs.existsSync(path.join(dir, gzName(name)))) await snapshot(dir, name);
  let years = 4;
  try { years = db.prepare('SELECT backup_monthly_years AS y FROM configurations ORDER BY id ASC LIMIT 1').get()?.y ?? 4; } catch { /* column missing: default */ }
  return removeFiles(dir, selectMonthlyToPrune(fs.readdirSync(dir), years));
}

/** Every Sunday the daily backup just made is also kept (as-is: already compressed / encrypted) in backups\weekly, newest 12. */
export function weeklyCopy(dailyFile, now = new Date()) {
  if (now.getDay() !== 0) return null;
  const dir = sub('weekly');
  const dest = path.join(dir, gzName(weeklyFileName(now)) + (isEncrypted(dailyFile) ? '.enc' : ''));
  fs.copyFileSync(dailyFile, dest);
  prune(dir, isWeeklyFile, KEEP_WEEKLY);
  return dest;
}

const tableCount = (d, t) => { try { return d.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c; } catch { return null; } };
const within = (backup, live) => live === null || backup === null || (live === 0 ? true : (backup > 0 && backup >= live * 0.9 && backup <= live * 1.1 + 10));

/**
 * Restore test: expands `file` (decrypting it with the stored key) to a temp file, opens it read-only, runs
 * integrity_check and compares row counts with the live database, then deletes the temp file. Records the outcome.
 */
export async function runRestoreTest(file, { now = new Date() } = {}) {
  const rec = { at: now.toISOString(), file: path.basename(file), ok: false, message: '' };
  const tmps = [];
  try {
    const t0 = path.join(path.dirname(file), `restoretest_${Date.now()}`);
    let current = file;
    if (isEncrypted(file)) {
      const key = await getBackupKey();
      if (!key) throw new Error('The backup is encrypted but encryption is off');
      const out = `${t0}.gz`; tmps.push(out);
      await decryptFile(current, out, { master: key.master });
      current = out;
    }
    if (isGzipped(current) || /\.gz$/.test(current)) {
      const out = `${t0}.sqlite`; tmps.push(out);
      await gunzipFile(current, out);
      current = out;
    }
    const d = new Database(current, { readonly: true });
    try {
      const integrity = d.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') throw new Error(`integrity_check: ${integrity}`);
      const counts = {};
      for (const t of ['employees', 'attendance_punches']) {
        const b = tableCount(d, t); const l = tableCount(db, t);
        counts[t] = { backup: b, live: l };
        if (b === null && l !== null) throw new Error(`table ${t} is missing from the backup`);
        if (!within(b, l)) throw new Error(`${t}: backup has ${b} rows but the live database has ${l}`);
      }
      rec.ok = true;
      rec.message = 'Restore test passed';
      rec.counts = counts;
    } finally { d.close(); }
  } catch (e) {
    rec.ok = false;
    rec.message = e.message;
  } finally {
    for (const t of tmps) { for (const x of ['', '-wal', '-shm', '-journal']) { try { fs.rmSync(t + x, { force: true }); } catch { /* ignore */ } } }
  }
  writeState({ restoreTest: rec });
  writeAudit('system', 'backup.restoretest', 'backup', rec.file, { ok: rec.ok, message: rec.message });
  if (!rec.ok) console.error('[Backup] restore test FAILED:', rec.message);
  return rec;
}

/** Restore test of the newest monthly backup once per month. */
export async function restoreTestIfDue(now = new Date()) {
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const last = readState().restoreTest;
  if (last && String(last.at).slice(0, 7) === month && last.ok) return null;
  const dir = sub('monthly');
  const newest = fs.readdirSync(dir).filter(isMonthlyFile).sort().pop();
  if (!newest) return null;
  return runRestoreTest(path.join(dir, newest), { now });
}

export async function runDailyBackup({ reason = 'scheduled', now = new Date() } = {}) {
  try {
    const dir = sub('daily');
    const file = await snapshot(dir, dailyFileName(now));
    const pruned = prune(dir, isDailyFile, KEEP_DAILY);
    try { weeklyCopy(file, now); } catch (e) { console.error('[Backup] weekly copy failed:', e.message); }
    writeState({ lastOkAt: new Date().toISOString(), lastFile: path.basename(file), lastError: null, lastErrorAt: null });
    writeAudit('system', 'backup.daily', 'backup', path.basename(file), { ok: true, reason, pruned: pruned.length });
    console.log(`[Backup] daily backup ok (${reason}): ${path.basename(file)}, pruned ${pruned.length}`);
    return { ok: true, file: path.basename(file), pruned };
  } catch (err) {
    writeState({ lastError: err.message, lastErrorAt: new Date().toISOString() });
    writeAudit('system', 'backup.daily', 'backup', null, { ok: false, reason, error: err.message });
    console.error('[Backup] daily backup FAILED:', err.message);
    return { ok: false, error: err.message };
  }
}

export async function runPreupgradeBackup(now = new Date()) {
  const dir = sub('preupgrade');
  const file = await snapshot(dir, preupgradeFileName(now));
  const pruned = prune(dir, isPreupgradeFile, KEEP_PREUPGRADE);
  writeAudit('system', 'backup.preupgrade', 'backup', path.basename(file), { ok: true, pruned: pruned.length });
  return { file: path.basename(file), pruned };
}

/** Queue a daily backup as a background job; `done` resolves when it has finished. */
export function startDailyBackupJob(reason) {
  return startJob({ type: 'backup', label: reason === 'manual' ? 'Backing up database' : 'Daily backup', run: () => runDailyBackup({ reason }) });
}

/** After the nightly backup (the quiet time): slim the database and VACUUM when due (first time, then on the 1st of a month). */
export async function runQuietMaintenance(now = new Date()) {
  return startJob({
    type: 'maintenance',
    label: 'Compacting database',
    run: async () => {
      const r = vacuumIfDue(db, now);
      if (r.vacuumed) console.log(`[DB] compacted: ${r.bytesBefore} -> ${r.bytesAfter} bytes`);
      return r;
    }
  }).done;
}

let timer = null;
function arm() {
  timer = setTimeout(async () => {
    try {
      await startDailyBackupJob('scheduled').done;
      await monthlyBackup();
      await restoreTestIfDue();
      await runQuietMaintenance();
    } catch (e) { console.error('[Backup]', e.message); }
    arm();
  }, msUntilNextRun(new Date()));
  timer.unref?.();
}

/** Starts the 23:30 schedule, the startup catch-up, monthly migration and a pre-upgrade snapshot on a version change. */
export function startBackupScheduler({ appVersion = null, catchUpDelayMs = 30000 } = {}) {
  try { cleanBackupTempFiles(); } catch { /* ignore */ }
  try { migrateMonthlyFiles(); } catch (e) { console.error('[Backup] monthly migration:', e.message); }
  arm();
  // The pre-update snapshot is taken synchronously before migrations (plain file); compress/encrypt it right away
  const early = setTimeout(() => { compressLegacyBackups().catch((e) => console.error('[Backup] early compress:', e.message)); }, Math.min(3000, catchUpDelayMs));
  early.unref?.();
  const t = setTimeout(async () => {
    try {
      const st = readState();
      if (needsPreupgradeBackup(st.appVersion || st.lastRunVersion, appVersion, st.preupgradeFor)) {
        await runPreupgradeBackup().catch((e) => console.error('[Backup] pre-upgrade:', e.message));
      }
      if (appVersion) writeState({ appVersion });
      if (needsCatchUp(st.lastOkAt ? Date.parse(st.lastOkAt) : NaN, Date.now())) await startDailyBackupJob('catch-up').done;
      await monthlyBackup();
      await compressLegacyBackups();
      await restoreTestIfDue();
    } catch (e) { console.error('[Backup] startup:', e.message); }
  }, catchUpDelayMs);
  t.unref?.();
}
export function stopBackupScheduler() { if (timer) clearTimeout(timer); timer = null; }
