import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeConnection, parseDeviceOptions, parseInfoParam, describePunch, cleanIp, parseStoredTime, isReceiving
} from '../../features/attendance/backend/deviceStatusLogic.js';
import { formatDateTime, parseServerDate } from '../../src/utils/formatters.js';
import { ADMS_OPTION_VALUES } from '../../features/attendance/backend/deviceProtocol.js';

const NOW = Date.parse('2026-11-08T04:00:00Z');

test('connection: Connected within 2 minutes, Disconnected after, Waiting with no row', () => {
  assert.equal(computeConnection('2026-11-08T03:58:30.000Z', NOW).status, 'Connected');
  assert.equal(computeConnection('2026-11-08T03:57:00.000Z', NOW).status, 'Disconnected');
  assert.equal(computeConnection(null, NOW).status, 'Connecting / Waiting');
  assert.equal(computeConnection('2026-11-08 03:59:00', NOW).isAlive, true); // legacy SQLite UTC form
});

test('stored time and receiving window', () => {
  assert.equal(parseStoredTime('2026-11-08 04:01:55'), Date.parse('2026-11-08T04:01:55Z'));
  assert.equal(isReceiving('2026-11-08T03:59:00Z', NOW), true);
  assert.equal(isReceiving(null, NOW), false);
});

test('table=options body: model and counts', () => {
  const o = parseDeviceOptions('~DeviceName=x2008,MAC=00:11,UserCount=12,TransactionCount=3400\n~OEMVendor=eSSL');
  assert.deepEqual(o, { deviceName: 'x2008', userCount: 12, transactionCount: 3400 });
  assert.equal(parseDeviceOptions('').deviceName, null);
  assert.deepEqual(parseInfoParam('Ver 6.60,3,5,120,192.168.1.50'), { userCount: 3, transactionCount: 120 });
});

test('punch label and ip cleaning', () => {
  assert.equal(describePunch({ employeeCode: 'EMP001' }), 'EMP001');
  assert.equal(describePunch({ pin: '7' }), 'unmatched PIN 7');
  assert.equal(cleanIp('::ffff:192.168.1.50'), '192.168.1.50');
  assert.equal(cleanIp('::1'), null);
});

test('formatDateTime treats zone-less SQL time as UTC and renders in the target zone', () => {
  assert.equal(parseServerDate('2026-11-08 04:01:55').toISOString(), '2026-11-08T04:01:55.000Z');
  const out = formatDateTime('2026-11-08 04:01:55', { timeZone: 'Asia/Kolkata' });
  assert.match(out, /08 Nov 2026/);
  assert.match(out, /9:31 AM/);
  assert.equal(formatDateTime('2026-11-08T04:01:55Z', { timeZone: 'Asia/Kolkata' }), out);
  assert.equal(formatDateTime('2026-11-08'), '2026-11-08');
  assert.equal(formatDateTime(null), '—');
});

test('options response asks the machine to retry quickly', () => {
  assert.equal(ADMS_OPTION_VALUES.ErrorDelay, 5);
  assert.ok(ADMS_OPTION_VALUES.Delay <= 10);
});

test('connected derives from last_seen of ANY request (getrequest included), 120 s window', async () => {
  const { computeConnection, secondsSince, HEARTBEAT_TIMEOUT_MS } = await import('../../features/attendance/backend/deviceStatusLogic.js');
  const now = Date.parse('2026-11-09T06:00:00.000Z');
  assert.equal(computeConnection('2026-11-09T05:59:53.000Z', now).status, 'Connected');
  assert.equal(computeConnection(new Date(now - HEARTBEAT_TIMEOUT_MS - 1000).toISOString(), now).status, 'Disconnected');
  assert.equal(computeConnection(null, now).status, 'Connecting / Waiting');
  assert.equal(secondsSince('2026-11-09T05:59:53.000Z', now), 7);
  assert.equal(secondsSince('2026-11-09 05:59:53', now), 7);
  assert.equal(secondsSince(null, now), null);
});

test('diagnoseCheck: connected / unreachable / silent', async () => {
  const { diagnoseCheck } = await import('../../features/attendance/backend/deviceStatusLogic.js');
  assert.equal(diagnoseCheck({ reachable: true, lastSeenSecondsAgo: 7, pollIntervalSeconds: 10 }).state, 'connected');
  const off = diagnoseCheck({ reachable: false, lastSeenSecondsAgo: 900 });
  assert.equal(off.state, 'unreachable');
  assert.match(off.hint, /off or different network/);
  const silent = diagnoseCheck({ reachable: true, lastSeenSecondsAgo: null });
  assert.equal(silent.state, 'silent');
  assert.match(silent.hint, /Cloud Server IP:port/);
});
