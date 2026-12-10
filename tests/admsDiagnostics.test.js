import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';

const { stripAspx, isTlsHandshake, isLoopbackIp, createAdmsLogger } = await import('../server/admsDiagnostics.js');
const { default: admsRoutes } = await import('../features/attendance/backend/admsRoutes.js');

test('stripAspx maps .aspx handler paths case-insensitively and keeps the query', () => {
  assert.equal(stripAspx('/cdata.aspx?SN=1&options=all'), '/cdata?SN=1&options=all');
  assert.equal(stripAspx('/GetRequest.ASPX'), '/GetRequest');
  assert.equal(stripAspx('/devicecmd.aspx'), '/devicecmd');
  assert.equal(stripAspx('/cdata?SN=a.aspx'), '/cdata?SN=a.aspx');
  assert.equal(stripAspx('/cdata'), '/cdata');
});

test('TLS handshake and loopback detection', () => {
  assert.equal(isTlsHandshake(Buffer.from([0x16, 0x03, 0x01, 0x02])), true);
  assert.equal(isTlsHandshake(Buffer.from('GET / HTTP/1.1')), false);
  assert.equal(isTlsHandshake(Buffer.from([0x16])), false);
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('192.168.1.50'), false);
});

test('logger rotates and tails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adms-log-'));
  const lg = createAdmsLogger({ dir, maxBytes: 200, keep: 2, echo: false });
  for (let i = 0; i < 20; i++) lg.log(`line ${i} ${'x'.repeat(40)}`);
  assert.ok(fs.existsSync(path.join(dir, 'adms.log.1')));
  assert.ok(!fs.existsSync(path.join(dir, 'adms.log.3')));
  const t = lg.tail(3);
  assert.equal(t.length, 3);
  assert.match(t[2], /line 19/);
  fs.rmSync(dir, { recursive: true, force: true });
});

let server, base;
before(async () => {
  const app = express();
  app.use('/iclock', admsRoutes);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => server.close(r)));

test('/iclock/cdata.aspx and /iclock/getrequest.aspx reach the ADMS handlers', async () => {
  const log = console.log; console.log = () => {};
  try {
    const a = await fetch(`${base}/iclock/cdata.aspx?SN=ASPX1&options=all`);
    const body = await a.text();
    assert.equal(a.status, 200);
    assert.match(body, /GET OPTION FROM: ASPX1/);
    const b = await fetch(`${base}/iclock/GetRequest.aspx?SN=ASPX1`);
    assert.equal(b.status, 200);
  } finally { console.log = log; }
});
