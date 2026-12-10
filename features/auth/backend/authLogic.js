import crypto from 'crypto';

/**
 * Secure PBKDF2 Password Hashing Engine using Node.js Native Crypto Module
 */

export function hashPassword(password) {
  if (!password) throw new Error('Password is required for hashing.');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, originalHash] = storedHash.split(':');
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  
  const originalBuffer = Buffer.from(originalHash, 'hex');
  const generatedBuffer = Buffer.from(hash, 'hex');
  
  if (originalBuffer.length !== generatedBuffer.length) return false;
  return crypto.timingSafeEqual(originalBuffer, generatedBuffer);
}
