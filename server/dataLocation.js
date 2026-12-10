import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import Database from 'better-sqlite3';

/**
 * Visible data folder resolution (packaged).
 *
 *   1. NEXSTAFF_DB_PATH (db.js)
 *   2. pointer in %PROGRAMDATA%\NexStaff\data-location.json (only when changed via Settings)
 *   3. default <parent of install dir>\Data (e.g. D:\NexStaff\App -> D:\NexStaff\Data), else the previous
 *      default "D:\NexStaff Data" / "C:\NexStaff Data". Old locations are migrated on first start.
 *
 * The DB is <dataDir>\nexstaff.sqlite and backups are <dataDir>\backups\.
 * Test overrides: NEXSTAFF_PROGRAMDATA (root of the pointer / legacy folders) and
 * NEXSTAFF_EXEC_PATH (fake packaged exe path), NEXSTAFF_DRIVES (comma separated candidate roots, tried in order; the last is the fallback).
 */
export const DB_FILE = 'nexstaff.sqlite';
export const POINTER_FILE = 'data-location.json';

const noop = () => {};

let migrationInProgress = false;

/**
 * Deletes stale <db>.migrating / .migrating-wal / .migrating-shm files left by completed migrations.
 * Only when the real database exists and no migration is running in this process; recent files are kept.
 */
export function cleanStaleMigrationFiles(dataDir, { log = noop, minAgeMs = 60000, now = Date.now() } = {}) {
  if (migrationInProgress) return [];
  const removed = [];
  try {
    if (!fs.existsSync(path.join(dataDir, DB_FILE))) return removed;
    for (const f of fs.readdirSync(dataDir)) {
      if (!/\.migrating(-[a-z0-9]+)?$/i.test(f)) continue;
      const p = path.join(dataDir, f);
      try {
        if (now - fs.statSync(p).mtimeMs < minAgeMs) continue;
        fs.rmSync(p, { force: true });
        removed.push(f);
      } catch { /* in use: leave it */ }
    }
    if (removed.length) log(`removed stale migration file(s): ${removed.join(', ')}`);
  } catch { /* ignore */ }
  return removed;
}

export function programDataRoot(env = process.env) {
  return env.NEXSTAFF_PROGRAMDATA || env.PROGRAMDATA || env.APPDATA || process.cwd();
}

export function pointerPath(env = process.env) {
  return path.join(programDataRoot(env), 'NexStaff', POINTER_FILE);
}

export function readPointer(env = process.env) {
  try {
    const dir = JSON.parse(fs.readFileSync(pointerPath(env), 'utf8'))?.dataDir;
    return typeof dir === 'string' && dir.trim() ? dir : null;
  } catch {
    return null;
  }
}

export function writePointer(dataDir, env = process.env) {
  const p = pointerPath(env);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ dataDir }, null, 2));
}

function isWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'x');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/** Drive roots that are fixed disks (best effort; null when it cannot be determined). */
function fixedDriveRoots() {
  if (process.platform !== 'win32') return null;
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' } | ForEach-Object { $_.Name }"],
    { encoding: 'utf8', timeout: 8000, windowsHide: true });
    if (r.status !== 0) return null;
    const roots = r.stdout.split(/\r?\n/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    return roots.length ? roots : null;
  } catch {
    return null;
  }
}

function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

/** Folder holding the packaged program (e.g. D:\NexStaff\App), or null when not running packaged. */
export function installDir(env = process.env) {
  if (env.NEXSTAFF_EXEC_PATH) return path.dirname(env.NEXSTAFF_EXEC_PATH);
  if (/^(node|electron)(\.exe)?$/i.test(path.basename(process.execPath))) return null;
  return path.dirname(process.execPath);
}

function driveCandidates(env) {
  const override = env.NEXSTAFF_DRIVES;
  return override ? override.split(',').map((s) => s.trim()).filter(Boolean) : ['D:\\', 'C:\\'];
}

