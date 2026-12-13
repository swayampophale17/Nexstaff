import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const { db, dbPath } = await import('../server/db.js');
const { createDataTransferRouter } = await import('../server/dataTransfer.js');
const { default: systemRoutes } = await import('../features/settings/backend/systemRoutes.js');
const { default: admsAdminRoutes } = await import('../features/attendance/backend/admsAdminRoutes.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { historyQueryCommand, queueHistoryForNewDevices } = await import('../features/attendance/backend/admsCommandService.js');
const { decideStamps, buildADMSOptionsResponse } = await import('../features/attendance/backend/deviceProtocol.js');
const { createUpdateRouter } = await import('../server/updateReceiver.js');

let server, base;
const dataDir = path.dirname(dbPath);
const origLog = console.log;
before(async () => {
  for (const sn of ['HIST0001', 'STAMP0001']) db.prepare(`INSERT INTO attendance_devices (device_name, device_type, ip_address, port, serial_number) VALUES (?, 'ADMS Push', '', 8888, ?)`).run('Test ' + sn, sn);
  console.log = () => {};
  const app = express();
  app.use(express.json());
  app.use('/iclock', admsRoutes);
  app.use((req, res, next) => { req.user = { username: 'admin', role: 'Super Administrator' }; next(); });
  app.use('/api/admin', createDataTransferRouter({ dataDir }));
  app.use('/api/devices/adms', admsAdminRoutes);
  app.use('/api', systemRoutes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { console.log = origLog; return new Promise((r) => server.close(r)); });

const upload = (name, body) => fetch(`${base}/api/admin/backups/upload?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body });
const json = { 'Content-Type': 'application/json' };

async function snapshotGz() {
  const tmp = path.join(os.tmpdir(), `nx-snap-${Date.now()}.sqlite`);
  await db.backup(tmp);
  const gz = zlib.gzipSync(fs.readFileSync(tmp));
  fs.rmSync(tmp, { force: true });
  return gz;
}

test('upload rejects a file that is not a SQLite database and leaves nothing behind', async () => {
  assert.equal((await upload('junk.sqlite', Buffer.from('this is not a database'))).status, 400);
  assert.equal((await upload('junk2.sqlite.gz', zlib.gzipSync(Buffer.from('still not a database')))).status, 400);
  const dir = path.join(dataDir, 'backups', 'uploaded');
  const left = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  assert.deepEqual(left.filter((f) => /junk/.test(f)), []);
});

test('upload rejects path traversal and wrong extensions', async () => {
  for (const n of ['../evil.sqlite', '..\\evil.sqlite', 'a/b.sqlite', 'x.txt', '']) {
    assert.equal((await upload(n, Buffer.from('x'))).status, 400, n);
  }
});

test('a valid gzipped database uploads, reports sha256, and /api/restore accepts uploaded/<name>', async () => {
  const gz = await snapshotGz();
  const r = await upload('laptop_test.sqlite.gz', gz);
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.fileName, 'uploaded/laptop_test.sqlite.gz');
  assert.equal(j.bytes, gz.length);
  assert.equal(j.sha256, crypto.createHash('sha256').update(gz).digest('hex'));
  assert.ok(!fs.existsSync(path.join(dataDir, 'backups', 'uploaded', 'laptop_test.sqlite.gz.part')));
  const rs = await fetch(`${base}/api/restore`, { method: 'POST', headers: json, body: JSON.stringify({ fileName: j.fileName }) });
  const rj = await rs.json();
  assert.equal(rs.status, 200, JSON.stringify(rj));
  assert.equal(rj.restoredFrom, 'uploaded/laptop_test.sqlite.gz');
  assert.equal(rj.integrityCheck, 'ok');
});

test('punch export requires a valid since and returns replayable rows', async () => {
  assert.equal((await fetch(`${base}/api/admin/punches/export?since=yesterday`)).status, 400);
  const r = await fetch(`${base}/api/admin/punches/export?since=${encodeURIComponent('2020-01-01 00:00')}`);
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.count, j.punches.length);
});

test('request-history queues DATA QUERY ATTLOG with a tab between StartTime and EndTime', async () => {
  const cmd = historyQueryCommand('2025-01-01', new Date(2026, 10, 9, 14, 5, 7));
  assert.equal(cmd, 'DATA QUERY ATTLOG StartTime=2025-01-01 00:00:00\tEndTime=2026-11-09 14:05:07');
  assert.throws(() => historyQueryCommand('01/01/2025'));
  const r = await fetch(`${base}/api/devices/adms/HIST0001/request-history`, { method: 'POST', headers: json, body: JSON.stringify({ from: '2025-01-01' }) });
  assert.equal(r.status, 202);
  const row = db.prepare(`SELECT * FROM adms_commands WHERE sn = 'HIST0001' AND kind = 'history'`).get();
  assert.match(row.command, /^DATA QUERY ATTLOG StartTime=2025-01-01 00:00:00\tEndTime=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(db.prepare(`SELECT request_full_history AS f FROM adms_device_state WHERE sn = 'HIST0001'`).get().f, 1);
  assert.equal((await fetch(`${base}/api/devices/adms/HIST0001/request-history`, { method: 'POST', headers: json, body: JSON.stringify({ from: 'x' }) })).status, 400);
});

test('a rejected history command queues CHECK as the fallback', async () => {
  const sn = 'HIST0001';
  const id = db.prepare(`SELECT id FROM adms_commands WHERE sn = ? AND kind = 'history'`).get(sn).id;
  await fetch(`${base}/iclock/getrequest?SN=${sn}`);
  await fetch(`${base}/iclock/devicecmd?SN=${sn}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: `ID=${id}&Return=-1&CMD=DATA` });
  assert.ok(db.prepare(`SELECT * FROM adms_commands WHERE sn = ? AND command = 'CHECK'`).get(sn), 'CHECK queued');
});

