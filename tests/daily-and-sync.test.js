import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { whenJobsIdle } = await import('../server/jobs.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { default: admsAdminRoutes } = await import('../features/attendance/backend/admsAdminRoutes.js');
const { default: employeeRoutes } = await import('../features/employees/backend/employeeRoutes.js');
const { default: attendanceRoutes } = await import('../features/attendance/backend/attendanceRoutes.js');
const { processRawPunches, reprocessUnmatchedPunchesAsync } = await import('../features/attendance/backend/attendanceLogic.js');
const { importDeviceUsers, parseUserRecords, parseOperlogDeletions, parseFingerTemplates } = await import('../features/attendance/backend/admsCommandService.js');
const { codeKey } = await import('../features/attendance/backend/employeeMatch.js');
const { getDaySummary, materializeAbsentDays, recomputeScheduleHalfDayRows, getMaterializedThrough, msUntilNextRollover } = await import('../features/attendance/backend/dailyAttendance.js');
const { weekdayOf, halfDayThresholdHours } = await import('../features/attendance/backend/scheduleUtils.js');
const { DEFAULT_SCHEDULE } = await import('../features/payroll/backend/payrollLogic.js');

const SN = 'DAILYSN01';
let server, base;
const origLog = console.log, origWarn = console.warn, origErr = console.error;

const insEmp = db.prepare(`INSERT INTO employees (employee_code, name, department, designation, joining_date, current_salary, status, employee_type, needs_setup)
                           VALUES (?, ?, 'Ops', 'Staff', ?, 3000000, ?, ?, 0)`);
const addEmp = (code, { name = code, joined = '2026-01-01', status = 'Active', type = 'Staff' } = {}) =>
  Number(insEmp.run(code, name, joined, status, type).lastInsertRowid);
const emp = (code) => db.prepare('SELECT * FROM employees WHERE employee_code = ?').get(code);
const att = (id, date) => db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(id, date);
const punch = (code, ts) => processRawPunches([{ employeeCode: code, timestamp: ts, direction: 'IN' }]);

const clearEmployees = () => {
  for (const t of ['attendance_punches', 'attendance', 'attendance_adjustments', 'leaves', 'leave_balances', 'salary_history', 'loan_repayments', 'loans', 'payroll_items', 'employees']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
};

const setSchedule = () => {
  db.prepare('DELETE FROM configurations').run();
  const sched = { ...DEFAULT_SCHEDULE, Sunday: { type: 'Weekly Off' } };
  db.prepare(`INSERT INTO configurations (paid_leave_per_month, daily_salary_method, working_schedule, half_day_min_hours) VALUES (2, 'Calendar Days', ?, 4)`)
    .run(JSON.stringify(sched));
};

before(async () => {
  console.log = console.warn = console.error = () => {};
  setSchedule();
  const app = express();
  app.use(express.json());
  app.use('/iclock', admsRoutes);
  // role comes from a header so the admin-only checks can be tested
  app.use((req, res, next) => { req.user = { username: 'boss', role: req.headers['x-role'] || 'Administrator' }; next(); });
  app.use('/api/devices/adms', admsAdminRoutes);
  app.use('/api/employees', employeeRoutes);
  app.use('/api/attendance', attendanceRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = origLog; console.warn = origWarn; console.error = origErr;
  await new Promise(r => server.close(r));
});

const txt = (url, init) => fetch(base + url, init).then(async r => ({ status: r.status, text: await r.text() }));
const post = async (url, body) => { const r = await txt(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body }); await whenJobsIdle(); return r; };
const api = (method, path, { role, body } = {}) => fetch(base + path, {
  method, headers: { 'Content-Type': 'application/json', ...(role ? { 'x-role': role } : {}) }, body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));

test('calendar sanity for the dates used below', () => {
  assert.equal(weekdayOf('2026-11-02'), 'Monday');
  assert.equal(weekdayOf('2026-11-03'), 'Tuesday');
  assert.equal(weekdayOf('2026-11-08'), 'Sunday');
});

// ---------------------------------------------------------------------------------------------
// 3. Tuesday (Half Day schedule) counts as Present
// ---------------------------------------------------------------------------------------------
test('Half Day schedule day (Tuesday 09:00-13:30): attending is Present; thresholds are relative to the scheduled hours', () => {
  assert.equal(halfDayThresholdHours({ scheduledHours: 8.5 }), 4);
  assert.equal(halfDayThresholdHours({ scheduledHours: 4.5 }), 2.25);
  assert.equal(halfDayThresholdHours(null), 4);
  const id = addEmp('TUE1');
  punch('TUE1', '2026-11-03 09:00:00'); punch('TUE1', '2026-11-03 13:30:00'); // 4.5h on the Half Day schedule
  assert.equal(att(id, '2026-11-03').status, 'Present');
  punch('TUE1', '2026-11-10 09:00:00'); punch('TUE1', '2026-11-10 11:30:00'); // 2.5h: above half of 4.5h
  assert.equal(att(id, '2026-11-10').status, 'Present');
  punch('TUE1', '2026-11-17 09:00:00'); punch('TUE1', '2026-11-17 10:30:00'); // 1.5h: still Present: Half Day schedule days ignore the thresholds
  assert.equal(att(id, '2026-11-17').status, 'Present');
  // a normal full-day Monday keeps the flat 4h rule
  punch('TUE1', '2026-11-02 09:00:00'); punch('TUE1', '2026-11-02 12:00:00'); // 3h
  assert.equal(att(id, '2026-11-02').status, 'Half Day');
  punch('TUE1', '2026-11-09 09:00:00'); punch('TUE1', '2026-11-09 13:30:00'); // 4.5h
  assert.equal(att(id, '2026-11-09').status, 'Present');
});

test('existing wrong Half Day rows on a Half Day schedule day are fixed by the recompute, other rows untouched', async () => {
  const id = addEmp('TUE2');
  punch('TUE2', '2026-11-24 09:00:00'); punch('TUE2', '2026-11-24 13:30:00');
  db.prepare(`UPDATE attendance SET status = 'Half Day' WHERE employee_id = ? AND date = '2026-11-24'`).run(id); // legacy wrong value
  punch('TUE2', '2026-11-23 09:00:00'); punch('TUE2', '2026-11-23 12:00:00'); // Monday 3h: a real Half Day
  const r = await recomputeScheduleHalfDayRows();
  assert.ok(r.changed >= 1);
  assert.equal(att(id, '2026-11-24').status, 'Present');
  assert.equal(att(id, '2026-11-23').status, 'Half Day');
  const again = await recomputeScheduleHalfDayRows();
  assert.equal(again.changed, 0); // idempotent
});

// ---------------------------------------------------------------------------------------------
// 1. Today's status: Absent until the first punch
// ---------------------------------------------------------------------------------------------
test("today's roster: Absent until the first punch; inactive, not-yet-joined excluded; holiday / weekly off nobody absent", () => {
  const day = '2026-12-02'; // Wednesday
  const a = addEmp('T-ABS', { name: 'No Punch' });
  const p = addEmp('T-PRE', { name: 'Punched' });
  const h = addEmp('T-HALF', { name: 'Short Day' });
  const own = addEmp('T-OWN', { name: 'Owner', type: 'Owner' });
  addEmp('T-INA', { name: 'Gone', status: 'Inactive' });
  addEmp('T-NEW', { name: 'Joins Later', joined: '2026-12-10' });
  const l = addEmp('T-LV', { name: 'On Leave' });
  db.prepare(`INSERT INTO leaves (employee_id, leave_type, start_date, end_date, status) VALUES (?, 'Casual', ?, ?, 'Approved')`).run(l, '2026-12-01', '2026-12-03');
  punch('T-PRE', `${day} 09:05:00`);
  punch('T-HALF', `${day} 09:00:00`); punch('T-HALF', `${day} 11:00:00`); // 2h on a full-day schedule
  const s = getDaySummary(day);
  const ids = (k) => s.people[k].map(x => x.id);
  assert.equal(s.working, true);
  assert.ok(ids('absent').includes(own), 'owner is tracked like staff');
  assert.ok(ids('absent').includes(a), 'no punch = Absent (no "not checked in" bucket)');
  assert.ok(ids('present').includes(p));
  assert.ok(ids('half').includes(h));
  assert.ok(ids('leave').includes(l));
  const all = [...ids('present'), ...ids('half'), ...ids('absent'), ...ids('leave')];
  for (const code of ['T-INA', 'T-NEW']) assert.ok(!all.includes(emp(code).id), `${code} excluded`);
  assert.equal(s.counts.total, all.length);
  assert.equal(s.counts.absent, s.people.absent.length);
  assert.equal('notCheckedIn' in s.counts, false);

  // first punch flips Absent -> Present immediately (the SSE refresh just re-reads this)
  punch('T-ABS', `${day} 09:40:00`);
  const s2 = getDaySummary(day);
  assert.ok(s2.people.present.some(x => x.id === a));
  assert.ok(!s2.people.absent.some(x => x.id === a));

  // holiday and weekly off: nobody is absent
  db.prepare(`INSERT INTO holidays (date, name, paid) VALUES ('2026-12-03', 'Fest', 1)`).run();
  const hol = getDaySummary('2026-12-03');
  assert.equal(hol.working, false);
  assert.equal(hol.nonWorkingReason, 'Holiday');
  assert.equal(hol.counts.absent, 0);
  const sun = getDaySummary('2026-12-06');
  assert.equal(sun.nonWorkingReason, 'Weekly Off');
  assert.equal(sun.counts.absent, 0);
});

test('GET /api/attendance/today serves the roster', async () => {
  const r = await api('GET', '/api/attendance/today?date=2026-12-02');
  assert.equal(r.status, 200);
  assert.equal(r.json.date, '2026-12-02');
  assert.ok(r.json.counts.present >= 1);
  assert.equal((await api('GET', '/api/attendance/today?date=nope')).status, 400);
});

// ---------------------------------------------------------------------------------------------
// 2. Midnight rollover: Absent rows for past working days
// ---------------------------------------------------------------------------------------------
test('rollover timer targets 00:05 local time', () => {
  const ms = (h, m, s = 0) => msUntilNextRollover(new Date(2026, 10, 8, h, m, s, 0));
  assert.equal(ms(0, 3), 2 * 60 * 1000);
  assert.equal(ms(23, 0), (60 + 5) * 60 * 1000);
  assert.equal(ms(0, 5), 24 * 60 * 60 * 1000); // exactly 00:05 -> tomorrow
});

test('rollover materializes Absent rows only where nothing exists; idempotent; never overrides corrections', async () => {
  db.prepare(`DELETE FROM app_state`).run();
  db.prepare(`DELETE FROM attendance_punches`).run();
  db.prepare(`DELETE FROM attendance`).run();
  db.prepare(`DELETE FROM attendance_adjustments`).run();
  db.prepare(`DELETE FROM leaves`).run();
  db.prepare(`DELETE FROM holidays`).run();
  clearEmployees();
  const e1 = addEmp('R-1', { name: 'Regular' });
  const e2 = addEmp('R-2', { name: 'Corrected' });
  const e3 = addEmp('R-3', { name: 'Leave' });
  const owner = addEmp('R-OWN', { type: 'Owner' });
  const inactive = addEmp('R-INA', { status: 'Inactive' });
  const late = addEmp('R-LATE', { joined: '2026-11-04' }); // joins mid-window
  const gone = addEmp('R-GONE', { joined: '2026-01-01' });
  db.prepare(`UPDATE employees SET relieving_date = '2026-11-03' WHERE id = ?`).run(gone);

  punch('R-1', '2026-11-02 09:00:00'); punch('R-1', '2026-11-02 19:00:00'); // first attendance of the system: Mon 11-02
  db.prepare(`INSERT INTO attendance_adjustments (employee_id, date, status, reason, approval_status) VALUES (?, '2026-11-04', 'Present', 'Forgot to punch', 'Approved')`).run(e2);
  db.prepare(`INSERT INTO attendance_adjustments (employee_id, date, status, reason, approval_status) VALUES (?, '2026-11-05', 'Present', 'Rejected one', 'Rejected')`).run(e2);
  db.prepare(`INSERT INTO leaves (employee_id, leave_type, start_date, end_date, status) VALUES (?, 'Casual', '2026-11-03', '2026-11-03', 'Approved')`).run(e3);
  db.prepare(`INSERT INTO holidays (date, name, paid) VALUES ('2026-11-05', 'Diwali', 1)`).run();
  db.prepare(`INSERT INTO attendance (employee_id, date, status) VALUES (?, '2026-11-03', 'Leave')`).run(e2); // a manual row stays

  const run1 = await materializeAbsentDays({ today: '2026-11-09', chunkDays: 2 }); // yesterday = Sun 11-08
  assert.equal(run1.from, '2026-11-02');
  assert.equal(run1.through, '2026-11-08');
  assert.equal(getMaterializedThrough(), '2026-11-08');

  // working days 02..07 minus holiday 05 (Sunday 08 is a weekly off)
  assert.equal(att(e1, '2026-11-02').status, 'Present'); // real punches untouched
  for (const d of ['2026-11-03', '2026-11-04', '2026-11-06', '2026-11-07']) assert.equal(att(e1, d).status, 'Absent', `e1 ${d}`);
  assert.equal(att(e1, '2026-11-05'), undefined, 'holiday');
  assert.equal(att(e1, '2026-11-08'), undefined, 'weekly off');
  assert.equal(att(e1, '2026-11-03').worked_hours, 0);

  assert.equal(att(e2, '2026-11-02').status, 'Absent');
  assert.equal(att(e2, '2026-11-03').status, 'Leave', 'existing row never overridden');
  assert.equal(att(e2, '2026-11-04'), undefined, 'approved adjustment = correction, no row');
  assert.equal(att(e2, '2026-11-06').status, 'Absent');
  assert.equal(att(e3, '2026-11-03'), undefined, 'approved leave');
  assert.equal(att(e3, '2026-11-04').status, 'Absent');

  assert.equal(att(owner, '2026-11-02').status, 'Absent', 'owner rolls over like staff');
  for (const id of [inactive]) assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance WHERE employee_id = ?').get(id).c, 0);
  assert.equal(att(late, '2026-11-03'), undefined, 'before joining');
  assert.equal(att(late, '2026-11-04').status, 'Absent');
  assert.equal(att(gone, '2026-11-03').status, 'Absent');
  assert.equal(att(gone, '2026-11-04'), undefined, 'after relieving');

  // idempotent
  const before = db.prepare('SELECT COUNT(*) c FROM attendance').get().c;
  const run2 = await materializeAbsentDays({ today: '2026-11-09' });
  assert.equal(run2.inserted, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance').get().c, before);
  // a forced re-scan from scratch changes nothing either
  db.prepare(`DELETE FROM app_state`).run();
  const run3 = await materializeAbsentDays({ today: '2026-11-09' });
  assert.equal(run3.inserted, 0);

  // missed days later: only the new days are filled
  const run4 = await materializeAbsentDays({ today: '2026-11-11' });
  assert.equal(run4.from, '2026-11-09');
  assert.equal(att(e1, '2026-11-09').status, 'Absent');
  assert.equal(att(e1, '2026-11-10').status, 'Absent');

  // a late-arriving punch (device was offline) turns the Absent row into Present; a correction survives it
  punch('R-1', '2026-11-03 09:10:00'); punch('R-1', '2026-11-03 19:00:00');
  assert.equal(att(e1, '2026-11-03').status, 'Present');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_adjustments WHERE employee_id = ? AND date = ?').get(e2, '2026-11-04').c, 1);
});

test('rollover materialization with no history yet writes nothing and just sets its marker', async () => {
  db.prepare(`DELETE FROM app_state`).run();
  db.prepare(`DELETE FROM attendance_punches`).run();
  db.prepare(`DELETE FROM attendance`).run();
  const r = await materializeAbsentDays({ today: '2026-11-20' });
  assert.equal(r.inserted, 0);
  assert.equal(getMaterializedThrough(), '2026-11-19');
});

// ---------------------------------------------------------------------------------------------
// 6. Unmatched punches for PIN 30 / EMP030
// ---------------------------------------------------------------------------------------------
test('codeKey: EMP30 / EMP030 / 30 / " emp030 " are the same employee, other codes stay distinct', () => {
  for (const c of ['EMP30', 'EMP030', '30', ' emp030 ', 'Emp 030']) assert.equal(codeKey(c), 'N30');
  assert.notEqual(codeKey('EMP031'), codeKey('EMP030'));
  assert.equal(codeKey('A-30'), 'A-30');
  assert.equal(codeKey(''), '');
});

test('PIN 30 punches stored while the employee is spelled EMP30 / lower case / padded are matched on arrival', () => {
  clearEmployees();
  const id = addEmp('EMP30', { name: 'Thirty' });
  const r = processRawPunches([{ employeeCode: 'EMP030', hardwareUserId: '30', timestamp: '2026-11-02 09:00:00', direction: 'IN' }]);
  assert.equal(r.unmatchedCount, 0);
  assert.equal(r.matchedCount, 1);
  assert.equal(db.prepare('SELECT employee_id FROM attendance_punches').get().employee_id, id);
});

test('a reprocess links the stuck unmatched PIN 30 rows to EMP030 spelled differently (546-row scenario, scaled)', async () => {
  db.prepare(`DELETE FROM attendance_punches`).run();
  db.prepare(`DELETE FROM attendance`).run();
  clearEmployees();
  db.prepare(`DELETE FROM unmatched_punches`).run();
  const ins = db.prepare(`INSERT INTO unmatched_punches (device_sn, pin, mapped_code, timestamp, status, raw_line, source) VALUES (?, '30', 'EMP030', ?, 'IN', 'x', 'ADMS')`);
  db.transaction(() => { for (let i = 0; i < 546; i++) ins.run(SN, `2026-10-${String(1 + (i % 28)).padStart(2, '0')} ${String(8 + Math.floor(i / 28)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}:00`); })();
  const total = db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c;
  assert.ok(total > 400);
  const id = addEmp(' emp030 ', { name: 'Thirty' }); // stored with whitespace + lower case, e.g. imported by hand
  const res = await reprocessUnmatchedPunchesAsync();
  assert.equal(res.remaining, 0);
  assert.equal(res.resolved, total);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE employee_id = ?').get(id).c, total);
});

test('creating an employee auto-reprocesses unmatched punches; so does changing the code', async () => {
  db.prepare(`DELETE FROM attendance_punches`).run();
  db.prepare(`DELETE FROM attendance`).run();
  clearEmployees();
  db.prepare(`DELETE FROM unmatched_punches`).run();
  await post(`/iclock/cdata?SN=${SN}&table=ATTLOG&Stamp=1`, '41\t2026-11-02 09:00:00\t0\t1\t0\t0\n42\t2026-11-02 09:05:00\t0\t1\t0\t0\n');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL').get().c, 2);

  const created = await api('POST', '/api/employees', { body: { employee_code: 'emp41', name: 'Forty One', current_salary: 3000000 } });
  assert.equal(created.status, 201);
  await whenJobsIdle();
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL AND pin = '41'`).get().c, 0, 'PIN 41 linked');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE employee_id = ?').get(created.json.id).c, 1);

  // PIN 42 stays pending until an employee's code is changed to EMP042
  const other = await api('POST', '/api/employees', { body: { employee_code: 'ZZ-OLD', name: 'Later Fixed', current_salary: 3000000 } });
  await whenJobsIdle();
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL AND pin = '42'`).get().c, 1);
  const put = await api('PUT', `/api/employees/${other.json.id}`, { body: { employee_code: 'EMP042' } });
  assert.equal(put.status, 200);
  assert.equal(put.json.employee_code, 'EMP042');
  await whenJobsIdle();
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM unmatched_punches WHERE resolved_at IS NULL AND pin = '42'`).get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM attendance_punches WHERE employee_id = ?').get(other.json.id).c, 1);
  assert.equal((await api('PUT', `/api/employees/${other.json.id}`, { body: { employee_code: 'EMP41' } })).status, 400, 'duplicate code (any spelling of an existing exact code)');
});

test('device user import does not create a duplicate EMP030 when the employee is EMP30', () => {
  clearEmployees();
  addEmp('EMP30', { name: 'Thirty' });
  const r = importDeviceUsers([{ pin: '30', name: 'Thirty', pri: 0 }]);
  assert.equal(r.created, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM employees').get().c, 1);
});

// ---------------------------------------------------------------------------------------------
// 7. Two-way device user sync
// ---------------------------------------------------------------------------------------------
test('parsers: OPLOG delete-user records, fingerprint rows, FP rows are not users', () => {
  assert.deepEqual(parseOperlogDeletions('OPLOG 103\t1\t2026-11-01 10:00:00\t31\t0\t0\t0\r\nOPLOG 4\t0\t2026-11-01 10:00:00\t0\t0\t0\t0\r\nOPLOG 9\t1\t2026-11-01 10:01:00\t33\t0\t0\t0'), ['31', '33']);
  assert.deepEqual(parseOperlogDeletions('OPLOG 103 1 2026-11-01 10:00:00 44 0 0 0'), ['44']);
  assert.deepEqual(parseOperlogDeletions('USER PIN=1\tName=A'), []);
  const fp = parseFingerTemplates('FINGERTMP PIN=31\tFID=0\tSize=4\tValid=1\tTMP=QUJD\r\nFP PIN=31\tFID=1\tSize=4\tValid=1\tTMP=REVG\r\nUSER PIN=31\tName=X');
  assert.deepEqual(fp.map(f => [f.pin, f.fid]), [['31', '0'], ['31', '1']]);
  assert.equal(parseUserRecords('PIN=31\tFID=0\tSize=4\tValid=1\tTMP=QUJD').length, 0);
});

test('machine -> NexStaff: OPLOG delete flags "Removed from machine"; status is never changed automatically', async () => {
  clearEmployees();
  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=1`, 'USER PIN=31\tName=Alice\tPri=0\r\nUSER PIN=32\tName=Bob\tPri=0\r\nUSER PIN=33\tName=Cara\tPri=0');
  assert.ok(emp('EMP031').device_seen_at);
  assert.equal(emp('EMP031').device_pin, '31');
  assert.equal(emp('EMP031').removed_from_machine, 0);

  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=2`, 'OPLOG 103\t1\t2026-11-01 10:00:00\t31\t0\t0\t0');
  assert.equal(emp('EMP031').removed_from_machine, 1);
  assert.equal(emp('EMP031').status, 'Active', 'never automatic');
  assert.equal(emp('EMP032').removed_from_machine, 0);
  assert.ok(db.prepare(`SELECT 1 FROM audit_log WHERE action = 'employee.removed_from_machine'`).get());

  // a full USERINFO list missing PIN 32 flags it; an unknown OPLOG PIN is ignored
  await post(`/iclock/cdata?SN=${SN}&table=USERINFO`, 'USER PIN=33\tName=Cara\tPri=0');
  assert.equal(emp('EMP032').removed_from_machine, 1);
  assert.equal(emp('EMP033').removed_from_machine, 0);
  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=3`, 'OPLOG 103\t1\t2026-11-01 10:00:00\t999\t0\t0\t0');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM employees').get().c, 3);

  // partial OPERLOG USER lines are NOT a full list: nothing more is flagged
  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=4`, 'USER PIN=31\tName=Alice\tPri=0');
  assert.equal(emp('EMP033').removed_from_machine, 0);
  assert.equal(emp('EMP031').removed_from_machine, 0, 'seen on the machine again clears the flag');

  // the boss decides: confirmation = an explicit status change; keep-active just dismisses
  assert.equal(emp('EMP032').status, 'Active');
  const dismissed = await api('POST', `/api/employees/${emp('EMP033').id}/machine-removed/dismiss`);
  assert.equal(dismissed.status, 200);
  const marked = await api('PUT', `/api/employees/${emp('EMP032').id}`, { body: { status: 'Inactive' } });
  assert.equal(marked.json.status, 'Inactive');
  assert.equal(marked.json.removed_from_machine, 0);
  assert.equal((await api('POST', `/api/employees/${emp('EMP033').id}/machine-removed/dismiss`, { role: 'Staff' })).status, 403);
});

test('employees never seen on the machine, and inactive ones, are not flagged by a user list', async () => {
  clearEmployees();
  addEmp('EMP050', { name: 'Never Seen' });
  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=5`, 'USER PIN=51\tName=Seen\tPri=0\r\nUSER PIN=52\tName=SeenInactive\tPri=0');
  db.prepare(`UPDATE employees SET status = 'Inactive' WHERE employee_code = 'EMP052'`).run();
  await post(`/iclock/cdata?SN=${SN}&table=USERINFO`, 'USER PIN=99\tName=Someone\tPri=0');
  assert.equal(emp('EMP050').removed_from_machine, 0);
  assert.equal(emp('EMP052').removed_from_machine, 0);
  assert.equal(emp('EMP051').removed_from_machine, 1);
});

