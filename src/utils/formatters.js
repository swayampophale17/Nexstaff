/**
 * Centralized Formatter Utilities for NexStaff (INTEGER PAISA Rule)
 * Accepts financial amounts in INTEGER Paise (1 Rupee = 100 Paise).
 */

// 1. Indian Currency Formatter (e.g. 3000000 Paise -> ₹30,000 | 248500000 Paise -> ₹24,85,000)
export function formatIndianCurrency(paise) {
  if (paise === null || paise === undefined) return '₹0';
  
  // Convert paise to rupees (integer or decimal rupees)
  const rupees = Number(paise) / 100;
  const isNegative = rupees < 0;
  const absRupees = Math.abs(rupees);

  const parts = absRupees.toFixed(2).split('.');
  let integerPart = parts[0];
  const decimalPart = parts[1] !== '00' ? `.${parts[1]}` : '';

  // Format integer part using Indian numbering system (3 digits, then 2 digits)
  if (integerPart.length > 3) {
    const lastThree = integerPart.substring(integerPart.length - 3);
    const otherDigits = integerPart.substring(0, integerPart.length - 3);
    const formattedOther = otherDigits.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    integerPart = `${formattedOther},${lastThree}`;
  }

  return `${isNegative ? '-' : ''}₹${integerPart}${decimalPart}`;
}

// 2. Number-to-Words Converter for Indian Currency (Converts Paise -> Rupee Words)
export function numberToWords(paise) {
  if (paise === null || paise === undefined) return 'Rupees Zero Only';

  const rupees = Math.floor(Math.abs(Number(paise) / 100));
  if (rupees === 0) return 'Rupees Zero Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen'
  ];

  const tens = [
    '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'
  ];

  function convertLessThanThousand(n) {
    if (n === 0) return '';
    if (n < 20) return ones[n];
    if (n < 100) return `${tens[Math.floor(n / 10)]}${n % 10 !== 0 ? ` ${ones[n % 10]}` : ''}`;
    return `${ones[Math.floor(n / 100)]} Hundred${n % 100 !== 0 ? ` ${convertLessThanThousand(n % 100)}` : ''}`;
  }

  let result = '';
  const crore = Math.floor(rupees / 10000000);
  let remainder = rupees % 10000000;

  const lakh = Math.floor(remainder / 100000);
  remainder = remainder % 100000;

  const thousand = Math.floor(remainder / 1000);
  remainder = remainder % 1000;

  if (crore > 0) result += `${convertLessThanThousand(crore)} Crore `;
  if (lakh > 0) result += `${convertLessThanThousand(lakh)} Lakh `;
  if (thousand > 0) result += `${convertLessThanThousand(thousand)} Thousand `;
  if (remainder > 0) result += `${convertLessThanThousand(remainder)}`;

  return `Rupees ${result.trim()} Only`;
}

// 3. Server timestamps. SQLite CURRENT_TIMESTAMP / datetime('now') yields 'YYYY-MM-DD HH:MM:SS' in UTC
// without a zone marker; ISO strings carry their own zone. Device punch times are local and must NOT go through here.
export function parseServerDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const s = String(value).trim();
  let d;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    d = new Date(`${s.replace(' ', 'T')}${s.length === 16 ? ':00' : ''}Z`); // zone-less SQL form = UTC
  } else {
    d = new Date(s);
  }
  return Number.isNaN(d.getTime()) ? null : d;
}

// 4. Time format preference ('12h' default | '24h'). Stored in configurations.time_format (shared by every PC);
// the app calls setTimeFormat() whenever the configuration loads or changes.
export const DEFAULT_TIME_FORMAT = '12h';
let timeFormat = DEFAULT_TIME_FORMAT;
export const normalizeTimeFormat = (v) => (v === '24h' ? '24h' : '12h');
export function setTimeFormat(v) { timeFormat = normalizeTimeFormat(v); return timeFormat; }
export function getTimeFormat() { return timeFormat; }

