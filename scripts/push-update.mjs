// Push a signed installer to the shop server over the LAN.
// Usage: npm run push-update -- <ip> [--port 8888] [--file release/NexStaff/NexStaff-Setup-<ver>.exe]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const ip = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const port = Number(opt('--port', 8888));
const die = (m) => { console.error('\nERROR: ' + m); process.exit(1); };

if (!ip) die('Usage: npm run push-update -- <server-ip> [--port 8888] [--file <Setup.exe>]');

function findDefaultFile() {
  const dir = path.join(root, 'release', 'NexStaff');
  const f = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^NexStaff-Setup-.*\.exe$/.test(x)) : [];
  if (!f.length) die('No installer found in release/NexStaff. Run "npm run release -- <version>" first, or pass --file.');
  return path.join(dir, f.sort().pop());
}
const file = path.resolve(opt('--file', findDefaultFile()));
if (!fs.existsSync(file)) die(`File not found: ${file}`);
const version = /NexStaff-Setup-(\d+\.\d+\.\d+)\.exe$/.exec(path.basename(file))?.[1];
if (!version) die('The file name must look like NexStaff-Setup-1.2.3.exe');
const sigFile = file + '.sig';
if (!fs.existsSync(sigFile)) die(`No signature file (${path.basename(sigFile)}). Run "npm run update-keys" once, then rebuild with "npm run release".`);
const signature = fs.readFileSync(sigFile, 'utf8').trim();

function request(method, urlPath, { headers = {}, body, stream, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: ip, port, path: urlPath, method, headers: { 'X-NexStaff-Push': '1', ...headers }, timeout: 30000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not json */ }
        resolve({ status: res.statusCode, json });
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
  ? `Cannot reach NexStaff at ${ip}:${port}. Check the IP address, that the server PC is on, NexStaff is running and both PCs are on the same network (and the firewall allows port ${port}).`
  : `Network error: ${e.message}`);
const call = async (...a) => { try { return await request(...a); } catch (e) { return die(explain(e)); } };

function ask(q, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
    rl.question(q, (a) => { rl.close(); if (hidden) console.log(''); resolve(a); });
  });
}

const sha256 = await new Promise((res, rej) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
const size = fs.statSync(file).size;
console.log(`Pushing NexStaff ${version} (${(size / 1048576).toFixed(1)} MB) to ${ip}:${port}`);

const health = await call('GET', '/api/health');
if (health.status !== 200) die('The server answered, but not like NexStaff. Check the IP address and port.');
const oldVersion = health.json?.version;

const user = process.env.NEXSTAFF_ADMIN_USER || await ask('Admin username: ');
const pass = process.env.NEXSTAFF_ADMIN_PASS || await ask('Admin password: ', true);
const login = await call('POST', '/api/auth/login', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
if (login.status === 429) die('Too many wrong passwords. Wait 15 minutes and try again.');
if (login.status === 401) die(login.json?.code === 'browser_blocked' ? 'This server does not accept push updates yet. Update it manually once (see HOW TO UPDATE).' : 'Wrong username or password.');
if (login.status !== 200 || !login.json?.token) die(`Login failed (${login.status}): ${login.json?.error || 'unknown error'}`);
const auth = { Authorization: `Bearer ${login.json.token}` };

const st = await call('GET', '/api/admin/update/status', { headers: auth });
if (st.status === 403) die('This account is not an administrator.');
if (st.status !== 200) die(`Could not read update status (${st.status}): ${st.json?.error || ''}`);
console.log(`Server is running ${st.json.currentVersion}.`);

const q = new URLSearchParams({ version, sha256, signature });
if (args.includes('--force')) q.set('force', '1');
let lastPct = -1;
const up = await call('POST', `/api/admin/update/upload?${q}`, {
  headers: { ...auth, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
  stream: fs.createReadStream(file),
  onProgress: (n) => { const p = Math.floor((n / size) * 100); if (p !== lastPct) { lastPct = p; process.stdout.write(`\rUploading ${p}%`); } }
});
console.log('');
if (up.status !== 200) {
  const code = up.json?.code;
  if (code === 'bad_signature') die('The server rejected the signature. The installer was not signed with the key this server trusts.');
  if (code === 'not_newer') die(`${up.json.error} (use --force to override)`);
  die(`Upload rejected (${up.status}): ${up.json?.error || 'unknown error'}`);
}
if (up.json.sha256 !== sha256) die('The server reported a different checksum. Not applying.');
console.log('Upload verified by the server.');

const ap = await call('POST', '/api/admin/update/apply', { headers: auth });
if (ap.status !== 200) die(`Could not start the update (${ap.status}): ${ap.json?.error || ''}`);
console.log('Update started. Waiting for the new version...');

const deadline = Date.now() + 3 * 60 * 1000;
let sawDown = false;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 3000));
  try {
    const h = await request('GET', '/api/health');
    if (h.status === 200 && h.json?.version === version) {
      console.log(`\nUpdated to ${version}${oldVersion ? ` (was ${oldVersion})` : ''}`);
      process.exit(0);
    }
  } catch { sawDown = true; }
  process.stdout.write('.');
}
die(sawDown ? `NexStaff went down but did not come back as ${version} within 3 minutes. Check the server PC.` : 'The server still reports the old version after 3 minutes. Check the server PC.');
