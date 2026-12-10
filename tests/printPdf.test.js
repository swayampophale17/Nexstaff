import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('desktop app can save the preview as PDF: IPC handler + preload bridge + shared preview with 3 buttons', () => {
  const main = read('electron/main.js');
  assert.match(main, /ipcMain\.handle\('nexstaff:print-pdf'/);
  assert.match(main, /printToPDF\(/);
  assert.match(main, /showSaveDialog\(/);
  assert.match(read('electron/preload.cjs'), /printToPdf:.*nexstaff:print-pdf/);
  const pv = read('src/components/PrintPreview.jsx');
  for (const label of ['Print', 'Save as PDF', 'Close']) assert.ok(pv.includes(`>${label}</Button>`), label);
  // both the payslip and the review use it
  assert.match(read('features/payroll/frontend/Payslip.jsx'), /<PrintPreview/);
  assert.match(read('features/payroll/frontend/ReviewEmployee.jsx'), /<PrintPreview/);
});
