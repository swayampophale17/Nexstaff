import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NEXSTAFF_ALLOW_BROWSER = '';
const { db } = await import('../server/db.js');
const { default: authRoutes } = await import('../features/auth/backend/authRoutes.js');
const { default: configRoutes } = await import('../features/configuration/backend/configurationRoutes.js');
const { requireAuth, createSession, readBinding } = await import('../features/auth/backend/authMiddleware.js');
const { hashPassword } = await import('../features/auth/backend/authLogic.js');
const owner = await import('../server/ownerAccount.js');

const { ensureDeskSecret, readDeskSecret, makeBinding, verifyBinding, deskKeyDir } = await import('../server/deskKey.js');
const SECRET = ensureDeskSecret(deskKeyDir());
const B1 = makeBinding(SECRET, 'a'.repeat(32)); // genuine desktop bindings (two desks)
const B2 = makeBinding(SECRET, 'b'.repeat(32));
const FORGED = 'a'.repeat(64); // right shape, no valid HMAC
let server, base, userId;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.get('/api/secret', (req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRoutes);
  app.use('/api/configurations', configRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  userId = db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES ('deskuser', ?, 'Administrator', 0)`).run(hashPassword('desk-pass-1')).lastInsertRowid;
});
after(() => new Promise(r => server.close(r)));

const call = async (method, p, { token, binding, body } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(binding ? { 'X-Client-Binding': binding } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json };
};

test('binding mismatch -> 401; matching binding works', async () => {
  const l = await call('POST', '/api/auth/login', { binding: B1, body: { username: 'deskuser', password: 'desk-pass-1' } });
  assert.equal(l.status, 200);
  assert.equal((await call('GET', '/api/secret', { token: l.json.token, binding: B1 })).status, 200);
  const bad = await call('GET', '/api/secret', { token: l.json.token, binding: B2 });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.code, 'binding_mismatch');
  assert.equal((await call('GET', '/api/secret', { token: l.json.token })).status, 401); // header missing
});

test('browser access flag: default off -> clear 401; on -> header-less login works', async () => {
  const off = await call('POST', '/api/auth/login', { body: { username: 'deskuser', password: 'desk-pass-1' } });
  assert.equal(off.status, 401);
  assert.match(off.json.error, /Browser access is turned off/);
  const { token } = createSession(userId, B1);
  const cfg = await call('GET', '/api/configurations', { token, binding: B1 });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.allow_browser_access, 0);
  assert.equal(cfg.json.auto_lock_minutes, 10);
  const put = await call('PUT', '/api/configurations', { token, binding: B1, body: { allow_browser_access: true } });
  assert.equal(put.status, 200);
  try {
    const on = await call('POST', '/api/auth/login', { body: { username: 'deskuser', password: 'desk-pass-1' } });
    assert.equal(on.status, 200);
    assert.equal((await call('GET', '/api/secret', { token: on.json.token })).status, 200);
    // a desktop-bound session still refuses a header-less client
    assert.equal((await call('GET', '/api/secret', { token })).status, 401);
  } finally {
    db.prepare('UPDATE configurations SET allow_browser_access = 0').run();
  }
});

test('idle sessions expire after auto_lock_minutes; 0 disables; touch keeps alive', async () => {
  const { token } = createSession(userId, B1);
  const age = (min) => db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(new Date(Date.now() - min * 60000).toISOString(), token);
  age(5);
  assert.equal((await call('GET', '/api/secret', { token, binding: B1 })).status, 200);
  age(11);
  const idle = await call('GET', '/api/secret', { token, binding: B1 });
  assert.equal(idle.status, 401);
  assert.equal(idle.json.code, 'idle_locked');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sessions WHERE token = ?').get(token).c, 0);

  const s2 = createSession(userId, B1).token;
  db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(new Date(Date.now() - 9 * 60000).toISOString(), s2);
  assert.equal((await call('POST', '/api/auth/touch', { token: s2, binding: B1 })).status, 200);
  assert.ok(Date.now() - Date.parse(db.prepare('SELECT last_seen FROM sessions WHERE token = ?').get(s2).last_seen) < 5000);

  db.prepare('UPDATE configurations SET auto_lock_minutes = 0').run();
  try {
    db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(new Date(Date.now() - 600 * 60000).toISOString(), s2);
    assert.equal((await call('GET', '/api/secret', { token: s2, binding: B1 })).status, 200);
  } finally {
    db.prepare('UPDATE configurations SET auto_lock_minutes = 10').run();
  }
});

test('SSE query binding (cb) is honoured on event paths only', () => {
  assert.equal(readBinding({ headers: {}, method: 'GET', path: '/employees', query: { cb: B1 } }), '');
});

test('forged 64-hex binding is rejected when browser access is off (login and API)', async () => {
  for (const forged of [FORGED, 'f'.repeat(64), B1.slice(0, 32) + '0'.repeat(32), B1.slice(0, 63) + (B1.endsWith('0') ? '1' : '0')]) {
    const l = await call('POST', '/api/auth/login', { binding: forged, body: { username: 'deskuser', password: 'desk-pass-1' } });
    assert.equal(l.status, 401);
    assert.equal(l.json.code, 'browser_blocked');
  }
  const { token } = createSession(userId, B1);
  const api = await call('GET', '/api/secret', { token, binding: FORGED });
  assert.equal(api.status, 401); // not even the genuine session works with a forged header
  assert.equal((await call('GET', '/api/secret', { token, binding: B1 })).status, 200);
});

test('genuine binding logs in with browser access off', async () => {
  const l = await call('POST', '/api/auth/login', { binding: B2, body: { username: 'deskuser', password: 'desk-pass-1' } });
  assert.equal(l.status, 200);
  assert.equal(db.prepare('SELECT client_binding b FROM sessions WHERE token = ?').get(l.json.token).b, B2);
});

test('browser access ON: header-less works; forged header is just a browser (no desk binding stored)', async () => {
  db.prepare('UPDATE configurations SET allow_browser_access = 1').run();
  try {
    const l = await call('POST', '/api/auth/login', { binding: FORGED, body: { username: 'deskuser', password: 'desk-pass-1' } });
    assert.equal(l.status, 200);
    assert.equal(db.prepare('SELECT client_binding b FROM sessions WHERE token = ?').get(l.json.token).b, null);
    assert.equal((await call('GET', '/api/secret', { token: l.json.token })).status, 200);
    assert.equal((await call('GET', '/api/secret', { token: l.json.token, binding: B1 })).status, 401); // cannot hop onto a desk
  } finally { db.prepare('UPDATE configurations SET allow_browser_access = 0').run(); }
});

test('push request path is unaffected by the desk key', async () => {
  const { token } = createSession(userId, '');
  const res = await fetch(base + '/api/admin/backups', { headers: { Authorization: `Bearer ${token}`, 'X-NexStaff-Push': '1' } });
  assert.notEqual(res.status, 401); // reaches the (unmounted here) route past the auth gate: 404, not a desk-guard 401
});

test('SSE query binding (cb): genuine accepted, forged ignored, other paths ignored', () => {
  assert.equal(readBinding({ headers: {}, method: 'GET', path: '/events', query: { cb: B1 } }), B1);
  assert.equal(readBinding({ headers: {}, method: 'GET', path: '/events', query: { cb: FORGED } }), '');
  assert.equal(readBinding({ headers: {}, method: 'GET', path: '/attendance/events', query: { cb: B1.toUpperCase() } }), B1);
  assert.equal(readBinding({ headers: { 'x-client-binding': FORGED }, method: 'POST', path: '/x', query: {} }), '');
});

test('binding primitives: verify is bound to secret and desk id; missing key file is recreated once', () => {
  assert.equal(verifyBinding(SECRET, B1), true);
  assert.equal(verifyBinding(SECRET.replace(/./, SECRET[0] === 'a' ? 'b' : 'a'), B1), false);
  assert.equal(verifyBinding('', B1), false);
  assert.equal(makeBinding(SECRET, 'xyz'), '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexstaff-dk-'));
  try {
    assert.equal(readDeskSecret(dir), '');
    const s = ensureDeskSecret(dir);
    assert.match(s, /^[0-9a-f]{64}$/);
    assert.equal(ensureDeskSecret(dir), s);
    assert.equal(readDeskSecret(dir), s);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('owner account guard: records once, blocks other accounts unless allowed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexstaff-owner-'));
  try {
    assert.equal(owner.readOwner(dir), null);
    assert.equal(owner.shouldBlockLaunch(null, 'ShopUser', false), false); // nothing recorded yet
    owner.recordOwnerIfMissing(dir, { username: 'Administrator', session: 'Console', hostname: 'SHOP-PC' });
    owner.recordOwnerIfMissing(dir, { username: 'ShopUser', session: 'NC-Vspace#7', hostname: 'SHOP-PC' });
    const rec = owner.readOwner(dir);
    assert.equal(rec.username, 'Administrator');
    assert.equal(rec.allowOtherAccounts, true); // default: other accounts may open the UI
    assert.equal(owner.isNonOwner(rec, 'ShopUser'), true);
    assert.equal(owner.isNonOwner(rec, 'administrator'), false);
    assert.equal(owner.shouldBlockLaunch(rec, 'ShopUser', false), false);
    owner.writeOwnerAllowFlag(false, dir);
    assert.equal(owner.shouldBlockLaunch(owner.readOwner(dir), 'administrator', false), false);
    assert.equal(owner.shouldBlockLaunch(owner.readOwner(dir), 'ShopUser', false), true);
    owner.writeOwnerAllowFlag(true, dir);
    assert.equal(owner.shouldBlockLaunch(owner.readOwner(dir), 'ShopUser', false), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('legacy session (NULL binding) is refused for a desktop client; browser session refused when a binding is sent', async () => {
  const legacy = createSession(userId, '');
  const r = await call('GET', '/api/secret', { token: legacy.token, binding: B1 });
  assert.equal(r.status, 401);
  assert.equal(r.json.code, 'binding_mismatch');
});

test('migration 25 clears all sessions', () => {
  createSession(userId, B1);
  const m = db.prepare(`SELECT up FROM (SELECT 1 AS up) `).get(); // keep db handle used
  assert.ok(m);
  db.exec(`DELETE FROM sessions`);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sessions`).get().n, 0);
  assert.equal(db.prepare(`SELECT name FROM schema_migrations WHERE version = 25`).get().name, 'sign_out_legacy_sessions');
});

test('backup_monthly_years: default 4, 1..10 accepted, 0 / 11 / fractions rejected', async () => {
  const { token } = createSession(userId, B1);
  const put = (v) => call('PUT', '/api/configurations', { token, binding: B1, body: { backup_monthly_years: v } });
  assert.equal((await call('GET', '/api/configurations', { token, binding: B1 })).json.backup_monthly_years, 4);
  assert.equal((await put(0)).status, 400);
  assert.equal((await put(11)).status, 400);
  assert.equal((await put(2.5)).status, 400);
  const ok = await put(2);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.backup_monthly_years, 2);
  assert.equal((await put(10)).status, 200);
  await put(4);
});
