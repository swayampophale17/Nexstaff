// Plan-based feature gating (server) + first-run onboarding (activation -> create admin -> login).
import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NEXSTAFF_ALLOW_BROWSER = '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-gate-'));
process.env.NEXSTAFF_LICENSE_MARKER = path.join(tmp, 'marker.json');
process.env.NEXSTAFF_PROGRAMDATA = path.join(tmp, 'pd'); // owner-account.json lands here, never in the real %PROGRAMDATA%
delete process.env.NEXSTAFF_LICENSE_DEV;

const { db } = await import('../server/db.js');
const L = await import('../server/licenseLogic.js');
const F = await import('../server/licenseFeatures.js');
const { license, licenseLockGate } = await import('../server/licenseService.js');
const { featureGate, featureForRequest } = await import('../server/featureGate.js');
const { requireAuth, createSession } = await import('../features/auth/backend/authMiddleware.js');
const { default: authRoutes } = await import('../features/auth/backend/authRoutes.js');
const { default: licenseRoutes } = await import('../server/licenseRoutes.js');
const { default: employeeRoutes } = await import('../features/employees/backend/employeeRoutes.js');
const { default: payrollRoutes } = await import('../features/payroll/backend/payrollRoutes.js');
const { default: loanRoutes } = await import('../features/loans/backend/loanRoutes.js');
const { default: configurationRoutes } = await import('../features/configuration/backend/configurationRoutes.js');
const { default: attendanceRoutes } = await import('../features/attendance/backend/attendanceRoutes.js');
const { default: systemRoutes } = await import('../features/settings/backend/systemRoutes.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { hashPassword } = await import('../features/auth/backend/authLogic.js');
const owner = await import('../server/ownerAccount.js');
const { ensureDeskSecret, deskKeyDir, makeBinding } = await import('../server/deskKey.js');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const CODE = L.computeMachineCode('guid-gate', '1234-ABCD');
const NOW = new Date(2026, 5, 1, 10, 0, 0).getTime();
license.d.now = () => NOW;
license.d.publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
license.d.machineCode = CODE;
const BIND = makeBinding(ensureDeskSecret(deskKeyDir()), 'e'.repeat(32));

const issue = (o = {}) => JSON.stringify(L.issueLicense({ customerName: 'Gate Shop', machineCode: CODE, plan: 'Standard', expiresAt: '2027-06-01', issuedAt: '2026-06-01', ...o }, privPem).file);
const reset = () => { db.prepare(`DELETE FROM app_state WHERE key LIKE 'license_%'`).run(); fs.rmSync(process.env.NEXSTAFF_LICENSE_MARKER, { force: true }); };

let server, base, tok;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/iclock', admsRoutes);
  app.use('/api', requireAuth);
  app.use('/api', licenseLockGate);
  app.use('/api', featureGate); // same order as server.js
  app.use('/api/auth', authRoutes);
  app.use('/api/license', licenseRoutes);
  app.use('/api/employees', employeeRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/payroll', payrollRoutes);
  app.use('/api/loans', loanRoutes);
  app.use('/api/configurations', configurationRoutes);
  app.use('/api', systemRoutes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const uid = db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES ('gateadmin', ?, 'Administrator', 0)`).run(hashPassword('pw-123456')).lastInsertRowid;
  tok = createSession(uid, BIND).token;
});
after(() => new Promise((r) => server.close(r)));

const call = (p, { method = 'GET', body, token = tok, binding = BIND } = {}) => fetch(`${base}${p}`, {
  method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(binding ? { 'X-Client-Binding': binding } : {}) }, body: body ? JSON.stringify(body) : undefined
});
const install = async (text) => { const r = await call('/api/license/import', { method: 'POST', body: { text } }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
const code = async (p, opts) => { const r = await call(p, opts); let j = null; try { j = await r.json(); } catch { /* not json */ } return { status: r.status, j }; };

// route -> feature id (null = core, must always pass the gate)
const PROBES = [
  ['GET', '/api/payroll?month=2026-06', 'payroll'],
  ['POST', '/api/payroll/generate', 'payroll'],
  ['POST', '/api/payroll/2026-06/employees/1/generate', 'payroll'],
  ['GET', '/api/payroll/1/items/1', 'payroll'],
  ['POST', '/api/payroll/1/finalize', 'payroll'],
  ['POST', '/api/payroll/1/items/1/mark-paid', 'payroll'],
  ['PUT', '/api/payroll/1/items/1/loan-deductions', 'loans'],
  ['GET', '/api/loans', 'loans'],
  ['POST', '/api/loans', 'loans'],
  ['DELETE', '/api/loans/1', 'loans'],
  ['GET', '/api/configurations/leave-types', 'leave'],
  ['POST', '/api/configurations/leave-types', 'leave'],
  // core: never gated
  ['GET', '/api/payroll/2026-06/employee/1', null], // day breakdown feeds the attendance calendar
  ['GET', '/api/employees', null],
  ['GET', '/api/attendance?month=2026-06', null],
  ['GET', '/api/attendance/today', null],
  ['GET', '/api/configurations', null],
  ['GET', '/api/configurations/holidays', null],
  ['GET', '/api/license', null],
  ['GET', '/api/backups', null],
  ['GET', '/api/backups/status', null],
  ['GET', '/api/system/version', null],
  ['GET', '/api/license/export/data?kind=employees', null] // data export stays available in every plan
];

async function matrix(name, enabled) {
  for (const [method, p, feature] of PROBES) {
    const r = await call(p, { method, body: method === 'GET' ? undefined : {} });
    const j = await r.json().catch(() => ({}));
    const denied = r.status === 403 && j.code === 'feature_not_in_plan';
    if (feature && !enabled.includes(feature)) {
      assert.equal(denied, true, `${name}: ${method} ${p} should be blocked (${feature}) got ${r.status}`);
      assert.equal(j.feature, feature);
    } else {
      assert.equal(denied, false, `${name}: ${method} ${p} must not be blocked, got ${r.status} ${JSON.stringify(j)}`);
      assert.notEqual(r.status, 402, `${name}: ${p} locked`);
    }
  }
  // punches from the machine are never gated or locked
  const ic = await fetch(`${base}/iclock/getrequest?SN=GATE1`);
  assert.equal(ic.status, 200, `${name}: /iclock`);
}

const PLANS = [
  ['Basic', () => issue({ plan: 'Basic' })],
  ['Standard', () => issue({ plan: 'Standard' })],
  ['Pro', () => issue({ plan: 'Pro' })],
  ['Custom Standard+loans', () => issue({ plan: 'Standard', features: [...F.PLAN_FEATURES.Standard, 'loans'] })],
  ['Custom Basic+exports', () => issue({ plan: 'Basic', features: [...F.PLAN_FEATURES.Basic, 'export_excel', 'export_pdf'] })],
  ['trial license', () => issue({ plan: 'Pro', type: 'trial', expiresAt: '2026-06-10' })]
];

for (const [name, mk] of PLANS) {
  test(`gating: ${name} blocks exactly the features outside the plan, core and /iclock always pass`, async () => {
    reset();
    const st = await install(mk());
    assert.equal(st.locked, false);
    await matrix(name, st.enabledFeatures);
  });
}

test('gating: expected feature sets per plan', async () => {
  reset();
  let st = await install(issue({ plan: 'Basic' }));
  assert.deepEqual(st.enabledFeatures, F.CORE_FEATURES);
  st = await install(issue({ plan: 'Standard' }));
  for (const f of ['payroll', 'payslips', 'leave']) assert.ok(st.enabledFeatures.includes(f));
  for (const f of ['loans', 'export_excel', 'export_pdf', 'remote_access', 'multi_desk']) assert.ok(!st.enabledFeatures.includes(f));
  st = await install(issue({ plan: 'Standard', features: [...F.PLAN_FEATURES.Standard, 'loans'] }));
  assert.ok(st.enabledFeatures.includes('loans')); assert.equal(st.plan, 'Custom');
  st = await install(issue({ plan: 'Pro' }));
  assert.deepEqual(st.enabledFeatures, F.FEATURE_IDS);
});

test('gating: changing the licence (import) takes effect at once, data is kept', async () => {
  reset();
  await install(issue({ plan: 'Pro' }));
  const emp = await code('/api/employees', { method: 'POST', body: { employee_code: 'G1', name: 'Gate One', current_salary: 1000000 } });
  assert.equal(emp.status, 201);
  const ln = await code('/api/loans', { method: 'POST', body: { employee_id: emp.j.id ?? emp.j.employee?.id, original_amount: 500000, monthly_deduction: 100000 } });
  const before = db.prepare('SELECT COUNT(*) n FROM loans').get().n;
  await install(issue({ plan: 'Basic' }));
  assert.equal((await code('/api/loans')).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM loans').get().n, before); // nothing deleted
  await install(issue({ plan: 'Pro' }));
  const back = await code('/api/loans');
  assert.equal(back.status, 200);
  assert.equal((back.j.loans || []).length, before);
  assert.ok(ln.status === 201 || ln.status === 200 || before === 0);
});

test('gating: expired / locked licence answers 402 everywhere except auth, license, health; /iclock still stores punches', async () => {
  reset();
  await install(issue({ plan: 'Pro', expiresAt: '2026-06-02' }));
  license.d.now = () => new Date(2026, 5, 3, 10, 0, 0).getTime();
  try {
    assert.equal(license.status().state, 'expired');
    assert.equal((await code('/api/employees')).status, 402);
    assert.equal((await code('/api/loans')).status, 402);
    assert.equal((await code('/api/license')).status, 200);
    assert.equal((await fetch(`${base}/iclock/getrequest?SN=GATE1`)).status, 200);
  } finally { license.d.now = () => NOW; }
});

test('gating: featureForRequest maps prefixes; day breakdown stays core', () => {
  assert.equal(featureForRequest('GET', '/payroll'), 'payroll');
  assert.equal(featureForRequest('GET', '/payroll/2026-06/employee/12'), null);
  assert.equal(featureForRequest('POST', '/payroll/2026-06/employees/12/generate'), 'payroll');
  assert.equal(featureForRequest('PUT', '/payroll/3/items/9/loan-deductions'), 'loans');
  assert.equal(featureForRequest('DELETE', '/loans/4'), 'loans');
  assert.equal(featureForRequest('GET', '/configurations/leave-types'), 'leave');
  assert.equal(featureForRequest('GET', '/configurations'), null);
  assert.equal(featureForRequest('POST', '/auth/login'), null);
  assert.equal(featureForRequest('GET', '/admin/backups'), null);
  assert.equal(featureForRequest('POST', '/admin/update/apply'), null);
});

// ---- phone / browser access and multi-desk ----
test('phone/browser access: refused without the feature even when the setting is on; allowed with it', async () => {
  reset();
  db.prepare(`UPDATE configurations SET allow_browser_access = 1`).run();
  await install(issue({ plan: 'Standard' }));
  let r = await call('/api/auth/login', { method: 'POST', token: null, binding: null, body: { username: 'gateadmin', password: 'pw-123456' } });
  assert.equal(r.status, 401); assert.equal((await r.json()).code, 'browser_blocked');
  // the desktop app (genuine binding) is never affected
  r = await call('/api/auth/login', { method: 'POST', token: null, binding: BIND, body: { username: 'gateadmin', password: 'pw-123456' } });
  assert.equal(r.status, 200);
  // an existing unbound (browser) session is refused too
  const uid = db.prepare(`SELECT id FROM users WHERE username='gateadmin'`).get().id;
  const browserTok = createSession(uid, '').token;
  assert.equal((await call('/api/employees', { token: browserTok, binding: null })).status, 401);
  await install(issue({ plan: 'Pro' }));
  r = await call('/api/auth/login', { method: 'POST', token: null, binding: null, body: { username: 'gateadmin', password: 'pw-123456' } });
  assert.equal(r.status, 200);
  assert.equal((await call('/api/employees', { token: browserTok, binding: null })).status, 200);
  db.prepare(`UPDATE configurations SET allow_browser_access = 0`).run();
  assert.equal((await call('/api/auth/login', { method: 'POST', token: null, binding: null, body: { username: 'gateadmin', password: 'pw-123456' } })).status, 401);
});

test('multi-desk: other Windows accounts are refused without the feature whatever the setting says; owner desktop unaffected', async () => {
  const dir = path.join(process.env.NEXSTAFF_PROGRAMDATA, 'NexStaff');
  owner.recordOwnerIfMissing(dir, { username: 'Owner', session: 'Console', hostname: 'PC' });
  db.prepare(`UPDATE configurations SET allow_other_windows_accounts = 1`).run();
  reset();
  await install(issue({ plan: 'Standard' })); // no multi_desk
  let rec = owner.readOwner(dir);
  assert.equal(rec.allowOtherAccounts, false);
  assert.equal(owner.shouldBlockLaunch(rec, 'Clerk', false), true); // another account is refused
  assert.equal(owner.shouldBlockLaunch(rec, 'Owner', false), false); // the owner still opens
  // saving the Settings switch cannot override the plan
  const cfg = await code('/api/configurations', { method: 'PUT', body: { allow_other_windows_accounts: 1 } });
  assert.ok([200, 400].includes(cfg.status));
  assert.equal(owner.readOwner(dir).allowOtherAccounts, false);
  await install(issue({ plan: 'Pro' }));
  rec = owner.readOwner(dir);
  assert.equal(rec.allowOtherAccounts, true);
  assert.equal(owner.shouldBlockLaunch(rec, 'Clerk', false), false);
  db.prepare(`UPDATE configurations SET allow_other_windows_accounts = 0`).run();
  await install(issue({ plan: 'Pro' }));
  assert.equal(owner.readOwner(dir).allowOtherAccounts, false); // switch off + feature on = off
  db.prepare(`UPDATE configurations SET allow_other_windows_accounts = 1`).run();
});

// ---- first-run onboarding ----
test('onboarding: no default password exists in a fresh database (client edition)', async () => {
  const src = fs.readFileSync(new URL('../server/db.js', import.meta.url), 'utf8');
  assert.match(src, /NEXSTAFF_SEED_DEFAULT_ADMIN === '1'/); // seeding is a test-only hook
  // fresh DB in a child process without the test hook: zero users
  const { spawnSync } = await import('node:child_process');
  const dbf = path.join(tmp, 'fresh.sqlite');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { db } = await import('./server/db.js'); console.log('USERS=' + db.prepare('SELECT COUNT(*) n FROM users').get().n);`], {
    cwd: path.join(import.meta.dirname, '..'), encoding: 'utf8',
    env: { ...process.env, NEXSTAFF_DB_PATH: dbf, NEXSTAFF_SEED_DEFAULT_ADMIN: '', ADMIN_USERNAME: '', ADMIN_PASSWORD: '' }
  });
  assert.match(r.stdout, /USERS=0/, r.stderr);
});

