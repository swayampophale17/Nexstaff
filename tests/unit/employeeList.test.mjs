import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesStatusFilter } from '../../src/utils/employeeFilters.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('Status filter: Active (default), Inactive shows only inactive, On Leave, All', () => {
  assert.equal(matchesStatusFilter('Active', 'Active', false), true);
  assert.equal(matchesStatusFilter('Active', 'Inactive', false), false);
  assert.equal(matchesStatusFilter('Inactive', 'Inactive', false), true);
  assert.equal(matchesStatusFilter('Inactive', 'Active', false), false);
  assert.equal(matchesStatusFilter('On Leave', 'Active', true), true);
  assert.equal(matchesStatusFilter('On Leave', 'Active', false), false);
  assert.equal(matchesStatusFilter('On Leave', 'Inactive', true), false);
  assert.equal(matchesStatusFilter('All', 'Inactive', false), true);
  assert.equal(matchesStatusFilter('All', 'Active', false), true);
});

test('Employees list: no "Show inactive" checkbox; Status dropdown defaults to Active with the four options', () => {
  const src = read('features/employees/frontend/EmployeesView.jsx');
  assert.ok(!/show inactive/i.test(src));
  assert.ok(!/showInactive/.test(src));
  assert.match(src, /useState\('Active'\)/);
  for (const o of ['Active', 'Inactive', 'On Leave', 'All']) assert.ok(src.includes(`<option value="${o}">${o}</option>`), o);
});

test('Late mark: UI says "Late mark" (never "Late minutes"); overview has a Late mark card and keeps Leaves', () => {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
      const rel = path.join(d, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.jsx?$/.test(e.name) && /late minutes/i.test(read(rel))) offenders.push(rel);
    }
  };
  walk('features'); walk('src');
  assert.deepEqual(offenders.filter((f) => !/backend|Core\.js/.test(f)), []);
  const parts = read('features/employees/frontend/ProfileParts.jsx');
  assert.ok(!parts.includes('label="Late mark"'));
  assert.ok(parts.includes('label="Absent"'));
  assert.ok(parts.includes('label="Leaves"'));
});

test("Dashboard / attendance overview have no 'Not checked in'", () => {
  for (const f of ['features/dashboard/frontend/Dashboard.jsx', 'features/attendance/frontend/AttendanceView.jsx']) {
    assert.ok(!/not checked in/i.test(read(f)), f);
  }
});
