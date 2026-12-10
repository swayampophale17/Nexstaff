import assert from 'node:assert/strict';
import { ruleExists, elevatedCommand, addRuleElevated, shouldAsk } from '../../electron/firewall.js';

const fake = (state) => (file, args, _o, cb) => {
  if (file === 'netsh') return state.exists ? cb(null, 'Rule Name: NexStaff 8888\r\nEnabled: Yes', '') : cb(Object.assign(new Error('x'), { code: 1 }), 'No rules match the specified criteria.', '');
  state.ran = Buffer.from(args[args.length - 1], 'base64').toString('utf16le');
  state.exists = state.allow;
  return cb(null, '', '');
};
assert.equal(await ruleExists(fake({ exists: true })), true);
assert.equal(await ruleExists(fake({ exists: false })), false);
const cmd = elevatedCommand();
assert.match(cmd, /Start-Process cmd -Verb RunAs/);
assert.match(cmd, /delete rule name="NexStaff 8888"/);
assert.match(cmd, /add rule name="NexStaff 8888" dir=in action=allow protocol=TCP localport=8888 profile=any/);
const s1 = { exists: false, allow: true };
assert.deepEqual(await addRuleElevated(fake(s1)), { ok: true });
assert.match(s1.ran, /RunAs/);
assert.equal((await addRuleElevated(fake({ exists: false, allow: false }))).ok, false);
assert.equal(await shouldAsk({ platform: 'win32', remembered: false, execFile: fake({ exists: false }) }), true);
assert.equal(await shouldAsk({ platform: 'win32', remembered: true, execFile: fake({ exists: false }) }), false);
assert.equal(await shouldAsk({ platform: 'win32', remembered: false, execFile: fake({ exists: true }) }), false);
assert.equal(await shouldAsk({ platform: 'linux', remembered: false, execFile: fake({ exists: false }) }), false);
