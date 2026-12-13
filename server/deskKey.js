// Desk key: proves a request comes from the genuine NexStaff desktop app (not a browser with a made-up header).
// Pure fs/crypto (no DB import: the Electron main process loads this file too).
//
// A random 32-byte secret lives in %PROGRAMDATA%\NexStaff\desk.key. That folder is readable by every local
// Windows account (owner desk and the other NComputing desks) but not by a remote LAN browser.
// The desktop app sends binding = deskId(32 hex) + HMAC-SHA256(secret, deskId)[0..32 hex]; the server recomputes it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DESK_KEY_FILE = 'desk.key';
const DOMAIN = 'nexstaff-desk-v1|';
const SECRET_RE = /^[0-9a-f]{64}$/;
const DESK_ID_RE = /^[0-9a-f]{32}$/;

/** Folder holding desk.key (same folder as owner-account.json). NEXSTAFF_DESKKEY_DIR is a test override. */
export function deskKeyDir(env = process.env) {
  if (env.NEXSTAFF_DESKKEY_DIR) return env.NEXSTAFF_DESKKEY_DIR;
  return path.join(env.NEXSTAFF_PROGRAMDATA || env.PROGRAMDATA || env.APPDATA || process.cwd(), 'NexStaff');
}

function readSecretFile(file) {
  try {
    const v = fs.readFileSync(file, 'utf8').trim().toLowerCase();
    return SECRET_RE.test(v) ? v : '';
  } catch { return ''; }
}

/** Reads the secret; '' when missing (never creates). Used by other-desk apps that must not write. */
export function readDeskSecret(dir = deskKeyDir()) {
  return readSecretFile(path.join(dir, DESK_KEY_FILE));
}

/** Reads the secret, creating it on first start. Exclusive create so two starters cannot disagree. '' on failure. */
export function ensureDeskSecret(dir = deskKeyDir()) {
  const file = path.join(dir, DESK_KEY_FILE);
  const existing = readSecretFile(file);
  if (existing) return existing;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const fresh = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(file, fresh, { flag: 'wx' });
      return fresh;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // lost the race (or an empty/garbled file): the winner's content, else replace the unusable file
      const raced = readSecretFile(file);
      if (raced) return raced;
      fs.writeFileSync(file, fresh);
      return fresh;
    }
  } catch (e) {
    console.error('[DeskKey] cannot create desk key:', e.message);
    return '';
  }
}

const mac = (secret, deskId) => crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(DOMAIN + deskId).digest('hex').slice(0, 32);

/** deskId: 32 hex chars identifying the desk (derived by the desktop app). Returns the 64-hex binding, '' without a secret. */
export function makeBinding(secret, deskId) {
  if (!secret || !DESK_ID_RE.test(deskId)) return '';
  return deskId + mac(secret, deskId);
}

/** Constant-time check that a binding was issued with this secret. */
export function verifyBinding(secret, binding) {
  if (!secret || typeof binding !== 'string' || !/^[0-9a-f]{64}$/.test(binding)) return false;
  const want = Buffer.from(mac(secret, binding.slice(0, 32)));
  const got = Buffer.from(binding.slice(32));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

let cached = null;
/** Server side: secret loaded/created once per process. */
export function serverDeskSecret() {
  if (!cached) cached = ensureDeskSecret();
  return cached;
}
export function _resetDeskSecretCache() { cached = null; }
