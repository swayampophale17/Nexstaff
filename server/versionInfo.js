// Runtime version info: app version, build date, CHANGELOG, and the one-time "Updated to X" notice.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseChangelog, isUpgrade } from './versionLogic.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const firstExisting = (files) => files.find((f) => f && fs.existsSync(f));

export function appVersion() {
  if (process.env.NEXSTAFF_VERSION) return process.env.NEXSTAFF_VERSION;
  try { return JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version; } catch { return null; }
}

function readText(envName, rel) {
  const f = firstExisting([process.env[envName], path.join(here, '..', rel)]);
  try { return f ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; }
}

export function getVersionInfo() {
  let buildDate = null;
  try { buildDate = JSON.parse(readText('NEXSTAFF_BUILD_INFO', 'build/build-info.json') || '{}').buildDate || null; } catch { /* ignore */ }
  const sections = parseChangelog(readText('NEXSTAFF_CHANGELOG', 'CHANGELOG.md'));
  return { version: appVersion(), buildDate, changelog: sections.slice(0, 5) };
}

// ---- one-time upgrade notice, kept in the backup status file next to the database ----
const statusFile = (dbFile) => path.join(path.dirname(dbFile), 'backups', 'backup-status.json');
function readState(dbFile) { try { return JSON.parse(fs.readFileSync(statusFile(dbFile), 'utf8')); } catch { return {}; } }
function patchState(dbFile, patch) {
  try {
    fs.mkdirSync(path.dirname(statusFile(dbFile)), { recursive: true });
    fs.writeFileSync(statusFile(dbFile), JSON.stringify({ ...readState(dbFile), ...patch }));
  } catch (e) { console.error('[Version] could not save state:', e.message); }
}

/**
 * Call after a successful start. Remembers the previous version when this start is an upgrade, and stores the
 * running version as last_run_version (the pre-update backup trigger already ran, before migrations, in db.js).
 */
export function recordSuccessfulStart(dbFile, version) {
  if (!version) return;
  const st = readState(dbFile);
  const patch = { lastRunVersion: version };
  if (isUpgrade(st.appVersion || st.lastRunVersion, version) && st.noticeFor !== version) {
    patch.upgradeFrom = st.appVersion || st.lastRunVersion;
    patch.noticeFor = version;
    patch.noticePending = true;
  }
  patchState(dbFile, patch);
}

export function getUpgradeNotice(dbFile, version) {
  const st = readState(dbFile);
  return st.noticePending && st.noticeFor === version ? { from: st.upgradeFrom || null, to: version } : null;
}
export function dismissUpgradeNotice(dbFile) { patchState(dbFile, { noticePending: false }); }
