// Laptop -> shop PC data transfer (1.1.4): streamed backup upload and a punch export used before a restore.
// Mounted at /api/admin behind requireAuth (the X-NexStaff-Push exemption lives in authMiddleware).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import Database from 'better-sqlite3';
import { all, get } from './db.js';
import { dedupeAndRepairPunches } from '../features/attendance/backend/punchDedupe.js';
import { gunzipFile } from './backupService.js';
import { isBackupFile, isGzipped, isEncrypted } from './backupLogic.js';

export const MAX_BACKUP_UPLOAD_BYTES = 500 * 1024 * 1024;
const ADMIN_ROLES = ['Administrator', 'Super Administrator'];

/** Plain file name only: no folders, no "..", must be a backup name. Returns null when unacceptable. */
export function safeUploadName(raw) {
  const name = String(raw || '').trim();
  if (!name || name !== path.basename(name) || /[\/]/.test(name) || name.includes('..') || !/^[A-Za-z0-9._ -]+$/.test(name)) return null;
  return isBackupFile(name) ? name : null;
}

/** Throws unless `file` is a readable SQLite database that passes quick_check (a .gz is expanded to a temp file first). */
export async function verifySqliteBackup(file, name) {
  if (isEncrypted(name)) return; // content is only checkable with its password; /api/restore verifies it then
  let target = file, temp = null;
  try {
    if (isGzipped(name)) {
      temp = `${file}.verify-${Date.now()}.sqlite`;
      await gunzipFile(file, temp);
      target = temp;
    }
    const fd = fs.openSync(target, 'r');
    const head = Buffer.alloc(16);
    try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
    if (head.toString('latin1') !== 'SQLite format 3\0') throw new Error('not a SQLite database');
    const d = new Database(target, { readonly: true });
    try {
      const r = d.pragma('quick_check', { simple: true });
      if (r !== 'ok') throw new Error(`integrity check failed: ${r}`);
    } finally { d.close(); }
  } finally {
    if (temp) for (const x of ['', '-wal', '-shm', '-journal']) { try { fs.rmSync(temp + x, { force: true }); } catch { /* ignore */ } }
  }
}

export function createDataTransferRouter({ dataDir }) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    if (!ADMIN_ROLES.includes(req.user.role)) return res.status(403).json({ error: 'Administrator role required' });
    next();
  });

  router.post('/backups/upload', (req, res) => {
    const name = safeUploadName(req.query.name);
    if (!name) return res.status(400).json({ error: 'Invalid file name. It must be a plain name ending in .sqlite, .sqlite.gz or .sqlite.gz.enc.', code: 'bad_name' });
    if (Number(req.headers['content-length'] || 0) > MAX_BACKUP_UPLOAD_BYTES) return res.status(413).json({ error: 'File is larger than 500 MB.', code: 'too_large' });
    const dir = path.join(dataDir, 'backups', 'uploaded');
    fs.mkdirSync(dir, { recursive: true });
    const final = path.join(dir, name);
    const part = final + '.part';
    const out = fs.createWriteStream(part);
    const hash = crypto.createHash('sha256');
    let bytes = 0, aborted = false;
    const cleanup = () => { try { fs.rmSync(part, { force: true }); } catch { /* ignore */ } };
    const fail = (status, error, code) => {
      if (aborted) return;
      aborted = true; out.destroy(); cleanup();
      if (!res.headersSent) res.status(status).json({ error, code });
    };
    req.on('data', (c) => {
      bytes += c.length; hash.update(c);
      if (bytes > MAX_BACKUP_UPLOAD_BYTES && !aborted) { req.unpipe(out); fail(413, 'File is larger than 500 MB.', 'too_large'); req.resume(); }
    });
    req.on('aborted', () => fail(400, 'Upload interrupted.', 'aborted'));
    out.on('error', (e) => fail(500, `Could not save the file: ${e.message}`, 'write_failed'));
    req.pipe(out);
    out.on('finish', async () => {
      if (aborted) return;
      try {
        if (bytes === 0) throw new Error('empty file');
        await verifySqliteBackup(part, name);
        fs.rmSync(final, { force: true });
        fs.renameSync(part, final);
        res.json({ fileName: `uploaded/${name}`, bytes, sha256: hash.digest('hex') });
      } catch (e) {
        cleanup();
        res.status(400).json({ error: `That file is not a valid NexStaff backup (${e.message}).`, code: 'invalid_backup' });
      }
    });
  });

  // GET /api/admin/punches/export?since=YYYY-MM-DD[ HH:mm] - punches stored since then, in a form that can be replayed
  router.get('/punches/export', (req, res) => {
    const since = String(req.query.since || '');
    if (!/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(since)) return res.status(400).json({ error: 'since must look like YYYY-MM-DD HH:mm.' });
    const norm = since.replace('T', ' ');
    const sn = get(`SELECT sn FROM adms_device_state ORDER BY last_attlog_at DESC, last_seen DESC LIMIT 1`)?.sn || null;
    const punches = all(
      `SELECT e.employee_code AS employeeCode, e.device_pin AS pin, p.timestamp, p.direction, p.verify_method AS verifyMethod
         FROM attendance_punches p JOIN employees e ON e.id = p.employee_id
        WHERE p.timestamp >= ? ORDER BY p.timestamp, p.id`, [norm]);
    res.json({ since: norm, sn, count: punches.length, punches });
  });

  // POST /api/admin/punches/dedupe-and-repair {since, dryRun} - drops debounce-violating duplicate punches (first of a cluster is kept)
  router.post('/punches/dedupe-and-repair', (req, res) => {
    const body = req.body || {};
    const since = String(body.since || '');
    if (!/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(since)) return res.status(400).json({ error: 'since must look like YYYY-MM-DD HH:mm.' });
    try {
      const dryRun = body.dryRun === true || body.dryRun === 'true';
      res.json(dedupeAndRepairPunches({ since: since.replace('T', ' '), dryRun, user: req }));
    } catch (e) {
      res.status(500).json({ error: `Dedupe failed: ${e.message}` });
    }
  });

  return router;
}
