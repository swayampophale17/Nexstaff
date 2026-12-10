import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readOwner, recordOwnerIfMissing, shouldBlockLaunch, isNonOwner, writeOwnerAllowFlag } from '../server/ownerAccount.js';

const tmp = () => fs.mkdtempSync(path.join(process.env.NEXSTAFF_TEST_TMP || os.tmpdir(), 'owner-'));

test('owner record is written once and never overwritten', () => {
  const dir = path.join(tmp(), 'NexStaff');
  const a = recordOwnerIfMissing(dir, { username: 'Admin', session: 'Console', hostname: 'PC1' });
  assert.equal(a.username, 'Admin');
  assert.equal(a.allowOtherAccounts, true);
  const b = recordOwnerIfMissing(dir, { username: 'Other' });
  assert.equal(b.username, 'Admin');
  assert.equal(readOwner(dir).username, 'Admin');
});

test('launch decisions for a different Windows account', () => {
  const dir = path.join(tmp(), 'NexStaff');
  const owner = recordOwnerIfMissing(dir, { username: 'Admin' });
  assert.equal(isNonOwner(owner, 'admin'), false);          // same account, case-insensitive
  assert.equal(isNonOwner(owner, 'Guest'), true);
  assert.equal(shouldBlockLaunch(owner, 'Guest', false), false); // switch on: window only (server must be running)
  assert.equal(writeOwnerAllowFlag(false, dir), true);
  const off = readOwner(dir);
  assert.equal(shouldBlockLaunch(off, 'Guest', false), true);   // switch off: "owner's desk" dialog
  assert.equal(shouldBlockLaunch(off, 'ADMIN', false), false);  // owner is never blocked
  assert.equal(isNonOwner(null, 'Guest'), false);               // no record yet: first run is the owner
  assert.equal(writeOwnerAllowFlag(true, path.join(tmp(), 'none')), false);
});