/** The previous default: "D:\NexStaff Data" (fixed, writable D:) else "C:\NexStaff Data". */
export function previousDefaultDataDir(env = process.env) {
  const candidates = driveCandidates(env);
  const fallback = candidates[candidates.length - 1];
  const fixed = env.NEXSTAFF_DRIVES ? null : fixedDriveRoots();
  for (const root of candidates.slice(0, -1)) {
    if (!fs.existsSync(root)) continue;
    if (fixed && !fixed.includes(root.toUpperCase())) continue;
    const dir = path.join(root, 'NexStaff Data');
    if (isWritable(dir)) return dir;
  }
  return path.join(fallback, 'NexStaff Data');
}

/** New default: <parent of the install dir>\Data; falls back to the previous default when not writable. */
export function defaultDataDir(env = process.env) {
  const inst = installDir(env);
  if (inst) {
    const dir = path.join(path.dirname(inst), 'Data');
    if (isWritable(dir)) return dir;
  }
  return previousDefaultDataDir(env);
}

/** Old data locations, in migration order. */
function legacySources(env) {
  const list = [];
  const ptr = readPointer(env);
  if (ptr) list.push({ label: 'pointer target', dir: ptr });
  for (const root of driveCandidates(env)) list.push({ label: 'old default', dir: path.join(root, 'NexStaff Data') });
  list.push({ label: 'ProgramData database', dir: path.join(programDataRoot(env), 'NexStaff', 'database') });
  return list;
}

function integrityOk(file) {
  const d = new Database(file, { readonly: true });
  try {
    return d.pragma('integrity_check', { simple: true }) === 'ok';
  } finally {
    d.close();
  }
}

function copyMissingFiles(srcDir, destDir, log) {
  if (!fs.existsSync(srcDir)) return 0;
  fs.mkdirSync(destDir, { recursive: true });
  let n = 0;
  for (const f of fs.readdirSync(srcDir)) {
    const from = path.join(srcDir, f);
    const to = path.join(destDir, f);
    if (!fs.statSync(from).isFile() || fs.existsSync(to)) continue;
    fs.copyFileSync(from, to);
    n++;
  }
  log(`copied ${n} backup file(s) to ${destDir}`);
  return n;
}

/**
 * Migrates a database folder (srcDir) into destDir: SQLite backup API, integrity check, backups copied,
 * old folder renamed *_migrated_<ts>. Never overwrites an existing destination DB.
 */
export async function migrateFrom(srcDir, destDir, opts = {}) {
  migrationInProgress = true;
  try { return await migrateFromInner(srcDir, destDir, opts); } finally { migrationInProgress = false; }
}

