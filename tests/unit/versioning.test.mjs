import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVersion, compareVersions, isUpgrade, needsPreupgradeBackup, parseChangelog, changelogEntry, whatsNewText } from '../../server/versionLogic.js';

test('compareVersions orders numerically', () => {
  assert.equal(compareVersions('1.0.0', '1.1.0'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  assert.equal(compareVersions('v1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('x', '1.0.0'), null);
  assert.deepEqual(parseVersion('1.2.3-beta'), [1, 2, 3]);
});

test('upgrade detection and pre-update backup trigger', () => {
  assert.equal(isUpgrade('1.0.0', '1.1.0'), true);
  assert.equal(isUpgrade('1.1.0', '1.1.0'), false);
  assert.equal(isUpgrade('1.1.0', '1.0.0'), false);
  assert.equal(isUpgrade(undefined, '1.1.0'), false);
  assert.equal(needsPreupgradeBackup('1.0.0', '1.1.0'), true);
  assert.equal(needsPreupgradeBackup('1.0.0', '1.1.0', '1.1.0'), false);
  assert.equal(needsPreupgradeBackup('1.1.0', '1.1.0'), false);
  assert.equal(needsPreupgradeBackup(null, '1.1.0'), false);
});

const SAMPLE = '# Changelog\r\n\r\n## 1.1.0 - 2026-11-08\r\nIntro line\r\n- one\r\n- two\r\n\r\n## 1.0.0\r\n- first\r\n';

test('parseChangelog splits sections', () => {
  const s = parseChangelog(SAMPLE);
  assert.deepEqual(s.map((x) => x.version), ['1.1.0', '1.0.0']);
  assert.equal(s[0].date, '2026-11-08');
  assert.equal(s[1].date, null);
  assert.deepEqual(s[0].lines, ['Intro line', '- one', '- two']);
  assert.equal(changelogEntry(SAMPLE, '1.2.0'), null);
  assert.deepEqual(parseChangelog(''), []);
});

test('whatsNewText uses the top section', () => {
  const t = whatsNewText(SAMPLE);
  assert.match(t, /^NexStaff 1\.1\.0 \(2026-11-08\)/);
  assert.match(t, /- two/);
  assert.doesNotMatch(t, /first/);
  assert.equal(whatsNewText(SAMPLE, '9.9.9'), null);
});