test('stamp decision: 0 for no stored stamp or an explicit history request, stored stamp otherwise', () => {
  assert.deepEqual(decideStamps({}), { attlogStamp: '0', operlogStamp: '0' });
  assert.deepEqual(decideStamps({ attlogStamp: '9999', operlogStamp: '88' }), { attlogStamp: '9999', operlogStamp: '88' });
  assert.deepEqual(decideStamps({ attlogStamp: '9999', operlogStamp: '88', fullHistory: true }), { attlogStamp: '0', operlogStamp: '0' });
  const body = buildADMSOptionsResponse('NEWSN', {});
  assert.match(body, /ATTLOGStamp=0\r\n/);
  assert.match(body, /OPERLOGStamp=0\r\n/);
  assert.match(body, /TransFlag=TransData AttLog/);
});

test('handshake: new SN gets stamp 0; after a batch the real stamp is echoed; a history request resets it to 0', async () => {
  const sn = 'STAMP0001';
  const hs = async () => (await fetch(`${base}/iclock/cdata?SN=${sn}&options=all`)).text();
  const push = (stamp, ts) => fetch(`${base}/iclock/cdata?SN=${sn}&table=ATTLOG&Stamp=${stamp}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: `1\t${ts}\t0\t1\n` });
  assert.match(await hs(), /ATTLOGStamp=0\r\n/);
  await push(777, '2026-11-08 09:00:00');
  assert.match(await hs(), /ATTLOGStamp=777\r\n/);
  db.prepare(`UPDATE adms_device_state SET request_full_history = 1 WHERE sn = ?`).run(sn);
  assert.match(await hs(), /ATTLOGStamp=0\r\n/);
  await push(778, '2026-11-08 09:30:00');
  assert.match(await hs(), /ATTLOGStamp=778\r\n/);
});

test('on start, a device that never delivered punches gets a history request (once)', () => {
  db.prepare(`INSERT INTO adms_device_state (sn, last_seen) VALUES ('NEWBOX01', ?)`).run(new Date().toISOString());
  assert.ok(queueHistoryForNewDevices().some((c) => c.sn === 'NEWBOX01'));
  assert.equal(queueHistoryForNewDevices().filter((c) => c.sn === 'NEWBOX01').length, 0);
});

test('last-push.json "applying" becomes "done" at start when the installed version is the pushed one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-lp-'));
  const f = path.join(dir, 'updates', 'last-push.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ version: '1.2.0', at: new Date().toISOString(), state: 'applying' }));
  createUpdateRouter({ dataDir: dir, getVersion: () => '1.1.9' });
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).state, 'applying');
  createUpdateRouter({ dataDir: dir, getVersion: () => '1.2.0' });
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(s.state, 'done');
  assert.ok(s.completedAt);
});
