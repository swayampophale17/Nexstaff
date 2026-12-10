import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { default: authRoutes } = await import('../features/auth/backend/authRoutes.js');
const { requireAuth } = await import('../features/auth/backend/authMiddleware.js');

let server, base;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', requireAuth);
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/secret', (req, res) => res.json({ secret: true }));
  app.use('/api/auth', authRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => server.close(r)));

const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json };
};
const login = (username, password) => call('POST', '/api/auth/login', { body: { username, password } });

test('public routes need no token; protected routes return 401 without/with bad token', async () => {
  assert.equal((await call('GET', '/api/health')).status, 200);
  assert.equal((await call('GET', '/api/secret')).status, 401);
  assert.equal((await call('GET', '/api/secret', { token: 'bogus' })).status, 401);
});

test('login validation and bad credentials', async () => {
  assert.equal((await login('', 'x')).status, 400);
  assert.equal((await login('admin', '')).status, 400);
  assert.equal((await login('admin', 'wrong-password')).status, 401);
  assert.equal((await login('nobody', 'whatever1')).status, 401);
});

test('default admin must change password: 403 on other routes until changed', async () => {
  const r = await login('Admin', 'admin123'); // case-insensitive username
  assert.equal(r.status, 200);
  assert.equal(r.json.user.mustChangePassword, true);
  const token = r.json.token;

  assert.equal((await call('GET', '/api/auth/me', { token })).status, 200);
  const blocked = await call('GET', '/api/secret', { token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error, 'Password change required');

  assert.equal((await call('POST', '/api/auth/change-password', { token, body: { currentPassword: 'admin123', newPassword: 'short' } })).status, 400);
  assert.equal((await call('POST', '/api/auth/change-password', { token, body: { currentPassword: 'nope', newPassword: 'newpass-123' } })).status, 401);

  const ch = await call('POST', '/api/auth/change-password', { token, body: { currentPassword: 'admin123', newPassword: 'newpass-123' } });
  assert.equal(ch.status, 200);
  assert.equal((await call('GET', '/api/secret', { token })).status, 200);

  assert.equal((await login('admin', 'admin123')).status, 401);
  assert.equal((await login('admin', 'newpass-123')).status, 200);
});

test('logout invalidates the session', async () => {
  const { json } = await login('admin', 'newpass-123');
  const token = json.token;
  assert.equal((await call('GET', '/api/secret', { token })).status, 200);
  assert.equal((await call('POST', '/api/auth/logout', { token })).status, 200);
  assert.equal((await call('GET', '/api/secret', { token })).status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sessions WHERE token = ?').get(token).c, 0);
});

test('expired session is rejected', async () => {
  const { json } = await login('admin', 'newpass-123');
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(new Date(Date.now() - 1000).toISOString(), json.token);
  assert.equal((await call('GET', '/api/secret', { token: json.token })).status, 401);
});

test('5 failed logins throttle the account with 429 (even for the right password)', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('admin', `bad-${i}`)).status, 401);
  assert.equal((await login('admin', 'bad-again')).status, 429);
  assert.equal((await login('admin', 'newpass-123')).status, 429);
  assert.equal((await login('someoneelse', 'x')).status, 401);
});

test('env admin sync: creates user, resets changed password, login ok, change-password 409, unset = no change', async () => {
  const { syncAdminFromEnv } = await import('../server/db.js');
  const { hashPassword } = await import('../features/auth/backend/authLogic.js');
  const saved = { u: process.env.ADMIN_USERNAME, p: process.env.ADMIN_PASSWORD };
  const row = n => db.prepare('SELECT * FROM users WHERE LOWER(username) = ?').get(n);
  try {
    // unset -> no change
    process.env.ADMIN_USERNAME = ''; process.env.ADMIN_PASSWORD = '';
    assert.equal(syncAdminFromEnv(), false);
    assert.equal(row('envadmin'), undefined);

    // creates user
    process.env.ADMIN_USERNAME = 'EnvAdmin'; process.env.ADMIN_PASSWORD = 'env-secret-1';
    assert.equal(syncAdminFromEnv(), true);
    const u = row('envadmin');
    assert.equal(u.role, 'Super Administrator');
    assert.equal(u.must_change_password, 0);

    // resets a changed password and drops sessions
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hashPassword('other-pass-9'), u.id);
    const l1 = await login('envadmin', 'other-pass-9');
    assert.equal(l1.status, 200);
    syncAdminFromEnv();
    assert.equal((await call('GET', '/api/secret', { token: l1.json.token })).status, 401);
    assert.equal((await login('envadmin', 'other-pass-9')).status, 401);

    // login works, no forced change
    const l2 = await login('envadmin', 'env-secret-1');
    assert.equal(l2.status, 200);
    assert.equal(l2.json.user.mustChangePassword, false);

    // change-password blocked
    const r = await call('POST', '/api/auth/change-password', { token: l2.json.token, body: { currentPassword: 'env-secret-1', newPassword: 'brand-new-pass' } });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /\.env/);

    // unset again -> not blocked, hash untouched
    process.env.ADMIN_USERNAME = ''; process.env.ADMIN_PASSWORD = '';
    const before = row('envadmin').password_hash;
    syncAdminFromEnv();
    assert.equal(row('envadmin').password_hash, before);
  } finally {
    process.env.ADMIN_USERNAME = saved.u ?? ''; process.env.ADMIN_PASSWORD = saved.p ?? '';
  }
});
