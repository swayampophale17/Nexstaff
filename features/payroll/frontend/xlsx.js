import { daysSummary } from './daysSummaryCore.js';

// Minimal dependency-free .xlsx writer (single sheet, stored/uncompressed zip) + the month-sheet table builder.

const HEAD = ['Employee', 'Code', 'Base salary', 'Present', 'Half', 'Absent', 'Leave', 'Paid leave used', 'Deducted days', 'Gross', 'Deductions', 'Loan', 'Net pay', 'Status', 'Paid on', 'Mode', 'Reference'];

/** Rows are the payroll dashboard rows. With `money` (a formatter taking paise) cells are display strings; otherwise rupee numbers. */
export function sheetTable(rows, money) {
  const m = (p) => (money ? money(p || 0) : Math.round(p || 0) / 100);
  const ds = (r) => daysSummary(r.calcDetails, r.leaveDedPaise);
  const v = (x) => (x === null || x === undefined ? '' : x);
  const body = rows.map((r) => [
    r.empName, r.empCode, r.salaryPaise > 0 ? m(r.salaryPaise) : '', v(r.presentCount), v(r.halfCount), v(r.absentCount), v(r.leaveCount),
    r.hasItem ? ds(r).paidLeaveUsed : '', r.hasItem ? ds(r).deducted : '',
    r.hasItem ? m(r.grossPaise) : '', r.hasItem ? m(r.leaveDedPaise) : '', r.hasItem ? m(r.loanDedPaise) : '', r.hasItem ? m(r.netPaise) : '',
    r.state, r.paid_at ? String(r.paid_at).slice(0, 10) : '', r.payment_mode || '', r.payment_note || '',
  ]);
  const sum = (k) => rows.reduce((a, r) => a + (r.hasItem ? (r[k] || 0) : 0), 0);
  const foot = ['Total', `${rows.length}`, '', '', '', '', '', '', '', m(sum('grossPaise')), m(sum('leaveDedPaise')), m(sum('loanDedPaise')), m(sum('netPaise')), '', '', '', ''];
  return { head: HEAD, body, foot };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = (i) => String.fromCharCode(65 + i);

function sheetXml(matrix) {
  const rowsXml = matrix.map((r, ri) => {
    const cells = r.map((c, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      if (typeof c === 'number' && Number.isFinite(c)) return `<c r="${ref}"><v>${c}</v></c>`;
      if (c === '' || c === null || c === undefined) return '';
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(c)}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
}

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function zipStore(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const u16 = (n) => [n & 255, (n >>> 8) & 255];
  const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  for (const [name, text] of files) {
    const nameB = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const local = Uint8Array.from([0x50, 0x4B, 3, 4, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameB.length), ...u16(0)]);
    parts.push(local, nameB, data);
    central.push(Uint8Array.from([0x50, 0x4B, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameB.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), nameB);
    offset += local.length + nameB.length + data.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = Uint8Array.from([0x50, 0x4B, 5, 6, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}

/** matrix: array of rows; numbers stay numeric, everything else is text. Returns Uint8Array of the .xlsx file. */
export function buildXlsx(sheetName, matrix) {
  const name = esc(String(sheetName || 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  return zipStore([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheetXml(matrix)],
  ]);
}
