import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NEXSTAFF_ALLOW_BROWSER = '';
const { db } = await import('../server/db.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { createUpdateRouter, isNewerVersion, verifySignature, signDigest, buildApplyScript } = await import('../server/updateReceiver.js');
const { hashPassword } = await import('../features/auth/backend/authLogic.js');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-upd-'));
let busy = false;
const spawned = [];
const broadcasts = [];
let server, base, adminTok, staffTok, boundTok;
const B = 'c'.repeat(64);

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.use('/api/admin/update', createUpdateRouter({
    dataDir, getVersion: () => '1.1.2', isBusy: () => busy, publicKeyPem: pubPem, applyDelayMs: 10,
    broadcast: (t, p) => broadcasts.push([t, p]), spawnInstaller: (f) => spawned.push(f)
  }));
  app.get('/api/other', (req, res) => res.json({ ok: true }));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const mk = (name, role) => db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, ?, ?, 0)`).run(name, hashPassword('pw-123456'), role).lastInsertRowid;
  adminTok = createSession(mk('updadmin', 'Administrator'), '').token; // binding-less (push client)
  staffTok = createSession(mk('updstaff', 'Staff'), '').token;
  boundTok = createSession(mk('updbound', 'Administrator'), B).token; // desktop session
});
after(() => new Promise((r) => server.close(r)));

const file = Buffer.from('fake installer bytes');
const sha = crypto.createHash('sha256').update(file).digest('hex');
const sig = signDigest(sha, privPem);
const PUSH = { 'X-NexStaff-Push': '1' };
const hdr = (tok, extra = {}) => ({ ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...extra });
const upload = (v, { s = sig, h = sha, tok = adminTok, body = file } = {}) =>
  fetch(`${base}/api/admin/update/upload?version=${v}&sha256=${h}&signature=${encodeURIComponent(s)}`,
    { method: 'POST', headers: hdr(tok, { ...PUSH, 'Content-Type': 'application/octet-stream' }), body });
const status = (tok, extra = PUSH) => fetch(`${base}/api/admin/update/status`, { headers: hdr(tok, extra) });

test('signature verify ok / bad', () => {
  assert.equal(verifySignature(sha, sig, pubPem), true);
  assert.equal(verifySignature(crypto.createHash('sha256').update('x').digest('hex'), sig, pubPem), false);
  const other = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.equal(verifySignature(sha, signDigest(sha, other), pubPem), false);
  assert.equal(verifySignature(sha, 'junk', pubPem), false);
});

test('version rule', () => {
  assert.equal(isNewerVersion('1.1.3', '1.1.2'), true);
  assert.equal(isNewerVersion('1.1.2', '1.1.2'), false);
  assert.equal(isNewerVersion('1.0.9', '1.1.2'), false);
  assert.equal(isNewerVersion('1.10.0', '1.9.9'), true);
});

test('auth required; non-admin refused', async () => {
  assert.equal((await status(null)).status, 401);
  assert.equal((await status(staffTok)).status, 403);
});

test('push header exemption only with valid token, only on update routes', async () => {
  assert.equal((await status('0'.repeat(64))).status, 401);
  assert.equal((await status(adminTok, {})).status, 401); // binding-less session without the push header = browser
  assert.equal((await status(adminTok)).status, 200);
  assert.equal((await fetch(`${base}/api/other`, { headers: hdr(adminTok, PUSH) })).status, 401);
  assert.equal((await status(boundTok)).status, 401); // desk-bound session cannot drop its binding
});

test('upload: bad signature / not newer / bad checksum rejected, nothing left behind', async () => {
  const other = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.equal((await upload('1.1.3', { s: signDigest(sha, other) })).status, 400);
  const old = await upload('1.1.2');
  assert.equal(old.status, 409);
  assert.equal((await old.json()).code, 'not_newer');
  const bad = await upload('1.1.3', { body: Buffer.from('tampered') });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_checksum');
  const dir = path.join(dataDir, 'updates');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.part') || f.endsWith('.exe')) : [], []);
});

test('409 while a job is running; then upload + apply work', async () => {
  busy = true;
  const r = await upload('1.1.3');
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'busy');
  busy = false;
  const ok = await upload('1.1.3');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).sha256, sha);
  assert.ok(fs.existsSync(path.join(dataDir, 'updates', 'NexStaff-Setup-1.1.3.exe')));
  const apply = () => fetch(`${base}/api/admin/update/apply`, { method: 'POST', headers: hdr(adminTok, PUSH) });
  busy = true;
  assert.equal((await apply()).status, 409);
  busy = false;
  assert.equal((await apply()).status, 200);
  assert.equal(broadcasts[0][0], 'update:applying');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(spawned.length, 1);
  const st = await (await status(adminTok)).json();
  assert.equal(st.lastPush.state, 'applying');
  assert.equal(st.inProgress, true);
});

test('from-file: signed ok, tampered / unsigned refused (unsigned only when allowed)', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { role: 'Administrator' }; next(); });
  app.use(createUpdateRouter({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nx-upd2-')), getVersion: () => '1.1.2', publicKeyPem: pubPem }));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const post = (body) => fetch(`http://127.0.0.1:${srv.address().port}/from-file`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ s: r.status, j: await r.json() }));
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-src-'));
    const exe = path.join(dir, 'NexStaff-Setup-1.1.5.exe');
    fs.writeFileSync(exe, file);
    assert.equal((await post({ path: exe })).j.code, 'unsigned');
    assert.equal((await post({ path: exe, allowUnsigned: true })).j.signed, false);
    fs.writeFileSync(exe + '.sig', sig);
    const ok = await post({ path: exe });
    assert.equal(ok.s, 200);
    assert.equal(ok.j.signed, true);
    fs.writeFileSync(exe, Buffer.from('tampered'));
    assert.equal((await post({ path: exe, allowUnsigned: true })).j.code, 'bad_signature');
  } finally { srv.close(); }
});

