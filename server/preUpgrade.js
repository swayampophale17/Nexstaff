// The app takes its own pre-update backup: on the first start after a version change, BEFORE the new version's
// migrations touch the database, the live database is copied (VACUUM INTO: consistent, synchronous, WAL-safe).
// The file is compacted/compressed (and encrypted if enabled) by the normal backup tidy-up right after startup.
import fs from 'fs';
import path from 'path';
import { preupgradeFileName } from './backupLogic.js';
import { needsPreupgradeBackup } from './versionLogic.js';

const statusFile = (dbFile) => path.join(path.dirname(dbFile), 'backups', 'backup-status.json');

function readState(dbFile) {
  try { return JSON.parse(fs.readFileSync(statusFile(dbFile), 'utf8')); } catch { return {}; }
}
function patchState(dbFile, patch) {
  try {
    fs.mkdirSync(path.dirname(statusFile(dbFile)), { recursive: true });
    fs.writeFileSync(statusFile(dbFile), JSON.stringify({ ...readState(dbFile), ...patch }));
  } catch (e) { console.error('[PreUpgrade] could not save state:', e.message); }
}

/**
 * Returns the snapshot path, or null when none is needed (no version given, first ever start, same version, already taken).
 * Never throws: a failed snapshot must not stop the app from starting.
 */
export function preUpgradeSnapshotIfNeeded(database, dbFile, version, now = new Date()) {
  try {
    if (!version) return null;
    const st = readState(dbFile);
    if (!needsPreupgradeBackup(st.appVersion || st.lastRunVersion, version, st.preupgradeFor)) return null;
    const hasData = database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`).get();
    if (!hasData) return null;
    const dir = path.join(path.dirname(statusFile(dbFile)), 'preupgrade');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, preupgradeFileName(now));
    if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
    database.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    patchState(dbFile, { preupgradeFor: version });
    console.log(`[PreUpgrade] ${st.appVersion || st.lastRunVersion} -> ${version}: backup saved as ${path.basename(dest)}`);
    return dest;
  } catch (e) {
    console.error('[PreUpgrade] snapshot failed:', e.message);
    return null;
  }
}
