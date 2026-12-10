import './helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { db, runMigrations } = await import('../server/db.js');
const { normalizeVerifyMethod, verifyMethodFromRaw, parseADMSBody } = await import('../features/attendance/backend/deviceProtocol.js');
const { processRawPunches } = await import('../features/attendance/backend/attendanceLogic.js');
const { attachVerifyMethods } = await import('../features/attendance/backend/scheduleUtils.js');

test('ZK verify codes map to the normalized method', () => {
  const cases = {
    0: 'password', 1: 'fingerprint', 2: 'card', 3: 'password', 4: 'card',
    5: 'fingerprint', 6: 'fingerprint', 7: 'card', 8: 'fingerprint', 9: 'other',
    15: 'face', 16: 'face', 18: 'face', 20: 'face', 25: 'palm', 99: 'other'
  };
  for (const [code, want] of Object.entries(cases)) assert.equal(normalizeVerifyMethod(code), want, `code ${code}`);
  assert.equal(normalizeVerifyMethod(undefined), 'other');
  assert.equal(normalizeVerifyMethod(''), 'other');
  assert.equal(normalizeVerifyMethod('Face'), 'face');
  assert.equal(normalizeVerifyMethod('pwd'), 'password');
});

test('parseADMSBody carries the verify method per line', () => {
  const body = ['1\t2025-03-03 09:00:00\t0\t15\t0', '2\t2025-03-03 09:01:00\t0\t1\t0', '3\t2025-03-03 09:02:00\t0\t25\t0', '4\t2025-03-03 09:03:00\t0\t2'].join('\n');
  assert.deepEqual(parseADMSBody(body).map(p => p.verifyMethod), ['face', 'fingerprint', 'palm', 'card']);
});

test('verify_method is stored on new punches and attached to the day punch list', () => {
  db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, status, current_salary)
    VALUES ('V1', 'Verify Person', 'Ops', 'Staff', '2024-01-01', 'Active', 1000000)`).run();
  processRawPunches(parseADMSBody('V1\t2025-03-03 09:00:00\t0\t15\t0\nV1\t2025-03-03 18:00:00\t1\t0\t0'), 'ADMS', null, 'x');
  const rows = db.prepare(`SELECT timestamp, verify_method FROM attendance_punches ORDER BY timestamp`).all();
  assert.deepEqual(rows.map(r => r.verify_method), ['face', 'password']);
  const out = attachVerifyMethods([{ time: '09:00:00', label: 'IN' }, { time: '18:00:00', label: 'OUT' }], rows);
  assert.deepEqual(out.map(p => p.verify_method), ['face', 'password']);
});

test('migration 12 backfills verify_method from raw_data', () => {
  const emp = db.prepare(`SELECT id FROM employees WHERE employee_code = 'V1'`).get().id;
  const ins = db.prepare(`INSERT INTO attendance_punches (employee_id, timestamp, direction, raw_data) VALUES (?, ?, 'IN', ?)`);
  ins.run(emp, '2025-04-01 09:00:00', JSON.stringify({ rawData: 'V1\t2025-04-01 09:00:00\t0\t25\t0' })); // palm from line
  ins.run(emp, '2025-04-01 09:01:00', JSON.stringify({ verifyMethod: 'card' }));                        // stored name
  ins.run(emp, '2025-04-01 09:02:00', 'V1\t2025-04-01 09:02:00\t0\t15\t0');                              // plain line
  ins.run(emp, '2025-04-01 09:03:00', null);                                                            // unknown
  db.prepare(`UPDATE attendance_punches SET verify_method = NULL WHERE timestamp LIKE '2025-04-01%'`).run();
  db.prepare(`DELETE FROM schema_migrations WHERE version = 12`).run();
  runMigrations();
  const got = db.prepare(`SELECT verify_method AS v FROM attendance_punches WHERE timestamp LIKE '2025-04-01%' ORDER BY timestamp`).all().map(r => r.v);
  assert.deepEqual(got, ['palm', 'card', 'face', 'other']);
  assert.equal(verifyMethodFromRaw(null), 'other');
});
