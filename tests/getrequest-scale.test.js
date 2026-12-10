import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db } = await import('../server/db.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');
const { bumpPunchSummary } = await import('../features/attendance/backend/deviceStateService.js');

let server, base;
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

test('with 70k unmatched punches stored, device requests (getrequest, handshake) answer in under 100 ms', async () => {
  const SN = 'SCALE001';
  const ins = db.prepare(`INSERT INTO unmatched_punches (device_sn, device_id, pin, mapped_code, timestamp, status, raw_line, source)
    VALUES (?, NULL, ?, NULL, ?, 'IN', 'raw', 'eSSL MB160 ADMS Push')`);
  db.transaction(() => {
    for (let i = 0; i < 70000; i++) ins.run(SN, String(1 + (i % 700)), new Date(Date.UTC(2025, 0, 1) + i * 60000).toISOString().slice(0, 19).replace('T', ' '));
  })();
  bumpPunchSummary(70000, { ts: '2025-01-28 23:59:59', pin: '1' });
  db.prepare(`INSERT INTO adms_commands (sn, command, status) VALUES (?, 'DATA QUERY USERINFO', 'Pending')`).run(SN);

  await fetch(`${base}/iclock/getrequest?SN=${SN}`); // warm up (also hands out the pending command)
  const timed = async (url) => { const t = performance.now(); const r = await fetch(base + url); await r.text(); return performance.now() - t; };
  for (const url of [`/iclock/getrequest.aspx?SN=${SN}`, `/iclock/getrequest?SN=${SN}`, `/iclock/cdata?SN=${SN}&options=all`, `/iclock/status`]) {
    const ms = await timed(url);
    assert.ok(ms < 100, `${url} took ${ms.toFixed(1)} ms`);
  }
});