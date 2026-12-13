// Pure licensing helpers (no database, no files): machine code, license signing/verifying, trial maths.
// Shared by the app (verification) and the vendor tools (scripts/license.mjs, the local License Manager) so the
// signed format is defined in exactly one place.
import crypto from 'node:crypto';
import { PLAN_NAMES, FEATURES, isKnownPlan, planDefaults, normalizeFeatures, labelForFeatures } from './licenseFeatures.js';

import { DEFAULT_TRIAL_DAYS, WARN_DAYS, TRIAL_WARN_DAYS } from './licenseConfig.js';

// Defaults live in licenseConfig.js (single build-time setting); re-exported here for the existing importers.
export { WARN_DAYS, TRIAL_WARN_DAYS };
export const TRIAL_DAYS = DEFAULT_TRIAL_DAYS;
export const SUPPORT_PHONE = '86694 39226'; // the one place the renewal / activation contact number lives
export const CLOCK_TOLERANCE_MS = 48 * 3600000; // PC clock may be this far behind the latest time seen before the app locks
/** Plans (Basic / Standard / Pro) decide the features (licenseFeatures.js); maxEmployees is a separate field. */
export const PLANS = Object.fromEntries(PLAN_NAMES.map((p) => [p, null]));
// There is no employee limit: older files may still carry a maxEmployees number, which is ignored.
const DAY_MS = 86400000;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CODE_RE = /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** XXXX-XXXX-XXXX-XXXX from sha256(MachineGuid + system drive volume serial). */
export function computeMachineCode(machineGuid, volumeSerial) {
  const digest = crypto.createHash('sha256').update(`${String(machineGuid).trim().toLowerCase()}${String(volumeSerial).trim().toUpperCase()}`).digest();
  return base32(digest).slice(0, 16).match(/.{4}/g).join('-');
}

export function normalizeMachineCode(s) {
  const raw = String(s || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  return raw.length === 16 ? raw.match(/.{4}/g).join('-') : '';
}
export const isMachineCode = (s) => CODE_RE.test(String(s || ''));
export const isDateStr = (s) => DATE_RE.test(String(s || '')) && !Number.isNaN(Date.parse(s));

/** Stable JSON (sorted keys) so the signature does not depend on key order. */
export function canonicalJson(obj) {
  if (Array.isArray(obj)) return `[${obj.map(canonicalJson).join(',')}]`;
  if (obj && typeof obj === 'object') return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  return JSON.stringify(obj);
}

export function signLicense(payload, privateKeyPem) {
  const signature = crypto.sign(null, Buffer.from(canonicalJson(payload)), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return { license: payload, signature };
}

export function buildPayload({ licenseId, customerName, machineCode, plan, issuedAt, expiresAt = null, supportUntil = null, features, basedOn, maxEmployees, type }) {
  const p = { licenseId, customerName, machineCode, plan, issuedAt, expiresAt, supportUntil };
  if (maxEmployees !== undefined) p.maxEmployees = maxEmployees; // legacy files only; never issued now
  if (features !== undefined) p.features = features; // older files have no features array
  if (basedOn) p.basedOn = basedOn;
  if (type === 'trial') p.type = 'trial'; // subscriptions carry no type (older files = subscription)
  return p;
}

/** Local calendar date YYYY-MM-DD. */
export const localDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Adds whole years to a YYYY-MM-DD date (29 Feb rolls to 28 Feb on non-leap years). */
export function addYears(dateStr, years = 1) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const ny = y + years;
  const last = new Date(Date.UTC(ny, m, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** Adds whole days to a YYYY-MM-DD date. */
export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + Number(days)));
  return `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/** Adds whole months to a YYYY-MM-DD date (31 Jan + 1 month = 28/29 Feb: the day is clamped to the month's end). */
export function addMonths(dateStr, months = 1) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const idx = (y * 12 + (m - 1)) + Number(months);
  const ny = Math.floor(idx / 12), nm = (idx % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** Period presets offered by the License Manager (and usable as --days / --months / --years in the CLI). */
export const PERIOD_PRESETS = [
  { id: '7d', label: '7 days', days: 7 },
  { id: '1m', label: '1 month', months: 1 },
  { id: '3m', label: '3 months', months: 3 },
  { id: '6m', label: '6 months', months: 6 },
  { id: '1y', label: '1 year', months: 12 },
  { id: '2y', label: '2 years', months: 24 }
];

/** End date = `fromStr` + { days, months, years } (any combination). */
export function addPeriod(fromStr, { days = 0, months = 0, years = 0 } = {}) {
  let s = fromStr;
  if (years) s = addYears(s, years);
  if (months) s = addMonths(s, months);
  if (days) s = addDays(s, days);
  return s;
}

/** 'trial' for a trial license (issued per prospect), otherwise 'subscription' (also every older file without `type`). */
export const licenseType = (lic) => (lic && lic.type === 'trial' ? 'trial' : 'subscription');
export const isValidType = (t) => t === undefined || t === 'trial' || t === 'subscription';

/** Whole calendar days from `fromStr` to `toStr` (both YYYY-MM-DD); negative when `toStr` is earlier. */
export function daysBetween(fromStr, toStr) {
  const t = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(toStr) - t(fromStr)) / DAY_MS);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2027-06-01 -> "1 Jun 2027" */
export const prettyDate = (s) => { const [y, m, d] = String(s).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

/** Builds and signs a license file (the one issuing routine used by scripts/license.mjs and the License Manager). */
export function issueLicense({ customerName, machineCode, plan, features, expiresAt = null, supportUntil = null, issuedAt, licenseId, type = 'subscription' }, privateKeyPem) {
  const code = normalizeMachineCode(machineCode);
  if (!code) throw new Error('Machine code must be 16 characters (XXXX-XXXX-XXXX-XXXX).');
  if (!String(customerName || '').trim()) throw new Error('Shop name is required.');
  // `plan` is the plan picked as the starting point; `features` the final ticks (default: the plan's own). The label follows the ticks.
  if (!PLAN_NAMES.includes(plan)) throw new Error(`Plan must be one of: ${PLAN_NAMES.join(', ')}.`);
  if (features !== undefined && !Array.isArray(features)) throw new Error('features must be a list.');
  for (const x of features || []) if (!FEATURES[x]) throw new Error(`Unknown feature "${x}".`);
  const finalFeatures = normalizeFeatures(features === undefined ? planDefaults(plan) : features); // core attendance is always included
  const label = labelForFeatures(finalFeatures, plan);
  if (type !== 'trial' && type !== 'subscription') throw new Error('License type must be trial or subscription.');
  if (type === 'trial' && !expiresAt) throw new Error('A trial license needs an end date.');
  for (const [k, v] of [['Expiry', expiresAt], ['Support-until', supportUntil]]) if (v && !isDateStr(v)) throw new Error(`${k} date must be YYYY-MM-DD.`);
  const payload = buildPayload({
    licenseId: licenseId || `NX-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    customerName: String(customerName).trim(), machineCode: code, plan: label.plan, features: finalFeatures, basedOn: label.basedOn,
    issuedAt: issuedAt || localDate(Date.now()), expiresAt: expiresAt || null, supportUntil: supportUntil || null, type
  });
  return { payload, file: signLicense(payload, privateKeyPem) };
}

