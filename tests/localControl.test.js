import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLocalRouter, isLoopbackAddress } from '../server/localControl.js';
import { isElevatedFromWhoami, shouldRelaunchDeElevated } from '../electron/elevation.js';

test('isLoopbackAddress', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopbackAddress(a), true);
  for (const a of ['192.168.1.5', '::ffff:10.0.0.2', '', undefined]) assert.equal(isLoopbackAddress(a), false);
});

async function post(remote) {
  let shown = 0;
  const app = express();
  app.use((req, _res, next) => { if (remote) Object.defineProperty(req.socket, 'remoteAddress', { value: remote, configurable: true }); next(); });
  app.use('/api/local', createLocalRouter({ onShowWindow: () => { shown++; return true; } }));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/local/show-window`, { method: 'POST' });
  srv.close();
  return { status: res.status, shown };
}
test('show-window: loopback accepted', async () => { assert.deepEqual(await post(null), { status: 200, shown: 1 }); });
test('show-window: non-loopback rejected', async () => { assert.deepEqual(await post('192.168.1.9'), { status: 403, shown: 0 }); });

test('elevation helpers', () => {
  assert.equal(isElevatedFromWhoami('Mandatory Label\High Mandatory Level  Label  S-1-16-12288'), true);
  assert.equal(isElevatedFromWhoami('Medium Mandatory Level S-1-16-8192'), false);
  assert.equal(shouldRelaunchDeElevated({ elevated: true, argv: ['a', '--from-installer'] }), true);
  assert.equal(shouldRelaunchDeElevated({ elevated: true, argv: ['a'] }), false);
  assert.equal(shouldRelaunchDeElevated({ elevated: false, argv: ['--from-installer'] }), false);
});