test('onboarding: shipped default has no automatic trial; trial days > 0 still works when configured', async () => {
  const cfg = fs.readFileSync(new URL('../server/licenseConfig.js', import.meta.url), 'utf8');
  assert.match(cfg, /DEFAULT_TRIAL_DAYS = 0/);
  assert.equal(L.TRIAL_DAYS, 0);
  reset();
  const keep = license.d.trialDays;
  license.d.trialDays = 0;
  try {
    // d.trialDays is explicitly 0 but the test env override applies only when it equals the build default: force the build default path
    assert.equal(license.status().trialDays, 15); // helpers set NEXSTAFF_TRIAL_DAYS=15 (dev/test only)
    const saved = process.env.NEXSTAFF_TRIAL_DAYS; process.env.NEXSTAFF_TRIAL_DAYS = '0';
    reset();
    let st = license.status();
    assert.equal(st.state, 'not-activated'); assert.equal(st.locked, true);
    process.env.NEXSTAFF_TRIAL_DAYS = '7'; reset();
    st = license.status();
    assert.equal(st.state, 'trial'); assert.equal(st.trialDaysLeft, 7); assert.equal(st.locked, false);
    process.env.NEXSTAFF_TRIAL_DAYS = saved;
  } finally { license.d.trialDays = keep; process.env.NEXSTAFF_TRIAL_DAYS = '15'; reset(); }
});