export const licenseFileName = (customerName, machineCode) =>
  `${String(customerName).trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'license'}-${machineCode}.nexlic`;

/**
 * Verifies a license file's text. Returns { ok:true, license } or { ok:false, reason, code }.
 * A license with an expiresAt date (subscription, or a trial license with type 'trial') is valid until that date and locked ON it
 * (todayStr >= expiresAt). Older perpetual files (expiresAt null) still verify.
 */
export function verifyLicenseText(text, { publicKeyPem, machineCode, todayStr }) {
  let file;
  try { file = JSON.parse(String(text || '').trim()); } catch { return { ok: false, code: 'format', reason: 'This is not a NexStaff license file.' }; }
  const lic = file && file.license;
  if (!lic || typeof lic !== 'object' || typeof file.signature !== 'string') return { ok: false, code: 'format', reason: 'This is not a NexStaff license file.' };
  let sigOk = false;
  try {
    const sig = Buffer.from(file.signature, 'base64');
    sigOk = sig.length === 64 && crypto.verify(null, Buffer.from(canonicalJson(lic)), crypto.createPublicKey(publicKeyPem), sig);
  } catch { sigOk = false; }
  if (!sigOk) return { ok: false, code: 'signature', reason: 'The license file is damaged or not genuine (signature check failed).' };
  if (!isKnownPlan(lic.plan) || (lic.features !== undefined && !Array.isArray(lic.features)) || !lic.licenseId || !lic.customerName) {
    return { ok: false, code: 'incomplete', reason: 'The license file is incomplete.' };
  }
  if (!isValidType(lic.type) || (lic.type === 'trial' && !lic.expiresAt)) return { ok: false, code: 'incomplete', reason: 'The license file is incomplete.' };
  if (normalizeMachineCode(lic.machineCode) !== machineCode) return { ok: false, code: 'machine', reason: 'This license was issued for a different PC.' };
  if (lic.expiresAt) {
    if (!DATE_RE.test(lic.expiresAt)) return { ok: false, code: 'incomplete', reason: 'The license file is incomplete.' };
    if (todayStr >= lic.expiresAt) return { ok: false, code: 'expired', expiresAt: lic.expiresAt, license: lic, reason: `This license expired on ${prettyDate(lic.expiresAt)}.` };
  }
  return { ok: true, license: lic };
}

/**
 * Trial clock. Inputs are ms timestamps (or null): first-run and last-seen as stored in the database and in the
 * hidden marker file. Earliest first-run wins; time never goes backwards (the latest last-seen wins).
 * `lastSeen` is the latest time ever recorded; `behindMs` how far `now` is behind it.
 */
export function computeTrial({ firstRuns = [], lastSeens = [], now, trialDays = TRIAL_DAYS }) {
  const firsts = firstRuns.filter(Number.isFinite);
  const first = firsts.length ? Math.min(...firsts) : now;
  const seens = lastSeens.filter(Number.isFinite);
  const lastSeen = seens.length ? Math.max(...seens) : null;
  const effectiveNow = Math.max(now, ...seens, first);
  const elapsedDays = Math.floor((effectiveNow - first) / DAY_MS);
  const daysLeft = Math.max(0, trialDays - elapsedDays);
  return { first, effectiveNow, lastSeen, behindMs: lastSeen ? Math.max(0, lastSeen - now) : 0, daysLeft, expired: daysLeft === 0, endsAt: first + trialDays * DAY_MS };
}
