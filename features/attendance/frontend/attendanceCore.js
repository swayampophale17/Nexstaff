import { apiRequest } from '../../../src/config/api';

/**
 * Centralized Attendance Core Engine
 * Attendance file import (TXT/CSV/DAT) via the backend REST API, ZKTeco attlog conversion,
 * server-side list helpers, real monthly summaries, schedule calculation, and leave evaluation.
 */

// 1a. Convert ZKTeco USB-export `attlog.dat` lines (tab-separated: PIN, datetime, verify, status, workcode, ...)
// into a line format the backend parser (parsePDFText) understands. The parser cannot read 1-2 digit
// numeric PINs, so the PIN is mapped exactly like the device push does
// (deviceProtocol.mapHardwareUserIdToEmployeeCode): numeric N -> EMP + zero-pad 3; EMPxxx kept; others upper-cased.
// Status column (4th field): 1, 2, 5 -> OUT, otherwise IN. Lines that are not attlog format pass through unchanged.
export function mapPinToEmployeeCode(pin) {
  const clean = String(pin ?? '').trim();
  if (!clean) return '';
  if (/^\d+$/.test(clean)) return `EMP${String(parseInt(clean, 10)).padStart(3, '0')}`;
  return clean.toUpperCase();
}

const ATTLOG_LINE = /^\s*(\S+)\t\s*(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}(?::\d{2})?)\s*(?:\t(.*))?$/;

export function convertAttlogToText(rawText) {
  if (typeof rawText !== 'string') return { text: '', converted: 0 };
  let converted = 0;
  const lines = rawText.replace(/^﻿/, '').split(/\r?\n/).map((line) => {
    const m = line.match(ATTLOG_LINE);
    if (!m) return line;
    const code = mapPinToEmployeeCode(m[1]);
    if (!code) return line;
    const fields = (m[3] || '').split('\t');
    const status = (fields[1] ?? '').trim();
    const dir = status === '1' || status === '2' || status === '5' ? 'OUT' : 'IN';
    converted++;
    return `${code} ${m[2].replace(/\s+/, ' ')} ${dir}`;
  });
  return { text: lines.join('\n'), converted };
}

export const SUPPORTED_IMPORT_EXTENSIONS = ['.txt', '.csv', '.dat'];

// 1b. Read a .txt/.csv/.dat file and send its text to the backend (POST /attendance/pdf-import).
// Returns the server response untouched (real counts). PDF is rejected: no text extraction available yet.
export async function importAttendanceFile(file) {
  if (!file) throw new Error('No file selected.');
  const name = file.name || 'attendance.txt';
  const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (ext === '.pdf') {
    throw new Error('PDF import is not supported yet. Please export the attendance report as CSV or TXT (or use the device attlog.dat) and import that instead.');
  }
  if (!SUPPORTED_IMPORT_EXTENSIONS.includes(ext)) {
    throw new Error(`Unsupported file type "${ext || name}". Use a .txt, .csv or .dat file.`);
  }
  const raw = await file.text();
  if (!raw.trim()) throw new Error('The selected file is empty.');
  const { text } = convertAttlogToText(raw);
  return apiRequest('/attendance/pdf-import', 'POST', { pdfText: text, fileName: name });
}

// Text-payload variant, kept because AppContext imports it. `pdfContent` must already be a string.
export async function parseAttendancePdf(pdfContent, fileName = 'attendance.txt') {
  if (!pdfContent || typeof pdfContent !== 'string' || !pdfContent.trim()) {
    throw new Error('Attendance file content is empty or invalid.');
  }
  const { text } = convertAttlogToText(pdfContent);
  return apiRequest('/attendance/pdf-import', 'POST', { pdfText: text, fileName });
}

// 1c. Server-side lists
export const fetchImportHistory = () => apiRequest('/attendance/import-history', 'GET');
export const fetchUnmatchedPunches = () => apiRequest('/attendance/unmatched', 'GET');
export const reprocessUnmatched = () => apiRequest('/attendance/unmatched/reprocess', 'POST');