test('NexStaff -> machine: backup first, delete only after the backup is Done; status tracked; all audited; admin only', async () => {
  clearEmployees();
  db.prepare(`DELETE FROM adms_commands`).run();
  db.prepare(`DELETE FROM device_user_backups`).run();
  db.prepare(`DELETE FROM audit_log`).run();
  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=6`, 'USER PIN=61\tName=Dev User\tPri=0');
  const id = emp('EMP061').id;

  assert.equal((await api('POST', `/api/devices/adms/employees/${id}/remove-from-machine`, { role: 'Staff', body: {} })).status, 403);
  assert.equal((await api('GET', `/api/devices/adms/employees/${id}/sync`, { role: 'Staff' })).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM adms_commands WHERE employee_id = ?').get(id).c, 0);

  const q = await api('POST', `/api/devices/adms/employees/${id}/remove-from-machine`, { body: { sn: SN } });
  assert.equal(q.status, 202);
  const cmds = db.prepare('SELECT * FROM adms_commands WHERE employee_id = ? ORDER BY id').all(id);
  assert.deepEqual(cmds.map(c => c.command), ['DATA QUERY FINGERTMP PIN=61', 'DATA DELETE USERINFO PIN=61']);
  assert.equal(cmds[1].depends_on, cmds[0].id);
  // queueing twice does not duplicate
  assert.equal((await api('POST', `/api/devices/adms/employees/${id}/remove-from-machine`, { body: { sn: SN } })).json.alreadyQueued, true);

  // the machine polls: backup first, the delete is held back
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, `C:${cmds[0].id}:DATA QUERY FINGERTMP PIN=61`);
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, 'OK');
  const mid = (await api('GET', `/api/devices/adms/employees/${id}/sync`)).json;
  assert.deepEqual(mid.commands.map(c => [c.kind, c.status]).reverse(), [['backup', 'Sent'], ['delete', 'Pending']]);

  // templates arrive, then the result
  await post(`/iclock/querydata?SN=${SN}`, 'FINGERTMP PIN=61\tFID=0\tSize=4\tValid=1\tTMP=QUJD\r\nFINGERTMP PIN=61\tFID=6\tSize=4\tValid=1\tTMP=REVG');
  await post(`/iclock/devicecmd?SN=${SN}`, `ID=${cmds[0].id}&Return=0&CMD=DATA`);
  const rows = db.prepare('SELECT * FROM device_user_backups WHERE pin = ? ORDER BY id').all('61');
  assert.deepEqual(rows.filter(r => r.type === 'FINGERTMP').map(r => r.data), ['PIN=61\tFID=0\tSize=4\tValid=1\tTMP=QUJD', 'PIN=61\tFID=6\tSize=4\tValid=1\tTMP=REVG']);
  assert.ok(rows.every(r => r.created_at && r.pin === '61'));
  assert.ok(rows.some(r => r.type === 'USERINFO'), 'backup marker with the name');

  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, `C:${cmds[1].id}:DATA DELETE USERINFO PIN=61`);
  await post(`/iclock/devicecmd?SN=${SN}`, `ID=${cmds[1].id}&Return=0&CMD=DATA`);
  const done = (await api('GET', `/api/devices/adms/employees/${id}/sync`)).json;
  assert.deepEqual(done.commands.map(c => c.status), ['Done', 'Done']);
  assert.equal(done.hasBackup, true);

  const actions = db.prepare('SELECT action FROM audit_log').all().map(r => r.action);
  for (const a of ['adms.queue_user_backup', 'adms.queue_user_delete']) assert.ok(actions.includes(a), a);
  assert.equal(actions.filter(a => a === 'adms.command_result').length, 2);
  assert.equal(db.prepare(`SELECT "user" FROM audit_log WHERE action = 'adms.queue_user_delete'`).get().user, 'boss');
});

test('a failed backup blocks the delete (never sent)', async () => {
  db.prepare(`DELETE FROM adms_commands`).run();
  await post(`/iclock/cdata?SN=${SN}&table=OPERLOG&Stamp=7`, 'USER PIN=62\tName=Fail User\tPri=0');
  const id = emp('EMP062').id;
  await api('POST', `/api/devices/adms/employees/${id}/remove-from-machine`, { body: { sn: SN } });
  const [b, d] = db.prepare('SELECT * FROM adms_commands WHERE employee_id = ? ORDER BY id').all(id);
  await txt(`/iclock/getrequest?SN=${SN}`);
  await post(`/iclock/devicecmd?SN=${SN}`, `ID=${b.id}&Return=-1&CMD=DATA`);
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, 'OK');
  const del = db.prepare('SELECT * FROM adms_commands WHERE id = ?').get(d.id);
  assert.equal(del.status, 'Failed');
  assert.match(del.result, /Not sent/);
});

test('restore: USERINFO then FINGERTMP per template, face note, 404 without a backup, SN required when ambiguous', async () => {
  const id = emp('EMP061').id;
  db.prepare(`DELETE FROM adms_commands`).run();
  const r = await api('POST', `/api/devices/adms/employees/${id}/restore-to-machine`, { body: { sn: SN } });
  assert.equal(r.status, 202);
  assert.equal(r.json.faceNote, 'Face must be re-enrolled');
  assert.equal(r.json.templates, 2);
  const cmds = db.prepare('SELECT * FROM adms_commands WHERE employee_id = ? ORDER BY id').all(id);
  assert.equal(cmds[0].command, 'DATA UPDATE USERINFO PIN=61\tName=Dev User');
  assert.deepEqual(cmds.slice(1).map(c => c.command), [
    'DATA UPDATE FINGERTMP PIN=61\tFID=0\tSize=4\tValid=1\tTMP=QUJD',
    'DATA UPDATE FINGERTMP PIN=61\tFID=6\tSize=4\tValid=1\tTMP=REVG'
  ]);
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, `C:${cmds[0].id}:${cmds[0].command}`);
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, 'OK', 'fingerprints wait for the user to exist');
  await post(`/iclock/devicecmd?SN=${SN}`, `ID=${cmds[0].id}&Return=0&CMD=DATA`);
  assert.equal((await txt(`/iclock/getrequest?SN=${SN}`)).text, `C:${cmds[1].id}:${cmds[1].command}`);
  assert.ok(db.prepare(`SELECT 1 FROM audit_log WHERE action = 'adms.queue_user_restore'`).get());

  const none = emp('EMP062').id;
  assert.equal((await api('POST', `/api/devices/adms/employees/${none}/restore-to-machine`, { body: { sn: SN } })).status, 404);
  assert.equal((await api('POST', `/api/devices/adms/employees/${id}/restore-to-machine`, { role: 'Staff', body: { sn: SN } })).status, 403);
  assert.equal((await api('POST', `/api/devices/adms/employees/${id}/restore-to-machine`, { body: { sn: 'bad sn' } })).status, 400);
});
