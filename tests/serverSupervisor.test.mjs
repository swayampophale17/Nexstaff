import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServerSupervisor } from '../electron/serverSupervisor.js';

function fakeFork({ hung = false } = {}) {
  const made = [];
  const fork = () => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.killed = false;
    c.postMessage = () => { if (!hung) setImmediate(() => c.emit('exit', 0)); };
    c.kill = () => { c.killed = true; setImmediate(() => c.emit('exit', 1)); };
    made.push(c);
    return c;
  };
  return { fork, made };
}
const quiet = { log() {}, error() {} };

test('restarts a crashed server, at most 3 times per minute', async () => {
  const { fork, made } = fakeFork();
  let gaveUp = false;
  const sup = createServerSupervisor({ fork, log: quiet, restartDelayMs: 1, onGiveUp: () => { gaveUp = true; } });
  sup.start();
  for (let i = 0; i < 4; i++) {
    made.at(-1).emit('exit', 1);
    await new Promise(r => setTimeout(r, 15));
  }
  assert.equal(made.length, 4); // 1 start + 3 restarts
  assert.equal(gaveUp, true);
});

test('forwards server output line by line', () => {
  const { fork, made } = fakeFork();
  const lines = [];
  const sup = createServerSupervisor({ fork, log: { log: (l) => lines.push(l), error() {} } });
  sup.start();
  made[0].stdout.emit('data', Buffer.from('hello\nwor'));
  made[0].stdout.emit('data', Buffer.from('ld\n'));
  assert.deepEqual(lines, ['[Server] hello', '[Server] world']);
});

test('stop() kills a hung server that ignores the shutdown message, and does not restart it', async () => {
  const { fork, made } = fakeFork({ hung: true });
  const sup = createServerSupervisor({ fork, log: quiet, restartDelayMs: 1 });
  sup.start();
  await sup.stop(30);
  assert.equal(made[0].killed, true);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(made.length, 1);
  assert.equal(sup.running, false);
});