// Test helper: MUST be imported before anything that imports server/db.js.
// Points the app at a fresh temp SQLite file so the real database/ folder is never touched.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexstaff-test-'));
process.env.NEXSTAFF_DB_PATH = path.join(tmpDir, 'test.sqlite');
// Make sure a .env NODE_ENV/production flag can never redirect the DB elsewhere
process.env.NEXSTAFF_PROD = '';
// Never let a developer's .env admin credentials leak into tests (dotenv doesn't override set vars)
process.env.NEXSTAFF_SEED_DEFAULT_ADMIN = '1'; // legacy tests sign in as admin/admin123; the onboarding tests clear users
process.env.NEXSTAFF_TRIAL_DAYS = '15'; // the shipped default is NO automatic trial (licenseConfig.js); most tests run unlocked
process.env.NEXSTAFF_ALLOW_BROWSER = '1'; // legacy tests send no desk binding; deskGuard.test.js turns this off
process.env.ADMIN_USERNAME = '';
process.env.ADMIN_PASSWORD = '';

// Desk key (desktop-binding secret) must never land in the real %PROGRAMDATA%
process.env.NEXSTAFF_DESKKEY_DIR = path.join(tmpDir, 'deskkey');
process.env.NEXSTAFF_LICENSE_MARKER = path.join(tmpDir, 'license-marker.json'); // never write the real %PROGRAMDATA% trial marker

export const testDbPath = process.env.NEXSTAFF_DB_PATH;

process.on('exit', () => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});
