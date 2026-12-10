// Backup encryption settings. The password is never stored: only a scrypt verifier, and the derived master key
// protected by Windows DPAPI (Electron safeStorage in the main process, reached over the utility-process channel) so the
// nightly backup works unattended. Without DPAPI (dev / tests) the key lives in memory until the server stops.
import crypto from 'crypto';
import { db } from './db.js';
import { deriveMaster, makeVerifier, checkVerifier, MIN_PASSWORD_LENGTH } from './backupCrypto.js';

const K_VERIFIER = 'backup_enc_verifier';
const K_KDF_SALT = 'backup_enc_kdf_salt';
const K_PROTECTED = 'backup_enc_key_protected';
const K_SINCE = 'backup_enc_since';

const getKey = (k) => db.prepare(`SELECT value FROM app_state WHERE key = ?`).get(k)?.value ?? null;
const putKey = (k, v) => db.prepare(`INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, v);
const delKey = (k) => db.prepare(`DELETE FROM app_state WHERE key = ?`).run(k);

// ---- DPAPI bridge (server runs as an Electron utilityProcess; the main process owns safeStorage) ----
let seq = 0;
const waiting = new Map();
let bridgeReady = false;
function ensureBridge() {
  if (bridgeReady || !process.parentPort) return;
  bridgeReady = true;
  process.parentPort.on('message', (e) => {
    const m = e?.data;
    if (!m || m.type !== 'safe-storage-result') return;
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error)); else w.resolve(m.data);
  });
}
export const canProtect = () => Boolean(process.parentPort);
function viaMain(op, data) {
  ensureBridge();
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const t = setTimeout(() => { waiting.delete(id); reject(new Error('Windows key protection did not answer')); }, 5000);
    waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
    process.parentPort.postMessage({ type: 'safe-storage', op, id, data });
  });
}

let memory = null; // { master, kdfSalt }

export const isEncryptionEnabled = () => Boolean(getKey(K_VERIFIER));

export function getEncryptionStatus() {
  const enabled = isEncryptionEnabled();
  return {
    enabled,
    since: enabled ? getKey(K_SINCE) : null,
    keyAvailable: enabled ? Boolean(memory || getKey(K_PROTECTED)) : false,
    canProtect: canProtect(),
    minPasswordLength: MIN_PASSWORD_LENGTH
  };
}

function validate(password, confirm) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) throw new Error(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  if (confirm !== undefined && confirm !== password) throw new Error('The two passwords do not match.');
}

async function install(password) {
  const kdfSalt = crypto.randomBytes(16);
  const master = await deriveMaster(password, kdfSalt);
  const verifier = await makeVerifier(password);
  let blob = null;
  if (canProtect()) {
    try { blob = await viaMain('protect', master.toString('base64')); } catch (e) { console.error('[Backup] key protection unavailable:', e.message); }
  }
  db.transaction(() => {
    putKey(K_VERIFIER, JSON.stringify(verifier));
    putKey(K_KDF_SALT, kdfSalt.toString('hex'));
    putKey(K_SINCE, new Date().toISOString());
    if (blob) putKey(K_PROTECTED, blob); else delKey(K_PROTECTED);
  })();
  memory = { master, kdfSalt };
  return { protectedKey: Boolean(blob) };
}

export async function verifyPassword(password) {
  const v = getKey(K_VERIFIER);
  return v ? checkVerifier(String(password ?? ''), JSON.parse(v)) : false;
}

/** Turns encryption on (new backups are encrypted from now on). */
export async function enableEncryption(password, confirm) {
  if (isEncryptionEnabled()) throw new Error('Backup encryption is already on. Use "Change password".');
  validate(password, confirm);
  return install(password);
}

/** New backups use the new password; older ones still need the password they were made with. */
export async function changeEncryptionPassword(oldPassword, newPassword, confirm) {
  if (!isEncryptionEnabled()) throw new Error('Backup encryption is not on.');
  if (!(await verifyPassword(oldPassword))) throw new Error('The current password is wrong.');
  validate(newPassword, confirm);
  return install(newPassword);
}

export async function disableEncryption(password) {
  if (!isEncryptionEnabled()) return;
  if (!(await verifyPassword(password))) throw new Error('The password is wrong.');
  db.transaction(() => { for (const k of [K_VERIFIER, K_KDF_SALT, K_PROTECTED, K_SINCE]) delKey(k); })();
  memory = null;
}

/** Re-enter the password after a restart on a PC without key protection (keeps the key in memory). */
export async function unlockWithPassword(password) {
  if (!(await verifyPassword(password))) throw new Error('The password is wrong.');
  const kdfSalt = Buffer.from(getKey(K_KDF_SALT), 'hex');
  memory = { master: await deriveMaster(password, kdfSalt), kdfSalt };
}

/** { master, kdfSalt } for encrypting / unattended decrypting, or null when encryption is off. Throws when the key is unavailable. */
export async function getBackupKey() {
  if (!isEncryptionEnabled()) return null;
  if (memory) return memory;
  const blob = getKey(K_PROTECTED);
  if (!blob) throw new Error('Backup encryption is on but the key is not loaded. Open Settings > Backups and enter the backup password.');
  const master = Buffer.from(await viaMain('unprotect', blob), 'base64');
  memory = { master, kdfSalt: Buffer.from(getKey(K_KDF_SALT), 'hex') };
  return memory;
}

/** test helper: forget the in-memory key (as after a server restart) */
export function _forgetKey() { memory = null; }
