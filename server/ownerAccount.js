// Pure fs helpers (no DB import: the Electron main process loads this file).
// Owner-account record (owner-account.json in PROGRAMDATA/NexStaff, NOT the ACL-restricted data folder) used by the desktop launch guard.
// The Electron main process reads it before the server starts; the server mirrors the
// "allow other Windows accounts" switch into it whenever configuration is saved.
import fs from 'node:fs';
import path from 'node:path';

export const OWNER_FILE = 'owner-account.json';
export const ownerFilePath = (dataDir) => path.join(dataDir, OWNER_FILE);

export function readOwner(dataDir) {
  try { return JSON.parse(fs.readFileSync(ownerFilePath(dataDir), 'utf8')); } catch { return null; }
}

/** Records the owner once (never overwrites). Returns the record. */
export function recordOwnerIfMissing(dataDir, { username, session, hostname }, now = new Date()) {
  const existing = readOwner(dataDir);
  if (existing && existing.username) return existing;
  fs.mkdirSync(dataDir, { recursive: true });
  const rec = { username, session: session || '', hostname: hostname || '', recordedAt: now.toISOString(), allowOtherAccounts: true };
  fs.writeFileSync(ownerFilePath(dataDir), JSON.stringify(rec, null, 2));
  return rec;
}

/** True when this launch must be refused: an owner is on record, differs from the current user, and the switch is off. */
export function shouldBlockLaunch(owner, username, allowOthers) {
  if (!owner || !owner.username || allowOthers || owner.allowOtherAccounts !== false) return false;
  return String(owner.username).toLowerCase() !== String(username || '').toLowerCase();
}

/** Server side: mirror the config switch next to the DB so the launcher can read it without opening SQLite. */
export function writeOwnerAllowFlag(allow, dataDir) {
  const rec = readOwner(dataDir);
  if (!rec) return false;
  if (Boolean(rec.allowOtherAccounts) === Boolean(allow)) return true;
  fs.writeFileSync(ownerFilePath(dataDir), JSON.stringify({ ...rec, allowOtherAccounts: Boolean(allow) }, null, 2));
  return true;
}

/** True when a recorded owner exists and the current user is a different Windows account. */
export function isNonOwner(owner, username) {
  return Boolean(owner && owner.username && String(owner.username).toLowerCase() !== String(username || '').toLowerCase());
}
