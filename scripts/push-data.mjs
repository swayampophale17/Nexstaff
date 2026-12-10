// Send the laptop's data to the shop PC over the LAN, then re-apply punches the shop PC collected meanwhile.
// Usage: npm run push-data -- <ip> [--port 8888] [--file <backup>] [--replay-since "YYYY-MM-DD HH:mm"] [--sn <machine SN>] [--db <laptop sqlite>]
//   Credentials: NEXSTAFF_ADMIN_USER / NEXSTAFF_ADMIN_PASS (else prompted). Encrypted backups: NEXSTAFF_BACKUP_PASSWORD.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { readPointer, defaultDataDir, DB_FILE } from '../server/dataLocation.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const ip = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const port = Number(opt('--port', 8888));
const replaySince = opt('--replay-since', null);
const die = (m) => { console.error('\nERROR: ' + m); process.exit(1); };
const step = (n, m) => console.log(`\n[${n}] ${m}`);

if (!ip) die('Usage: npm run push-data -- <server-ip> [--port 8888] [--file <backup>] [--replay-since "YYYY-MM-DD HH:mm"]');
if (replaySince && !/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(replaySince)) die('--replay-since must look like "2026-11-09 08:00".');

function request(method, urlPath, { headers = {}, body, stream, onProgress, timeout = 30000, push = true } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...(push ? { 'X-NexStaff-Push': '1' } : {}), ...headers };
    const req = http.request({ host: ip, port, path: urlPath, method, headers: h, timeout }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (stream) {
      let sent = 0;
      stream.on('data', (c) => { sent += c.length; onProgress?.(sent); });
      stream.pipe(req);
    } else req.end(body);
  });
}
const explain = (e) => (['ECONNREFUSED', 'EHOSTUNREACH', 'ETIMEDOUT', 'ENETUNREACH', 'ENOTFOUND'].includes(e.code)
  ? `Cannot reach NexStaff at ${ip}:${port}. Check the IP address, that the server PC is on, NexStaff is running and both PCs are on the same network.`
  : `Network error: ${e.message}`);
const call = async (...a) => { try { return await request(...a); } catch (e) { return die(explain(e)); } };

function ask(q, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
    rl.question(q, (a) => { rl.close(); if (hidden) console.log(''); resolve(a); });
  });
}

async function login(user, pass) {
  const r = await call('POST', '/api/auth/login', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
  if (r.status === 429) die('Too many wrong passwords. Wait 15 minutes and try again.');
  if (r.status === 200 && r.json?.token) return { Authorization: `Bearer ${r.json.token}` };
  if (r.status === 401 && r.json?.code === 'browser_blocked') die('This server does not accept pushes yet. Update it manually once (see docs/UPDATE-GUIDE.md).');
  return null;
}

function localDbFile() {
  const over = opt('--db', process.env.NEXSTAFF_DB_PATH);
  if (over) return path.resolve(over);
  const cands = [];
  const ptr = readPointer();
  if (ptr) cands.push(path.join(ptr, DB_FILE));
  cands.push(path.join(defaultDataDir(), DB_FILE), path.join(root, 'database', DB_FILE));
  return cands.find((c) => fs.existsSync(c)) || die(`Could not find the laptop database. Looked in: ${cands.join(' ; ')}. Use --db <file>.`);
}

const sha256File = (f) => new Promise((res, rej) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(f).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});

// ---- 1. the file to send
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nexstaff-push-data-'));
let file = opt('--file', null);
step(1, 'Preparing the data to send');
if (file) {
  file = path.resolve(file);
  if (!fs.existsSync(file)) die(`File not found: ${file}`);
  console.log(`Using the backup file you gave: ${file}`);
} else {
  const src = localDbFile();
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const snap = path.join(scratch, `laptop_${stamp}.sqlite`);
  console.log(`Copying the laptop database (${src}) safely...`);
  const d = new Database(src, { readonly: true, fileMustExist: true });
  try { await d.backup(snap); } finally { d.close(); }
  const chk = new Database(snap, { readonly: true });
  try {
    const r = chk.pragma('quick_check', { simple: true });
    if (r !== 'ok') die(`The laptop database copy failed its integrity check: ${r}`);
  } finally { chk.close(); }
  file = `${snap}.gz`;
  await pipeline(fs.createReadStream(snap), zlib.createGzip({ level: 6 }), fs.createWriteStream(file));
  fs.rmSync(snap, { force: true });
  console.log(`Ready: ${path.basename(file)}`);
}
const size = fs.statSync(file).size;
const sha = await sha256File(file);
console.log(`${(size / 1048576).toFixed(1)} MB, sha256 ${sha.slice(0, 12)}...`);

// ---- 2. connect
step(2, `Connecting to ${ip}:${port}`);
const health = await call('GET', '/api/health', { push: false });
if (health.status !== 200) die('The server answered, but not like NexStaff. Check the IP address and port.');
console.log(`Shop PC is running NexStaff ${health.json?.version || '?'}.`);
const user = process.env.NEXSTAFF_ADMIN_USER || await ask('Shop PC admin username: ');
let pass = process.env.NEXSTAFF_ADMIN_PASS || await ask('Shop PC admin password: ', true);
let auth = await login(user, pass);
if (!auth) die('Wrong username or password, or this account is not an administrator.');
console.log('Signed in.');

