// Encrypted backups: AES-256-GCM, streamed, so a large database never has to fit in memory.
//
// File layout (*.sqlite.gz.enc):  'NXBK' | version(1) | kdfSalt(16) | fileSalt(16) | iv(12) | authTag(16) | ciphertext
//   master  = scrypt(password, kdfSalt)           (derived once per password; kdfSalt is stored with every file, so the
//                                                  password alone restores a file on any PC)
//   fileKey = HKDF-SHA256(master, fileSalt)       (a fresh random fileSalt + iv for every file)
// The auth tag sits in the header; it is written after the last ciphertext byte is known.
import crypto from 'crypto';
import fs from 'fs';
import { pipeline } from 'stream/promises';

export const MAGIC = Buffer.from('NXBK');
export const VERSION = 1;
const KDF_SALT_AT = 5;
const FILE_SALT_AT = 21;
const IV_AT = 37;
const TAG_AT = 49;
export const HEADER_LEN = 65;
export const MIN_PASSWORD_LENGTH = 8;

export const isEncryptedName = (f) => /\.enc$/.test(f);

export class WrongPasswordError extends Error {
  constructor() { super('Wrong password, or the backup file is damaged.'); this.name = 'WrongPasswordError'; }
}

const scrypt = (password, salt) => new Promise((resolve, reject) => {
  crypto.scrypt(String(password), salt, 32, (err, key) => (err ? reject(err) : resolve(key)));
});

/** master key for a password and the install's kdf salt */
export const deriveMaster = (password, kdfSalt) => scrypt(password, kdfSalt);
const fileKeyOf = (master, fileSalt) => Buffer.from(crypto.hkdfSync('sha256', master, fileSalt, 'nexstaff-backup-v1', 32));

/** Password verifier stored in the database instead of the password: { salt, hash } (hex). */
export async function makeVerifier(password) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('hex'), hash: (await scrypt(password, salt)).toString('hex') };
}
export async function checkVerifier(password, verifier) {
  if (!verifier || !verifier.salt || !verifier.hash) return false;
  const got = await scrypt(password, Buffer.from(verifier.salt, 'hex'));
  const want = Buffer.from(verifier.hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Encrypts src -> dest with an already derived master key. */
export async function encryptFile(src, dest, { master, kdfSalt }) {
  const fileSalt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', fileKeyOf(master, fileSalt), iv);
  const header = Buffer.alloc(HEADER_LEN);
  MAGIC.copy(header, 0);
  header[4] = VERSION;
  kdfSalt.copy(header, KDF_SALT_AT);
  fileSalt.copy(header, FILE_SALT_AT);
  iv.copy(header, IV_AT);
  fs.writeFileSync(dest, header);
  await pipeline(fs.createReadStream(src), cipher, fs.createWriteStream(dest, { flags: 'r+', start: HEADER_LEN }));
  const fd = fs.openSync(dest, 'r+');
  try { fs.writeSync(fd, cipher.getAuthTag(), 0, 16, TAG_AT); } finally { fs.closeSync(fd); }
}

export function readHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const h = Buffer.alloc(HEADER_LEN);
    const n = fs.readSync(fd, h, 0, HEADER_LEN, 0);
    if (n < HEADER_LEN || !h.subarray(0, 4).equals(MAGIC)) throw new Error('Not an encrypted NexStaff backup.');
    if (h[4] !== VERSION) throw new Error(`Unsupported encrypted backup version ${h[4]}.`);
    return {
      kdfSalt: Buffer.from(h.subarray(KDF_SALT_AT, KDF_SALT_AT + 16)),
      fileSalt: Buffer.from(h.subarray(FILE_SALT_AT, FILE_SALT_AT + 16)),
      iv: Buffer.from(h.subarray(IV_AT, IV_AT + 12)),
      tag: Buffer.from(h.subarray(TAG_AT, TAG_AT + 16))
    };
  } finally { fs.closeSync(fd); }
}

/** Decrypts src -> dest with the password, or with a master key (unattended restore test). Throws WrongPasswordError. */
export async function decryptFile(src, dest, { password, master } = {}) {
  const h = readHeader(src);
  const key = master || await deriveMaster(password, h.kdfSalt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKeyOf(key, h.fileSalt), h.iv);
  decipher.setAuthTag(h.tag);
  try {
    await pipeline(fs.createReadStream(src, { start: HEADER_LEN }), decipher, fs.createWriteStream(dest));
  } catch (e) {
    try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
    if (/authenticate|Unsupported state/i.test(e.message)) throw new WrongPasswordError();
    throw e;
  }
}
