import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { whenJobsIdle } = await import('../server/jobs.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { getAdmsDeviceStatus } = await import('../features/attendance/backend/deviceStateService.js');
const { takeNextCommand, queueUserImport } = await import('../features/attendance/backend/admsCommandService.js');

let server, base;
const SN = 'DEMO0000001';
const o = { log: console.log, warn: console.warn, err: console.error };
before(async () => {
  console.log = console.warn = console.error = () => {};
  const app = express();
  app.use('/iclock', admsRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  console.log = o.log; console.warn = o.warn; console.error = o.err;
  await new Promise(r => server.close(r));
});

test('no device yet: Connecting / Waiting', () => {
  assert.equal(getAdmsDeviceStatus().status, 'Connecting / Waiting');
});

test('.aspx handshake marks Connected with SN and path, persisted in the DB', async () => {
  await fetch(`${base}/iclock/cdata.aspx?SN=${SN}&options=all&pushver=2.4.1`);
  const s = getAdmsDeviceStatus();
  assert.equal(s.status, 'Connected');
  assert.equal(s.serialNumber, SN);
  assert.match(s.lastRequestType, /GET \/iclock\/cdata\.aspx/);
  assert.ok(db.prepare('SELECT last_seen FROM adms_device_state WHERE sn = ?').get(SN).last_seen);
});

test('table=options stores model and counts', async () => {
  await fetch(`${base}/iclock/cdata.aspx?SN=${SN}&table=options`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '~DeviceName=x2008,UserCount=5,TransactionCount=900'
  });
  const s = getAdmsDeviceStatus();
  assert.equal(s.deviceName, 'x2008');
  assert.equal(s.userCount, 5);
  assert.equal(s.transactionCount, 900);
  assert.match(s.lastRequestType, /table=options/);
});

test('unmatched punches count as last punch and sync progress', async () => {
  await fetch(`${base}/iclock/cdata.aspx?SN=${SN}&table=ATTLOG&Stamp=9999`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '7\t2026-11-07 09:00:00\t0\t1\t0\t0\n'
  });
  await whenJobsIdle();
  const s = getAdmsDeviceStatus();
  assert.equal(s.lastPunch.label, 'unmatched PIN 7');
  assert.equal(s.sync.receivedCount, 1);
  assert.equal(s.sync.receiving, true);
  assert.equal(s.sync.latestTimestamp, '2026-11-07 09:00:00');
});

test('status goes Disconnected after 2 minutes and Connected on the next request (restart-safe)', async () => {
  db.prepare(`UPDATE adms_device_state SET last_seen = ? WHERE sn = ?`).run(new Date(Date.now() - 300000).toISOString(), SN);
  assert.equal(getAdmsDeviceStatus().status, 'Disconnected');
  await fetch(`${base}/iclock/getrequest.aspx?SN=${SN}`);
  assert.equal(getAdmsDeviceStatus().status, 'Connected');
});

test('Sent command not acknowledged within 5 minutes is re-sent', () => {
  db.prepare(`DELETE FROM adms_commands`).run();
  const c = queueUserImport(SN).command;
  assert.equal(takeNextCommand(SN), `C:${c.id}:${c.command}`);
  assert.equal(takeNextCommand(SN), null); // fresh Sent: not repeated
  db.prepare(`UPDATE adms_commands SET sent_at = datetime('now', '-6 minutes') WHERE id = ?`).run(c.id);
  assert.equal(takeNextCommand(SN), `C:${c.id}:${c.command}`);
});