async function migrateFromInner(srcDir, destDir, { log = noop } = {}) {
  const srcDb = path.join(srcDir, DB_FILE);
  const destDb = path.join(destDir, DB_FILE);
  log(`migration source: ${srcDir}`);
  log(`migrating ${srcDb} -> ${destDb}`);
  fs.mkdirSync(destDir, { recursive: true });
  const tmpDest = `${destDb}.migrating`;
  fs.rmSync(tmpDest, { force: true });
  const src = new Database(srcDb);
  try {
    await src.backup(tmpDest);
    log('database copied with the SQLite backup API (WAL included)');
  } finally {
    src.close();
  }
  try { // fold any WAL into the main file so the sidecar files are empty and safe to remove
    const t = new Database(tmpDest);
    try { t.pragma('wal_checkpoint(TRUNCATE)'); } finally { t.close(); }
  } catch { /* integrity check below reports a bad copy */ }
  if (!integrityOk(tmpDest)) {
    fs.rmSync(tmpDest, { force: true });
    throw new Error('integrity_check failed on the migrated copy');
  }
  log('integrity_check ok');
  if (fs.existsSync(destDb)) {
    fs.rmSync(tmpDest, { force: true });
    throw new Error('destination database appeared during migration; not overwritten');
  }
  fs.renameSync(tmpDest, destDb);
  for (const s of ['-wal', '-shm']) fs.rmSync(`${tmpDest}${s}`, { force: true });
  copyMissingFiles(path.join(srcDir, 'backups'), path.join(destDir, 'backups'), log);
  const renamed = `${srcDir}_migrated_${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.renameSync(srcDir, renamed);
    log(`old folder renamed to ${renamed}`);
  } catch (e) {
    log(`WARNING: could not rename the old folder (${e.message}); it was left in place`);
  }
  return { migrated: true, reason: 'ok', from: srcDir };
}

/**
 * Resolves (and on first run prepares) the data directory. Order:
 *   1. NEXSTAFF_DB_PATH (handled in db.js)
 *   2. pointer file (only written by Settings > change data folder; a pointer that merely holds an
 *      old default location is treated as a migration source instead)
 *   3. default <install parent>\Data, falling back to the previous default
 * Returns { dataDir, source: 'pointer'|'default'|'legacy', migration }.
 */
export async function resolveDataDir({ env = process.env, log = (m) => console.log(`[Data] ${m}`) } = {}) {
  const dataDir = defaultDataDir(env);
  const saved = readPointer(env);
  const oldDefaults = driveCandidates(env).map((r) => path.join(r, 'NexStaff Data'));
  const pointerIsOld = saved && oldDefaults.some((d) => samePath(d, saved)) && !samePath(saved, dataDir);
  if (saved && !pointerIsOld) {
    fs.mkdirSync(saved, { recursive: true });
    log(`data folder (pointer override): ${saved}`);
    cleanStaleMigrationFiles(saved, { log });
    return { dataDir: saved, source: 'pointer', migration: null };
  }
  fs.mkdirSync(dataDir, { recursive: true });
  log(`default data folder: ${dataDir}`);
  const destDb = path.join(dataDir, DB_FILE);
  const sources = legacySources(env).filter((s, i, a) => !samePath(s.dir, dataDir)
    && a.findIndex((x) => samePath(x.dir, s.dir)) === i && fs.existsSync(path.join(s.dir, DB_FILE)));
  let migration = { migrated: false, reason: 'no-legacy' };
  if (sources.length && fs.existsSync(destDb)) {
    log(`WARNING: old database found at ${sources[0].dir} but ${destDb} already exists; keeping the destination, not migrating`);
    migration = { migrated: false, reason: 'destination-exists' };
  } else if (sources.length) {
    log(`found ${sources.length} old location(s); using ${sources[0].label} ${sources[0].dir}`);
    try {
      migration = await migrateFrom(sources[0].dir, dataDir, { log });
    } catch (e) {
      // Never lose access to the data: keep using the old location and try again next start
      log(`ERROR: migration failed (${e.message}); continuing with the old location`);
      return { dataDir: sources[0].dir, source: 'legacy', migration: { migrated: false, reason: 'failed' } };
    }
    if (pointerIsOld) {
      try {
        fs.renameSync(pointerPath(env), `${pointerPath(env)}.migrated`);
        log('old pointer file retired');
      } catch (e) {
        log(`WARNING: could not retire the pointer file (${e.message})`);
      }
    }
  } else {
    log('no old data found; starting fresh');
  }
  log(`data folder: ${dataDir}`);
  if (migration.reason !== 'failed') cleanStaleMigrationFiles(dataDir, { log });
  return { dataDir, source: 'default', migration };
}

/**
 * Copies the live database to newDir and saves the pointer. The original is left untouched.
 * The caller relaunches the app afterwards.
 */
export async function changeDataLocation(liveDb, currentDir, newDir, { env = process.env, log = noop } = {}) {
  if (typeof newDir !== 'string' || !path.isAbsolute(newDir)) throw new Error('Choose an absolute folder path.');
  const target = path.resolve(newDir);
  if (path.resolve(currentDir).toLowerCase() === target.toLowerCase()) throw new Error('That is already the current data folder.');
  const destDb = path.join(target, DB_FILE);
  if (fs.existsSync(destDb)) throw new Error('That folder already contains a NexStaff database; it was not overwritten. Choose an empty folder.');
  fs.mkdirSync(target, { recursive: true });
  if (!isWritable(target)) throw new Error('That folder is not writable.');
  const tmp = `${destDb}.copying`;
  fs.rmSync(tmp, { force: true });
  await liveDb.backup(tmp);
  if (!integrityOk(tmp)) {
    fs.rmSync(tmp, { force: true });
    throw new Error('integrity_check failed on the copy; location not changed.');
  }
  fs.renameSync(tmp, destDb);
  copyMissingFiles(path.join(currentDir, 'backups'), path.join(target, 'backups'), log);
  writePointer(target, env);
  log(`data location changed to ${target}; old copy kept at ${currentDir}`);
  return { dataDir: target, previousDir: currentDir };
}
