import assert from 'node:assert/strict';
import { finiteOr, nextEmployeeCode, monthToStartDate } from '../../src/utils/appHelpers.js';
assert.equal(finiteOr(0, 5), 0);
assert.equal(finiteOr('0', 5), 0);
assert.equal(finiteOr(null, 5), 5);
assert.equal(finiteOr(undefined, 5), 5);
assert.equal(finiteOr('abc', 5), 5);
assert.equal(finiteOr('', 5), 5);
assert.equal(finiteOr(12.5, 5), 12.5);
assert.equal(nextEmployeeCode([]), 'EMP001');
assert.equal(nextEmployeeCode([{ employee_code: 'EMP001' }, { employee_code: 'EMP005' }]), 'EMP006');
assert.equal(nextEmployeeCode([{ employee_code: 'EMP002' }]), 'EMP003'); // length+1 would collide
assert.equal(nextEmployeeCode([{ employee_code: 'X' }, { employee_code: 'EMP099' }]), 'EMP100');
assert.equal(monthToStartDate('2026-10'), '2026-10-01');
assert.equal(monthToStartDate('2026-10-15'), '2026-10-15');
console.log('appHelpers tests OK');
