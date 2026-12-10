import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeMachineLine, machineLogRows } from '../src/utils/machineLog.js';

const L = (m) => `[2026-11-22T10:00:00.000Z] ${m}`;

test('machine log: plain-language rows, app traffic dropped', () => {
  const lines = [
    L('GET /api/employees ip=192.168.1.5 content-type=- length=0 status=200'),
    L('GET /iclock/getrequest?SN=ABC ip=192.168.1.9 content-type=- length=0 status=200'),
    L('POST /iclock/cdata?SN=ABC&table=ATTLOG&Stamp=1 ip=192.168.1.9 status=200 body="7\t2026-11-22 09:01:02\t0\t1 8\t2026-11-22 09:05:00\t0\t1"'),
    L('POST /iclock/cdata?SN=ABC&table=OPERLOG ip=192.168.1.9 status=200 body="USER PIN=7 Name=Asha"'),
    L('POST /iclock/devicecmd?SN=ABC ip=192.168.1.9 status=200'),
    L('SERVER_START pid=1 port=8888'),
    L('HISTORY_ROWS sn=ABC stored=12 (duplicates are skipped)'),
  ];
  const rows = machineLogRows(lines);
  assert.deepEqual(rows.map((r) => r.text), ['12 old punches saved', 'Server started', 'Command done', 'Users imported', '2 punches received', 'Machine checked in']);
  assert.equal(describeMachineLine(lines[0]), null);
  assert.ok(rows[0].raw.includes('HISTORY_ROWS'));
});
