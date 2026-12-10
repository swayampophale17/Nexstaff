// Push-update receiver: admin uploads a signed installer over the LAN, we verify it and run it silently.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import express from 'express';
import { UPDATE_PUBLIC_KEY_PEM } from './updatePublicKey.js';
import { isPushRequest } from '../features/auth/backend/authMiddleware.js';

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
export const KEEP_INSTALLERS = 2;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const SHA_RE = /^[0-9a-f]{64}$/;

/** True when `a` is a strictly newer x.y.z than `b`. */
export function isNewerVersion(a, b) {
  if (!VERSION_RE.test(a || '')) return false;
  if (!VERSION_RE.test(b || '')) return true;
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

/** Ed25519 signature (base64) over the raw 32-byte SHA-256 digest. */
export function verifySignature(sha256Hex, signatureB64, publicKeyPem = UPDATE_PUBLIC_KEY_PEM) {
  try {
    if (!SHA_RE.test(sha256Hex || '')) return false;
    const sig = Buffer.from(String(signatureB64 || ''), 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, Buffer.from(sha256Hex, 'hex'), crypto.createPublicKey(publicKeyPem), sig);
  } catch { return false; }
}

export function signDigest(sha256Hex, privateKeyPem) {
  return crypto.sign(null, Buffer.from(sha256Hex, 'hex'), crypto.createPrivateKey(privateKeyPem)).toString('base64');
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

const installerName = (v) => `NexStaff-Setup-${v}.exe`;

export function pruneInstallers(dir, keep = KEEP_INSTALLERS) {
  try {
    const files = fs.readdirSync(dir).filter((f) => /^NexStaff-Setup-\d+\.\d+\.\d+\.exe$/.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const x of files.slice(keep)) fs.rmSync(path.join(dir, x.f), { force: true });
  } catch { /* best effort */ }
}

const psq = (v) => `'${String(v).replace(/'/g, "''")}'`;
export const STALE_APPLY_MS = 3 * 60 * 1000;

/**
 * PowerShell helper that runs the installer (asking Windows for permission when this process is not elevated),
 * records the outcome in last-push.json / logs\update.log and reopens the old app if the update did not happen.
 */
export function buildApplyScript({ exe, version, dataDir, appExe = '', port = 8888, oldVersion = '' }) {
  const stateFile = path.join(dataDir, 'updates', 'last-push.json');
  const logFile = path.join(dataDir, 'logs', 'update.log');
  return `$ErrorActionPreference = 'Continue'
$exe = ${psq(exe)}
$ver = ${psq(version)}
$oldVer = ${psq(oldVersion)}
$appExe = ${psq(appExe)}
$stateFile = ${psq(stateFile)}
$logFile = ${psq(logFile)}
$health = 'http://127.0.0.1:${Number(port) || 8888}/api/health'
New-Item -ItemType Directory -Force -Path (Split-Path $logFile) | Out-Null
function Log($m) { try { Add-Content -LiteralPath $logFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) } catch {} }
function SetState($s) { try { [IO.File]::WriteAllText($stateFile, (@{ version = $ver; at = (Get-Date).ToUniversalTime().ToString('o'); state = $s } | ConvertTo-Json -Compress)) } catch { Log ('could not write state: ' + $_) } }
function AppVersion { try { if ($appExe -and (Test-Path -LiteralPath $appExe)) { return (Get-Item -LiteralPath $appExe).VersionInfo.ProductVersion } } catch {} return '' }
function HealthVersion { try { return (Invoke-RestMethod -Uri $health -TimeoutSec 3).version } catch { return $null } }
function Reopen { if ($appExe -and (Test-Path -LiteralPath $appExe)) { Log 'reopening NexStaff'; Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $appExe + '"') } }
$before = AppVersion
Log ('applying ' + $ver + ' from ' + $exe)
$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$failure = $null
try {
  if ($elevated) { $p = Start-Process -FilePath $exe -ArgumentList '/S' -Wait -PassThru }
  else { $p = Start-Process -FilePath $exe -ArgumentList '/S' -Verb RunAs -Wait -PassThru }
  $code = $p.ExitCode
  Log ('installer exit code ' + $code)
  if ($code -ne 0) { $failure = 'Installer stopped with code ' + $code }
} catch {
  Log ('installer could not start: ' + $_)
  $failure = 'Windows permission was declined'
}
if (-not $failure) {
  Start-Sleep -Seconds 2
  $after = AppVersion
  if ($before -and $after -and $before -eq $after) { $failure = 'Installer finished but the version did not change' }
}
if ($failure) {
  Log ('failed: ' + $failure)
  SetState ('failed: ' + $failure)
  if ($null -eq (HealthVersion)) { Reopen }
  exit 1
}
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) { if ($null -ne (HealthVersion)) { Log 'NexStaff is answering'; exit 0 }; Start-Sleep -Seconds 3 }
Log 'NexStaff did not answer within 90 s'
Reopen
exit 0
`;
}

function defaultSpawnInstaller(exe, ctx = {}) {
  const version = SETUP_RE.exec(path.basename(exe))?.[1] || '';
  const dataDir = ctx.dataDir || path.dirname(path.dirname(exe));
  const script = path.join(dataDir, 'updates', `apply-${version}.ps1`);
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, buildApplyScript({ exe, version, dataDir, appExe: process.execPath, port: process.env.PORT || 8888, oldVersion: ctx.oldVersion }), 'utf8');
  // Detached so it survives the app being closed by the installer; window hidden but the UAC prompt is still shown.
  spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script],
    { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function defaultExtractZip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`], { windowsHide: true });
  if (r.status !== 0) throw new Error('Could not open the zip file.');
}

function findFiles(dir, depth = 0, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 2) findFiles(p, depth + 1, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const SETUP_RE = /^NexStaff-Setup-(\d+\.\d+\.\d+)\.exe$/;

/**
 * deps: { dataDir, getVersion(), isBusy(), broadcast(type, payload), spawnInstaller(exe), publicKeyPem, applyDelayMs }
 * Auth (requireAuth) is mounted by the caller; this router adds the admin-role check.
 */
export function createUpdateRouter(deps) {
  const { dataDir, getVersion, isBusy = () => false, broadcast = () => {}, publicKeyPem = UPDATE_PUBLIC_KEY_PEM, applyDelayMs = 3000 } = deps;
  const spawnInstaller = deps.spawnInstaller || defaultSpawnInstaller;
  const extractZip = deps.extractZip || defaultExtractZip;
  const updDir = path.join(dataDir, 'updates');
  const stateFile = path.join(updDir, 'last-push.json');
  const router = express.Router();
  let inProgress = false;
  let staged = null; // { version, file }

  const readLast = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return null; } };
  const writeLast = (version, state) => {
    fs.mkdirSync(updDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ version, at: new Date().toISOString(), state }));
  };

  // The installer restarts the app, so "applying" can only be closed on the next start: same version as pushed = done
  const finishApplied = () => {
    const last = readLast();
    if (last && last.state === 'applying' && last.version === getVersion()) {
      try { fs.writeFileSync(stateFile, JSON.stringify({ ...last, state: 'done', completedAt: new Date().toISOString() })); } catch { /* best effort */ }
    }
  };
  // An "applying" state that never completed (installer did not run / was blocked) becomes a visible failure
  const markStale = () => {
    const last = readLast();
    if (last && last.state === 'applying' && last.version !== getVersion() && Date.now() - Date.parse(last.at) > STALE_APPLY_MS) {
      try { fs.writeFileSync(stateFile, JSON.stringify({ ...last, state: 'failed: installer did not run', failedAt: new Date().toISOString() })); } catch { /* best effort */ }
    }
  };
  finishApplied();
  markStale();

  router.use((req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    if (!['Administrator', 'Super Administrator'].includes(req.user.role)) return res.status(403).json({ error: 'Administrator role required' });
    next();
  });

  router.get('/status', (req, res) => {
    res.json({ currentVersion: getVersion(), lastPush: readLast(), inProgress });
  });

  router.post('/upload', (req, res) => {
    const version = String(req.query.version || '');
    const sha = String(req.query.sha256 || '').toLowerCase();
    const signature = String(req.query.signature || '');
    if (!VERSION_RE.test(version)) return res.status(400).json({ error: 'A version like 1.2.3 is required.', code: 'bad_version' });
    if (!SHA_RE.test(sha)) return res.status(400).json({ error: 'A sha256 is required.', code: 'bad_sha' });
    if (!verifySignature(sha, signature, publicKeyPem)) return res.status(400).json({ error: 'Signature rejected: this installer was not signed with the NexStaff update key.', code: 'bad_signature' });
    if (req.query.force !== '1' && !isNewerVersion(version, getVersion())) {
      return res.status(409).json({ error: `Version ${version} is not newer than the installed ${getVersion()}.`, code: 'not_newer' });
    }
    if (inProgress || isBusy()) return res.status(409).json({ error: 'NexStaff is busy (payroll or a background job is running). Try again shortly.', code: 'busy' });
    if (Number(req.headers['content-length'] || 0) > MAX_UPLOAD_BYTES) return res.status(413).json({ error: 'File is larger than 200 MB.', code: 'too_large' });

    fs.mkdirSync(updDir, { recursive: true });
    const final = path.join(updDir, installerName(version));
    const part = final + '.part';
    const out = fs.createWriteStream(part);
    let bytes = 0, aborted = false;
    const cleanup = () => { try { fs.rmSync(part, { force: true }); } catch { /* ignore */ } };
    const fail = (status, error, code) => {
      if (aborted) return;
      aborted = true;
      out.destroy();
      cleanup();
      if (!res.headersSent) res.status(status).json({ error, code });
    };
    req.on('data', (c) => {
      bytes += c.length;
      if (bytes > MAX_UPLOAD_BYTES && !aborted) { req.unpipe(out); fail(413, 'File is larger than 200 MB.', 'too_large'); req.resume(); }
    });
    req.on('aborted', () => fail(400, 'Upload interrupted.', 'aborted'));
    out.on('error', (e) => fail(500, `Could not save the file: ${e.message}`, 'write_failed'));
    req.pipe(out);
    out.on('finish', async () => {
      if (aborted) return;
      try {
        const actual = await sha256File(part);
        if (actual !== sha) { cleanup(); return res.status(400).json({ error: 'The file arrived damaged (checksum mismatch).', code: 'bad_checksum' }); }
        fs.rmSync(final, { force: true });
        fs.renameSync(part, final);
        staged = { version, file: final };
        writeLast(version, 'uploaded');
        pruneInstallers(updDir);
        res.json({ ok: true, version, size: bytes, sha256: actual });
      } catch (e) {
        cleanup();
        res.status(500).json({ error: `Verification failed: ${e.message}`, code: 'verify_failed' });
      }
    });
  });

  const startApply = (res) => {
    if (!staged || !fs.existsSync(staged.file)) return res.status(409).json({ error: 'No verified installer is waiting. Upload one first.', code: 'nothing_staged' });
    if (inProgress) return res.status(409).json({ error: 'An update is already being applied.', code: 'busy' });
    if (isBusy()) return res.status(409).json({ error: 'NexStaff is busy (payroll or a background job is running). Try again shortly.', code: 'busy' });
    inProgress = true;
    const { version, file } = staged;
    writeLast(version, 'applying');
    try { broadcast('update:applying', { version, message: `Updating to ${version} — NexStaff will restart in a moment` }); } catch { /* best effort */ }
    const t = setTimeout(() => {
      // Spawn the helper first; it keeps running (and asks for Windows permission) after this app is closed
      try { spawnInstaller(file, { dataDir, oldVersion: getVersion() }); } catch (e) { inProgress = false; writeLast(version, `failed: ${e.message}`); }
    }, applyDelayMs);
    t.unref?.();
    res.json({ ok: true, version, state: 'applying' });
  };

  router.post('/apply', (req, res) => startApply(res));

  // "Try again" after a failed update: re-stage the installer that is still on disk, then apply it
  router.post('/retry', (req, res) => {
    const last = readLast();
    if (!last || !String(last.state).startsWith('failed')) return res.status(409).json({ error: 'There is no failed update to retry.', code: 'nothing_failed' });
    const file = path.join(updDir, installerName(last.version));
    if (!VERSION_RE.test(last.version || '') || !fs.existsSync(file)) return res.status(409).json({ error: 'The update file is no longer on this PC. Choose it again with Update from file.', code: 'file_gone' });
    if (!isNewerVersion(last.version, getVersion()) && last.version !== getVersion()) return res.status(409).json({ error: `Version ${last.version} is not newer than the installed ${getVersion()}.`, code: 'not_newer' });
    staged = { version: last.version, file };
    inProgress = false; // a failed attempt no longer holds the lock
    startApply(res);
  });

  // Update from a local file (Setup exe or release zip) chosen on the server PC. Stages it; /apply installs it.
  router.post('/from-file', async (req, res) => {
    const src = String(req.body?.path || '');
    const allowUnsigned = req.body?.allowUnsigned === true && !isPushRequest(req);
    const bad = (status, error, code) => res.status(status).json({ error, code });
    if (!src || !fs.existsSync(src) || !fs.statSync(src).isFile()) return bad(400, 'That file was not found.', 'no_file');
    if (inProgress || isBusy()) return bad(409, 'NexStaff is busy (payroll or a background job is running). Try again shortly.', 'busy');
    const tmp = path.join(updDir, `extract-${Date.now()}`);
    try {
      fs.mkdirSync(updDir, { recursive: true });
      let exe = src, sigFile = null, manifestFile = null;
      if (/\.zip$/i.test(src)) {
        extractZip(src, tmp);
        const all = findFiles(tmp);
        exe = all.find((f) => SETUP_RE.test(path.basename(f)));
        if (!exe) return bad(400, 'This zip does not contain a NexStaff Setup file.', 'no_setup');
        sigFile = all.find((f) => path.basename(f) === path.basename(exe) + '.sig') || null;
        manifestFile = all.find((f) => path.basename(f) === 'manifest.json') || null;
      } else {
        sigFile = fs.existsSync(src + '.sig') ? src + '.sig' : null;
        const m = path.join(path.dirname(src), 'manifest.json');
        manifestFile = fs.existsSync(m) ? m : null;
      }
      const match = SETUP_RE.exec(path.basename(exe));
      if (!match) return bad(400, 'The file name must look like NexStaff-Setup-1.2.3.exe.', 'bad_name');
      const version = match[1];
      const actual = await sha256File(exe);
      let signature = '';
      try { if (sigFile) signature = fs.readFileSync(sigFile, 'utf8').trim(); } catch { /* none */ }
      let manifest = null;
      try { if (manifestFile) manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { /* ignore */ }
      if (!signature && manifest?.signature && manifest.version === version) signature = String(manifest.signature);
      if (manifest?.sha256 && String(manifest.sha256).toLowerCase() !== actual) return bad(400, 'The file is damaged or has been changed. Do not install it. Get a fresh copy from the developer.', 'bad_checksum');
      let signed = false;
      if (signature) {
        if (!verifySignature(actual, signature, publicKeyPem)) return bad(400, 'This update is not signed by NexStaff, or it was changed after signing. It will not be installed.', 'bad_signature');
        signed = true;
      } else if (!allowUnsigned) {
        return bad(400, 'This file has no signature. Use the full release zip from the developer, or confirm it came directly from the developer.', 'unsigned');
      }
      if (req.body?.force !== true && !isNewerVersion(version, getVersion())) {
        if (version === getVersion()) {
          if (req.body?.reinstall !== true) return bad(409, `Version ${version} is already installed. Reinstall it?`, 'same_version');
        } else return bad(409, `Version ${version} is not newer than the installed ${getVersion()}.`, 'not_newer');
      }
      const final = path.join(updDir, installerName(version));
      if (path.resolve(exe) !== path.resolve(final)) { fs.rmSync(final, { force: true }); fs.copyFileSync(exe, final); }
      staged = { version, file: final };
      writeLast(version, 'uploaded');
      pruneInstallers(updDir);
      res.json({ ok: true, version, signed });
    } catch (e) {
      bad(500, `Could not read the update: ${e.message}`, 'read_failed');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  return router;
}