// Group unresolved punches by mapped code (fall back to PIN), most punches first
export function groupUnmatchedByCode(rows = []) {
  const map = new Map();
  for (const r of rows) {
    const key = r.mapped_code || r.pin || 'UNKNOWN';
    let g = map.get(key);
    if (!g) { g = { code: key, pins: new Set(), count: 0, latest: null, earliest: null }; map.set(key, g); }
    g.count++;
    if (r.pin) g.pins.add(r.pin);
    if (r.timestamp && (!g.latest || r.timestamp > g.latest)) g.latest = r.timestamp;
    if (r.timestamp && (!g.earliest || r.timestamp < g.earliest)) g.earliest = r.timestamp;
  }
  return [...map.values()]
    .map((g) => ({ ...g, pins: [...g.pins] }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

// Real per-employee monthly summary from attendance rows (no invented figures)
export function summarizeMonth(records = [], employees = [], month) {
  const byId = new Map();
  const byCode = new Map();
  for (const e of employees) {
    if (e.id != null) byId.set(e.id, e);
    const c = e.employee_code || e.employeeId;
    if (c) byCode.set(c, e);
  }
  const rows = records.filter((r) => typeof r.date === 'string' && r.date.startsWith(`${month}-`));
  const groups = new Map();
  for (const r of rows) {
    const emp = byId.get(r.employee_id) || byCode.get(r.employee_code);
    const key = emp ? `e${emp.id}` : `x${r.employee_id ?? r.employee_code ?? 'unknown'}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        name: emp?.name || null,
        code: emp?.employee_code || emp?.employeeId || r.employee_code || null,
        present: 0, half: 0, absentLeave: 0, hours: 0, hoursKnown: false, first: null, last: null
      };
      groups.set(key, g);
    }
    if (r.status === 'Present') g.present++;
    else if (r.status === 'Half Day') g.half++;
    else g.absentLeave++;
    const h = Number(r.worked_hours ?? r.total_hours);
    if (Number.isFinite(h) && h > 0) { g.hours += h; g.hoursKnown = true; }
    if (r.check_in) {
      const t = `${r.date} ${r.check_in}`;
      if (!g.first || t < g.first) g.first = t;
      if (!g.last || t > g.last) g.last = t;
    }
    if (r.check_out) {
      const t = `${r.date} ${r.check_out}`;
      if (!g.last || t > g.last) g.last = t;
    }
  }
  return [...groups.values()]
    .map((g) => ({ ...g, hours: g.hoursKnown ? Math.round(g.hours * 10) / 10 : null }))
    .sort((a, b) => (a.name || a.code || '~').localeCompare(b.name || b.code || '~'));
}

// 2. Schedule & Working Days Evaluator
export function getWorkingDaysInMonth(targetMonth, config) {
  const [year, month] = targetMonth.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  let workingDays = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const date = new Date(year, month - 1, d);
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayName = dayNames[date.getDay()];
    const sched = config?.workingSchedule?.[dayName] || { enabled: true, type: 'Full Day' };

    if (sched.enabled) {
      workingDays += (sched.type === 'Half Day' ? 0.5 : 1);
    }
  }

  return workingDays;
}

// 3. Leave Rules Evaluator
export function evaluateLeaves(employeeId, attendanceRecords, leaveQuota = 2) {
  const empAtt = attendanceRecords.filter(a => a.employee_id === employeeId || a.employeeId === employeeId);
  const leaveDays = empAtt.filter(a => a.status === 'Leave' || a.status === 'Unpaid Leave').length;
  const halfDays = empAtt.filter(a => a.status === 'Half Day').length;

  const paidLeaves = Math.min(leaveDays, leaveQuota);
  const unpaidLeaves = Math.max(0, leaveDays - paidLeaves);

  return { leaveDays, halfDays, paidLeaves, unpaidLeaves };
}
