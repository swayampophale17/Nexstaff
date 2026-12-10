import express from 'express';
import { all, get } from '../../../server/db.js';
import { analyzePunches, attachVerifyMethods, debounceMinutesFrom } from './scheduleUtils.js';
import { parsePDFText, processRawPunches } from './attendanceLogic.js';
import { enqueueReprocessUnmatched } from './punchJobs.js';
import { handleAttendanceEventsStream } from './attendanceEventService.js';
import adjustmentRoutes from './adjustmentRoutes.js';
import { getDaySummary, localDate } from './dailyAttendance.js';

const router = express.Router();

// GET /api/attendance/events — Real-time SSE stream for connected LAN clients
router.get('/events', handleAttendanceEventsStream);

// /api/attendance/adjustments - manual corrections with approval
router.use('/adjustments', adjustmentRoutes);

/**
 * Adds `punches` ([{ time, label: 'IN'|'OUT'|null, ignored }]) to each attendance row: the stored raw punches of that
 * day with the derived IN/OUT labels and double taps flagged (same pairing as the calculation). `missing_punch` is the stored flag.
 */
function withPunches(rows) {
  if (!rows.length) return rows;
  let min = rows[0].date;
  let max = rows[0].date;
  for (const r of rows) { if (r.date < min) min = r.date; if (r.date > max) max = r.date; }
  const byKey = new Map();
  for (const p of all(
    `SELECT employee_id, timestamp, verify_method FROM attendance_punches WHERE substr(timestamp, 1, 10) >= ? AND substr(timestamp, 1, 10) <= ? ORDER BY timestamp ASC, id ASC`,
    [min, max]
  )) {
    const k = `${p.employee_id}|${String(p.timestamp).slice(0, 10)}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(p);
  }
  const debounce = debounceMinutesFrom(get('SELECT punch_debounce_minutes FROM configurations ORDER BY id ASC LIMIT 1'));
  return rows.map((r) => {
    const stamps = byKey.get(`${r.employee_id}|${r.date}`);
    return { ...r, punches: stamps ? attachVerifyMethods(analyzePunches(null, stamps.map((s) => s.timestamp), debounce).punches, stamps) : [] };
  });
}

// GET /api/attendance — optional filters: ?month=YYYY-MM, ?from=YYYY-MM-DD, ?to=YYYY-MM-DD (no params = all rows)
router.get('/', (req, res) => {
  try {
    const { month, from, to } = req.query;
    const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (month !== undefined && !(typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
      return res.status(400).json({ error: 'Invalid month. Use YYYY-MM.' });
    }
    if ((from !== undefined && !isDate(from)) || (to !== undefined && !isDate(to))) {
      return res.status(400).json({ error: 'Invalid from/to. Use YYYY-MM-DD.' });
    }
    const where = [];
    const params = [];
    if (month) { where.push(`date >= ? AND date <= ?`); params.push(`${month}-01`, `${month}-31`); }
    if (from) { where.push(`date >= ?`); params.push(from); }
    if (to) { where.push(`date <= ?`); params.push(to); }
    const sql = `SELECT * FROM attendance${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY date DESC`;
    const rows = all(sql, params);
    res.json(withPunches(rows));
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch attendance records: ${err.message}` });
  }
});

// GET /api/attendance/today[?date=YYYY-MM-DD] — who is Present / Half Day / Absent / on Leave (Absent until the first punch)
router.get('/today', (req, res) => {
  try {
    const date = req.query.date;
    if (date !== undefined && !(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
      return res.status(400).json({ error: 'Invalid date. Use YYYY-MM-DD.' });
    }
    res.json(getDaySummary(date || localDate()));
  } catch (err) {
    res.status(500).json({ error: `Failed to compute today's attendance: ${err.message}` });
  }
});

// GET /api/attendance/import-history — last 50 imports, newest first, with device name when known
router.get('/import-history', (req, res) => {
  try {
    const rows = all(
      `SELECT h.*, d.device_name AS device_name
         FROM import_history h
         LEFT JOIN attendance_devices d ON d.id = h.device_id
        ORDER BY h.imported_at DESC, h.id DESC
        LIMIT 50`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch import history: ${err.message}` });
  }
});

function handlePdfImport(req, res) {
  const { pdfText, fileName } = req.body;
  if (!pdfText || !pdfText.trim()) {
    return res.status(400).json({ error: 'PDF text payload is empty or missing.' });
  }
  try {
    const rawPunches = parsePDFText(pdfText);
    const result = processRawPunches(rawPunches, 'PDF', null, fileName || 'attendance.pdf');
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: `PDF attendance import failed: ${err.message}` });
  }
}

// POST /api/attendance/pdf-import & /import-pdf
router.post('/pdf-import', handlePdfImport);
router.post('/import-pdf', handlePdfImport);

// GET /api/attendance/unmatched — punches received for employee codes that did not exist yet
router.get('/unmatched', (req, res) => {
  try {
    const rows = all(`SELECT * FROM unmatched_punches WHERE resolved_at IS NULL ORDER BY timestamp DESC, id DESC`);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch unmatched punches: ${err.message}` });
  }
});

// POST /api/attendance/unmatched/reprocess — retry unresolved punches (after adding employees / fixing codes)
router.post('/unmatched/reprocess', (req, res) => {
  try {
    const job = enqueueReprocessUnmatched();
    res.json({ success: true, queued: true, jobId: job.id, job });
  } catch (err) {
    res.status(500).json({ error: `Failed to reprocess unmatched punches: ${err.message}` });
  }
});

export default router;