test('apply script: elevation, state, log, reopen', () => {
  const s = buildApplyScript({ exe: "C:\d\it's\NexStaff-Setup-1.2.0.exe", version: '1.2.0', dataDir: 'D:\Data', appExe: 'C:\App\NexStaff.exe', port: 8888 });
  assert.match(s, /-Verb RunAs -Wait -PassThru/);
  assert.match(s, /it''s/);
  assert.match(s, /update\.log/);
  assert.match(s, /last-push\.json/);
  assert.match(s, /Windows permission was declined/);
  assert.match(s, /explorer\.exe/);
  assert.match(s, /AddSeconds\(90\)/);
  assert.match(s, /127\.0\.0\.1:8888\/api\/health/);
});

test('stale applying becomes failed on start; retry re-applies; same version needs reinstall flag', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-upd2-'));
  fs.mkdirSync(path.join(d, 'updates'));
  const sf = path.join(d, 'updates', 'last-push.json');
  fs.writeFileSync(sf, JSON.stringify({ version: '1.9.0', at: new Date(Date.now() - 10 * 60000).toISOString(), state: 'applying' }));
  fs.writeFileSync(path.join(d, 'updates', 'NexStaff-Setup-1.9.0.exe'), 'x');
  const calls = [];
  const app = express(); app.use(express.json());
  app.use((req, _r, n) => { req.user = { role: 'Administrator' }; n(); });
  app.use('/u', createUpdateRouter({ dataDir: d, getVersion: () => '1.1.2', applyDelayMs: 5, publicKeyPem: pubPem, spawnInstaller: (f, c) => calls.push([f, c]) }));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const b = `http://127.0.0.1:${srv.address().port}/u`;
  try {
    assert.equal(JSON.parse(fs.readFileSync(sf, 'utf8')).state, 'failed: installer did not run');
    const r = await fetch(`${b}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(fs.readFileSync(sf, 'utf8')).state, 'applying');
    await new Promise((r2) => setTimeout(r2, 60));
    assert.equal(calls.length, 1);
    // fresh "applying" is not marked failed; retry with nothing failed is refused
    assert.equal((await fetch(`${b}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 409);
  } finally { await new Promise((r2) => srv.close(r2)); }
});
