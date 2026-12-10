import test from 'node:test';
import assert from 'node:assert/strict';
import { decideStartupMode } from '../src/utils/startupAuth.js';

test('no token -> login', () => {
  assert.equal(decideStartupMode({ hasToken: false, isElectron: true, bootId: 'a', storedBootId: 'a' }), 'login');
  assert.equal(decideStartupMode({ hasToken: false, isElectron: false }), 'login');
});
test('electron same boot resumes, different/missing requires password', () => {
  assert.equal(decideStartupMode({ hasToken: true, isElectron: true, bootId: 'a', storedBootId: 'a' }), 'resume');
  assert.equal(decideStartupMode({ hasToken: true, isElectron: true, bootId: 'b', storedBootId: 'a' }), 'require-password');
  assert.equal(decideStartupMode({ hasToken: true, isElectron: true, bootId: 'b', storedBootId: '' }), 'require-password');
  assert.equal(decideStartupMode({ hasToken: true, isElectron: true, bootId: '', storedBootId: '' }), 'require-password');
});
test('browser with token resumes', () => {
  assert.equal(decideStartupMode({ hasToken: true, isElectron: false, bootId: '', storedBootId: '' }), 'resume');
});