const exportPunches = async (label) => {
  const r = await call('GET', `/api/admin/punches/export?since=${encodeURIComponent(replaySince)}`, { headers: auth, timeout: 120000 });
  if (r.status !== 200) die(`Could not read punches from the shop PC (${r.status}): ${r.json?.error || ''}. Is it running 1.1.4 or newer?`);
  console.log(`${label}: ${r.json.count} punch(es) since ${r.json.since}.`);
  return r.json;
};

// ---- 3. save the shop PC's recent punches BEFORE they are overwritten
let before = null;
if (replaySince) {
  step(3, `Saving the shop PC's punches since ${replaySince}`);
  before = await exportPunches('Shop PC before restore');
  const f = path.join(scratch, 'shop-punches-before.json');
  fs.writeFileSync(f, JSON.stringify(before));
  console.log(`Saved a copy: ${f}`);
} else {
  step(3, 'No --replay-since given: punches the shop PC collected since your last copy will be lost.');
}

// ---- 4. upload
step(4, 'Uploading');
let lastPct = -1;
const up = await call('POST', `/api/admin/backups/upload?name=${encodeURIComponent(path.basename(file))}`, {
  headers: { ...auth, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
  stream: fs.createReadStream(file), timeout: 10 * 60 * 1000,
  onProgress: (n) => { const p = Math.floor((n / size) * 100); if (p !== lastPct) { lastPct = p; process.stdout.write(`\rUploading ${p}%`); } }
});
console.log('');
if (up.status !== 200) die(`Upload rejected (${up.status}): ${up.json?.error || up.text.slice(0, 200)}`);
if (up.json.sha256 !== sha) die('The server reported a different checksum. Not restoring.');
console.log(`Upload verified by the server (${up.json.fileName}).`);

// ---- 5. restore
step(5, 'Restoring on the shop PC (a safety copy of its current data is made first)');
const rs = await call('POST', '/api/restore', {
  headers: { ...auth, 'Content-Type': 'application/json' }, timeout: 10 * 60 * 1000,
  body: JSON.stringify({ fileName: up.json.fileName, ...(process.env.NEXSTAFF_BACKUP_PASSWORD ? { password: process.env.NEXSTAFF_BACKUP_PASSWORD } : {}) })
});
if (rs.status !== 200) die(`Restore failed (${rs.status}): ${rs.json?.error || rs.text.slice(0, 200)}. The shop PC data was not changed.`);
console.log(`Restored. Integrity check: ${rs.json.integrityCheck}. Safety copy on the shop PC: ${rs.json.safetyBackupCreated}`);

// ---- 6. wait for health, sign in again (the restored data has its own sessions and possibly other passwords)
step(6, 'Waiting for the shop PC to be ready');
const deadline = Date.now() + 2 * 60 * 1000;
for (;;) {
  try {
    const h = await request('GET', '/api/health', { push: false });
    if (h.status === 200) break;
  } catch { /* still restarting */ }
  if (Date.now() > deadline) die('The shop PC did not answer within 2 minutes after the restore. Check it.');
  await new Promise((r) => setTimeout(r, 2000));
  process.stdout.write('.');
}
console.log('\nReady.');
auth = await login(user, pass);
if (!auth) {
  console.log('The restored data has different sign-in details. Enter the laptop (restored) admin login.');
  const u2 = await ask('Admin username: ');
  pass = await ask('Admin password: ', true);
  auth = await login(u2, pass);
  if (!auth) die('Could not sign in after the restore. The data IS restored; only the punch replay did not run.');
}

// ---- 7. replay
if (!replaySince) {
  console.log('\nDone. Laptop data is now on the shop PC.');
  process.exit(0);
}
step(7, 'Re-applying punches the shop PC collected since the laptop copy');
const after = await exportPunches('Shop PC after restore');
const key = (p) => `${String(p.employeeCode).toUpperCase()}|${p.timestamp}`;
const have = new Set(after.punches.map(key));
const missing = before.punches.filter((p) => !have.has(key(p)));
console.log(`${before.count - missing.length} already present, ${missing.length} to replay.`);
if (missing.length) {
  const sn = opt('--sn', before.sn || after.sn);
  if (!sn) die('Cannot tell which machine these punches came from. Run again with --sn <machine serial number>. The data IS restored.');
  const VERIFY = { fingerprint: 1, password: 0, card: 2, face: 15, palm: 25 };
  const line = (p) => [p.pin || p.employeeCode, p.timestamp, p.direction === 'OUT' ? 1 : 0, VERIFY[p.verifyMethod] ?? 0, 0, 0].join('\t');
  let sent = 0;
  for (let i = 0; i < missing.length; i += 150) {
    const chunk = missing.slice(i, i + 150);
    const r = await call('POST', `/iclock/cdata?SN=${encodeURIComponent(sn)}&table=ATTLOG`, { push: false, headers: { 'Content-Type': 'text/plain' }, body: chunk.map(line).join('\n') + '\n', timeout: 120000 });
    if (r.status !== 200) die(`The shop PC refused a batch of punches (${r.status}). ${sent} of ${missing.length} were replayed; run the command again with the same --replay-since to retry the rest.`);
    sent += chunk.length;
    process.stdout.write(`\rReplayed ${sent}/${missing.length}`);
  }
  console.log('');
  await new Promise((r) => setTimeout(r, 1500));
}
const final = await exportPunches('Shop PC after replay');
console.log(`\nSummary (punches since ${replaySince}): before ${before.count}, after restore ${after.count}, replayed ${missing.length}, final ${final.count}.`);
if (final.count < before.count) console.log(`WARNING: fewer punches than before. Some may not match an employee in the laptop data (see Attendance, unmatched punches). Saved copy: ${scratch}`);
process.exit(0);
