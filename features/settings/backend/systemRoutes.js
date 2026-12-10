import express from 'express';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { db, dbPath, ensureMigrations, syncAdminFromEnv } from '../../../server/db.js';
import { changeDataLocation } from '../../../server/dataLocation.js';
import { getBackupStatus, startDailyBackupJob, monthlyBackup, createManualBackup, createCompressedBackup, gunzipFile } from '../../../server/backupService.js';
import { isBackupFile, isGzipped, isEncrypted, describeBackup } from '../../../server/backupLogic.js';
import { decryptFile, WrongPasswordError } from '../../../server/backupCrypto.js';
import { getEncryptionStatus, enableEncryption, changeEncryptionPassword, disableEncryption, unlockWithPassword } from '../../../server/backupSecurity.js';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';
import { getVersionInfo, appVersion, getUpgradeNotice, dismissUpgradeNotice } from '../../../server/versionInfo.js';

const router = express.Router();

function getBackupDir() {
  const backupDir = path.join(path.dirname(dbPath), 'backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
  return backupDir;
}

// Monthly backups live in backupsmonthly and are kept backup_monthly_years x 12 (default 4 years) (see server/backupService.js)
export async function triggerAutoMonthlyBackup() {
  try { await monthlyBackup(); } catch (err) { console.warn('[Auto Backup Engine Notice] Backup error:', err.message); }
}

// GET /api/system/version: version, build date, recent CHANGELOG sections and the one-time upgrade notice
router.get('/system/version', (req, res) => {
  res.json({ ...getVersionInfo(), upgradeNotice: getUpgradeNotice(dbPath, appVersion()) });
});
router.post('/system/version/notice-seen', (req, res) => {
  dismissUpgradeNotice(dbPath);
  res.json({ success: true });
});

// GET /api/system/data-location: where the database and backups live
router.get('/system/data-location', (req, res) => {
  const dataDir = path.dirname(dbPath);
  res.json({ dataDir, dbPath, backupDir: path.join(dataDir, 'backups') });
});

// POST /api/system/data-location: copy the DB to a new folder and save the pointer (admin only).
// The original stays in place; the desktop app relaunches afterwards to open the new copy.
router.post('/system/data-location', requireAdmin, async (req, res) => {
  try {
    const previous = path.dirname(dbPath);
    const result = await changeDataLocation(db, previous, req.body?.dataDir, { log: (m) => console.log(`[Data] ${m}`) });
    res.json({ success: true, dataDir: result.dataDir, previousDir: previous, restartRequired: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET /api/backups — List available backups
router.get('/backups', (req, res) => {
  try {
    const backupDir = getBackupDir();
    const files = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(backupDir, rel), { withFileTypes: true })) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) walk(r);
        else if (isBackupFile(e.name)) files.push(r);
      }
    };
    walk('');
    const backups = files.map(f => {
      const stat = fs.statSync(path.join(backupDir, f));
      return {
        fileName: f,
        ...describeBackup(f),
        encrypted: isEncrypted(f),
        sizeBytes: stat.size,
        createdAt: stat.birthtime || stat.mtime
      };
    }).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(backups);
  } catch (err) {
    res.status(500).json({ error: `Failed to list backups: ${err.message}` });
  }
});

// ---- Backup encryption (admin only). The password is never stored; see server/backupSecurity.js ----
router.get('/backups/encryption', (req, res) => res.json(getEncryptionStatus()));
const encRoute = (fn) => async (req, res) => {
  try { await fn(req.body || {}); res.json(getEncryptionStatus()); } catch (e) { res.status(400).json({ error: e.message }); }
};
router.post('/backups/encryption/enable', requireAdmin, encRoute((b) => enableEncryption(b.password, b.confirm)));
router.post('/backups/encryption/change', requireAdmin, encRoute((b) => changeEncryptionPassword(b.oldPassword, b.newPassword, b.confirm)));
router.post('/backups/encryption/disable', requireAdmin, encRoute((b) => disableEncryption(b.password)));
router.post('/backups/encryption/unlock', requireAdmin, encRoute((b) => unlockWithPassword(b.password)));

// GET /api/backups/status: daily backup health (dashboard + Settings)
router.get('/backups/status', (req, res) => res.json(getBackupStatus()));

// POST /api/backups/run: "Back up now" (queued as a background job). With ?async=1 it answers at once with the job so the UI never blocks.
router.post('/backups/run', async (req, res) => {
  try {
    const { job, done } = startDailyBackupJob('manual');
    if (req.query.async === '1') {
      done.catch(() => {});
      return res.status(202).json({ queued: true, job });
    }
    await done;
    res.json(getBackupStatus());
  } catch (err) {
    res.status(500).json({ error: `Backup failed: ${err.message}` });
  }
});

// POST /api/backup — Create Timestamped Backup
router.post('/backup', async (req, res) => {
  try {
    getBackupDir();
    const backupFilePath = await createManualBackup(); // gzip-compressed, integrity-checked
    const backupFileName = path.basename(backupFilePath);

    res.json({
      success: true,
      message: 'SQLite database backup created successfully',
      backupFile: backupFileName,
      backupPath: backupFilePath,
      timestamp: new Date().toLocaleString()
    });
  } catch (err) {
    res.status(500).json({ error: `Backup failed: ${err.message}` });
  }
});

// POST /api/restore — Safe WAL-Compliant Database Restore
router.post('/restore', async (req, res) => {
  const { fileName, backupPath: rawPath, password } = req.body;
  let tempRestore = null;
  try {
    const backupDir = getBackupDir();
    const targetFileName = fileName ? String(fileName).split('\\').join('/') : (rawPath ? path.basename(rawPath) : null);

    if (!targetFileName || !isBackupFile(targetFileName)) {
      return res.status(400).json({ error: 'Invalid backup file format. Must be a .sqlite or .sqlite.gz backup file.' });
    }

    const canonicalPath = path.resolve(backupDir, targetFileName);
    if (!canonicalPath.startsWith(backupDir + path.sep)) {
      return res.status(403).json({ error: 'Access denied. Backup file must reside inside application backup directory.' });
    }

    if (!fs.existsSync(canonicalPath)) {
      return res.status(404).json({ error: 'Specified backup file does not exist in backups directory.' });
    }

    // 0. A compressed backup is expanded to a temporary file first (verified like any other backup, removed afterwards)
    let sourcePath = canonicalPath;
    let tempEnc = null;
    if (isGzipped(canonicalPath)) {
      tempRestore = path.join(backupDir, `restore_tmp_${Date.now()}.sqlite`);
      try {
        let gzSource = canonicalPath;
        if (isEncrypted(canonicalPath)) {
          // An encrypted backup always needs its password (it may have been made with an older one, or on another PC)
          if (!password) return res.status(400).json({ error: 'This backup is encrypted. Enter its password.', needsPassword: true });
          tempEnc = `${tempRestore}.gz`;
          await decryptFile(canonicalPath, tempEnc, { password: String(password) });
          gzSource = tempEnc;
        }
        await gunzipFile(gzSource, tempRestore);
      } catch (gzErr) {
        const wrong = gzErr instanceof WrongPasswordError;
        return res.status(400).json({ error: wrong ? gzErr.message : `Backup file is unreadable: ${gzErr.message}`, needsPassword: wrong });
      } finally {
        if (tempEnc) { try { fs.rmSync(tempEnc, { force: true }); } catch { /* ignore */ } }
      }
      sourcePath = tempRestore;
    }

    // 1. Validate backup file integrity with read-only connection
    let tempDb;
    try {
      tempDb = new Database(sourcePath, { readonly: true });
      await new Promise(r => setImmediate(r));
      const integrity = tempDb.prepare('PRAGMA quick_check').get();
      const status = integrity ? integrity.quick_check : null;
      if (status !== 'ok') {
        tempDb.close();
        return res.status(400).json({ error: `Backup file integrity check failed: ${status || 'Corrupt database file'}` });
      }
    } catch (testErr) {
      if (tempDb) tempDb.close();
      return res.status(400).json({ error: `Backup file is unreadable: ${testErr.message}` });
    }

    await new Promise(r => setImmediate(r));
    // 2. Create safety snapshot of active database prior to restoration
    const safetyFileName = path.basename(await createCompressedBackup(backupDir, `safety_pre_restore_${Date.now()}.sqlite`));

    // 3. Safe WAL-compliant restore via SQLite Backup API (tempDb -> active db)
    await new Promise(r => setImmediate(r));
    await tempDb.backup(dbPath);
    tempDb.close();
    await new Promise(r => setImmediate(r));

    // 3b. The restored file may predate the current schema: re-run migrations on the live connection
    try { db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON'); } catch { /* ignore */ }
    const migration = ensureMigrations();
    try { syncAdminFromEnv(); } catch (e) { console.error('[Admin Sync Warning]:', e.message); }

    // 4. Verify live database integrity
    await new Promise(r => setImmediate(r));
    const postCheck = db.prepare('PRAGMA quick_check').get();
    const postStatus = postCheck ? postCheck.quick_check : null;

    res.json({
      success: true,
      message: 'SQLite database restored safely from backup using SQLite Backup API',
      integrityCheck: postStatus,
      migrationsOk: migration.ok,
      migrationError: migration.error,
      restoredFrom: targetFileName,
      safetyBackupCreated: safetyFileName,
      timestamp: new Date().toLocaleString()
    });
  } catch (err) {
    res.status(500).json({ error: `Restore failed: ${err.message}` });
  } finally {
    if (tempRestore) { for (const x of ['', '-wal', '-shm', '-journal']) { try { fs.rmSync(tempRestore + x, { force: true }); } catch { /* ignore */ } } }
  }
});

export default router;