test('onboarding: fresh install -> activation screen only -> import -> create admin -> login', async () => {
  const saved = process.env.NEXSTAFF_TRIAL_DAYS; process.env.NEXSTAFF_TRIAL_DAYS = '0';
  const keepUsers = db.prepare('SELECT * FROM users').all();
  try {
    db.prepare('DELETE FROM sessions').run(); db.prepare('DELETE FROM users').run(); reset();
    // 1. not activated: public info = machine code only, everything else locked
    let r = await call('/api/license/public', { token: null, binding: null });
    assert.equal(r.status, 200);
    let pub = await r.json();
    assert.equal(pub.needsActivation, true); assert.equal(pub.machineCode, CODE); assert.equal(pub.needsAdminSetup, false);
    assert.deepEqual(Object.keys(pub).sort(), ['contact', 'locked', 'machineCode', 'message', 'needsActivation', 'needsAdminSetup', 'state']); // no business data
    assert.equal((await call('/api/employees', { token: null })).status, 401);
    assert.equal((await call('/api/auth/login', { method: 'POST', token: null, body: { username: 'admin', password: 'admin123' } })).status, 401); // no default account
    // create-admin refused while not activated
    r = await call('/api/auth/setup-admin', { method: 'POST', token: null, body: { username: 'admin', password: 'secret1' } });
    assert.equal(r.status, 403); assert.equal((await r.json()).code, 'not_activated');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0);
    // invalid / wrong-machine licence is rejected
    r = await call('/api/license/activate', { method: 'POST', token: null, body: { text: issue({ machineCode: L.computeMachineCode('other', '1111-2222') }) } });
    assert.equal(r.status, 400);
    r = await call('/api/license/activate', { method: 'POST', token: null, body: { text: 'garbage' } });
    assert.equal(r.status, 400);
    // 2. valid licence imported (no sign-in needed)
    r = await call('/api/license/activate', { method: 'POST', token: null, body: { text: issue({ plan: 'Standard' }) } });
    assert.equal(r.status, 200);
    const act = await r.json();
    assert.equal(act.locked, false); assert.equal(act.needsAdminSetup, true);
    pub = await (await call('/api/license/public', { token: null, binding: null })).json();
    assert.equal(pub.needsActivation, false); assert.equal(pub.needsAdminSetup, true);
    // validation: short password
    r = await call('/api/auth/setup-admin', { method: 'POST', token: null, body: { username: 'admin', password: '12345' } });
    assert.equal(r.status, 400);
    // 3. create admin
    r = await call('/api/auth/setup-admin', { method: 'POST', token: null, body: { username: 'Admin', password: 'secret1' } });
    assert.equal(r.status, 201);
    const row = db.prepare('SELECT * FROM users').all();
    assert.equal(row.length, 1); assert.equal(row[0].username, 'admin'); assert.equal(row[0].role, 'Super Administrator'); assert.equal(row[0].must_change_password, 0);
    // refused once a user exists
    r = await call('/api/auth/setup-admin', { method: 'POST', token: null, body: { username: 'evil', password: 'secret2' } });
    assert.equal(r.status, 403); assert.equal((await r.json()).code, 'already_set_up');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
    pub = await (await call('/api/license/public', { token: null, binding: null })).json();
    assert.equal(pub.needsAdminSetup, false);
    // 4. normal login
    r = await call('/api/auth/login', { method: 'POST', token: null, body: { username: 'admin', password: 'wrong' } });
    assert.equal(r.status, 401);
    r = await call('/api/auth/login', { method: 'POST', token: null, body: { username: 'admin', password: 'secret1' } });
    assert.equal(r.status, 200);
    const t = (await r.json()).token;
    assert.equal((await call('/api/employees', { token: t })).status, 200);
    // a valid licence cannot be swapped anonymously once users exist
    r = await call('/api/license/activate', { method: 'POST', token: null, body: { text: issue({ plan: 'Pro' }) } });
    assert.equal(r.status, 403);
  } finally {
    process.env.NEXSTAFF_TRIAL_DAYS = saved;
    db.prepare('DELETE FROM sessions').run(); db.prepare('DELETE FROM users').run();
    for (const u of keepUsers) db.prepare('INSERT INTO users (id, username, password_hash, role, must_change_password) VALUES (?,?,?,?,?)').run(u.id, u.username, u.password_hash, u.role, u.must_change_password);
    tok = createSession(keepUsers.find((u) => u.username === 'gateadmin').id, BIND).token;
  }
});

test('onboarding: existing install (users present) skips create-admin; expired licence can be renewed from the login page', async () => {
  reset();
  await install(issue({ plan: 'Pro', expiresAt: '2026-06-02' }));
  license.d.now = () => new Date(2026, 5, 3, 10, 0, 0).getTime();
  try {
    let pub = await (await call('/api/license/public', { token: null, binding: null })).json();
    assert.equal(pub.needsAdminSetup, false); // users exist
    assert.equal(pub.needsActivation, false); // expired is not "not activated": login first, lock screen after
    assert.equal(pub.locked, true);
    // renewal before sign-in while locked
    const r = await call('/api/license/activate', { method: 'POST', token: null, body: { text: issue({ plan: 'Pro', expiresAt: '2027-06-01', licenseId: 'NX-RENEW1' }) } });
    assert.equal(r.status, 200);
    pub = await (await call('/api/license/public', { token: null, binding: null })).json();
    assert.equal(pub.locked, false);
    // setup-admin still refused: users exist
    assert.equal((await call('/api/auth/setup-admin', { method: 'POST', token: null, body: { username: 'x', password: 'secret1' } })).status, 403);
  } finally { license.d.now = () => NOW; }
});
