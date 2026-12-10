import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { postShowWindow, appendLaunchLog, hasFlag } from '../electron/launchLog.js';

test('hasFlag is case-insensitive and tolerates bad input', () => {
  assert.equal(hasFlag(['a', '--HIDDEN'], '--hidden'), true);
  assert.equal(hasFlag(['a'], '--hidden'), false);
  assert.equal(hasFlag(undefined, '--hidden'), false);
});

test('appendLaunchLog appends lines to app.log', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nxlog-'));
  appendLaunchLog(path.join(dir, 'logs'), 'one');
  appendLaunchLog(path.join(dir, 'logs'), 'two');
  const lines = fs.readFileSync(path.join(dir, 'logs', 'app.log'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /two$/);
});

test('postShowWindow resolves with status, and with an error when nothing listens', async () => {
  let hit = '';
  const srv = http.createServer((req, res) => { hit = req.method + ' ' + req.url; res.end('{}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  assert.deepEqual(await postShowWindow(port), { ok: true, status: 200 });
  assert.equal(hit, 'POST /api/local/show-window');
  await new Promise((r) => srv.close(r));
  const bad = await postShowWindow(port);
  assert.equal(bad.ok, false);
});