const pad2 = (n) => String(n).padStart(2, '0');
function clock(h, m, s, withSeconds, fmt) {
  const sec = withSeconds ? `:${pad2(s)}` : '';
  if (fmt === '24h') return `${pad2(h)}:${pad2(m)}${sec}`;
  return `${h % 12 || 12}:${pad2(m)}${sec} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Time of day in the chosen format. Accepts 'HH:MM[:SS]' (local clock time, never zone-converted),
 * a local 'YYYY-MM-DD HH:MM[:SS]' / 'YYYY-MM-DDTHH:MM[:SS]' stamp (date kept, time reformatted) or a Date
 * (local time). Anything unparseable is returned as-is; empty -> fallback.
 */
export function formatTime(value, { seconds = false, format, fallback = '—' } = {}) {
  if (value === null || value === undefined || value === '') return fallback;
  const fmt = format ? normalizeTimeFormat(format) : timeFormat;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallback : clock(value.getHours(), value.getMinutes(), value.getSeconds(), seconds, fmt);
  }
  const s = String(value).trim();
  const m = /^(?:(\d{4}-\d{2}-\d{2})[ T])?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(s);
  if (!m) return s;
  const t = clock(Number(m[2]), Number(m[3]), Number(m[4] || 0), seconds, fmt);
  return m[1] ? `${m[1]} ${t}` : t;
}

export function formatDateTime(value, { timeZone, fallback = '—', seconds = false } = {}) {
  const raw = typeof value === 'string' ? value.trim() : value;
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw; // date-only: nothing to convert
  const d = parseServerDate(value);
  if (!d) return fallback;
  const opts = timeZone ? { timeZone } : {};
  const date = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', ...opts });
  const p = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', ...opts })
    .formatToParts(d).reduce((a, x) => ({ ...a, [x.type]: x.value }), {});
  return `${date}, ${clock(Number(p.hour), Number(p.minute), Number(p.second), seconds, timeFormat)}`;
}

// 4b. Calendar dates in ONE display style: "08 Nov 2026". Inputs stay ISO; nothing is zone-converted.
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 'YYYY-MM-DD[...]' -> '08 Nov 2026'. Anything else -> fallback. */
export function formatDate(value, { fallback = '—' } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? '').trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return fallback;
  return `${m[3]} ${MONTH_SHORT[Number(m[2]) - 1]} ${m[1]}`;
}
/** Device / local stamp 'YYYY-MM-DD HH:MM[:SS]' -> '08 Nov 2026, 11:56 AM' (respects the 12h/24h setting, no zone conversion). */
export function formatLocalStamp(value, { seconds = false, fallback = '—' } = {}) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2}(?::\d{2})?)/.exec(String(value ?? '').trim());
  if (!m) return value ? String(value) : fallback;
  return `${formatDate(m[1])}, ${formatTime(m[2], { seconds })}`;
}
/** 'YYYY-MM' -> 'November 2026'. */
export function formatMonthLabel(value, { fallback = '—' } = {}) {
  const m = /^(\d{4})-(\d{2})/.exec(String(value ?? '').trim());
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return fallback;
  return `${MONTH_LONG[Number(m[2]) - 1]} ${m[1]}`;
}

// 5. Durations: ONE formatter for every worked-hours / duration value ("5h 40m"). Stored data stays decimal hours / minutes.
function fromMinutes(totalMin) {
  const a = Math.abs(totalMin);
  const h = Math.floor(a / 60);
  const m = a % 60;
  const body = h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
  return totalMin < 0 ? `-${body}` : body;
}
const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
/** Decimal hours -> "5h 40m" (0.5 -> "30m", 8 -> "8h", 142.25 -> "142h 15m"). Blank / non-numeric -> fallback. */
export function formatDuration(hours, { fallback = '—' } = {}) {
  const n = num(hours);
  return Number.isFinite(n) ? fromMinutes(Math.round(n * 60)) : fallback;
}
/** Whole minutes (late mark etc.) -> "45m" / "1h 5m". Blank / non-numeric -> fallback. */
export function formatMinutes(minutes, { fallback = '—' } = {}) {
  const n = num(minutes);
  return Number.isFinite(n) ? fromMinutes(Math.round(n)) : fallback;
}
/** Decimal hours for spreadsheet columns (2 dp number), or '' when blank. */
export function decimalHours(hours) {
  const n = num(hours);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : '';
}
