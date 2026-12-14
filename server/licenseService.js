// Offline per-PC licensing: machine code, trial clock, subscription expiry, clock-rollback detection, import and enforcement.
//
// Lock model: when the trial has ended (default length: licenseConfig.js; or a trial license's end date), the subscription date has arrived, the PC date looks wrong or the stored
// license is invalid, the whole API is locked (HTTP 402, code 'license_locked') except: sign-in, the license routes
// (status / import / data export), updates and health. Machine punches (/iclock) and scheduled backups are never locked,
// so nothing the attendance machine sends is lost.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { get, run } from './db.js';
import { LICENSE_PUBLIC_KEY_PEM } from './licensePublicKey.js';
import { programDataRoot } from './dataLocation.js';
import { enabledFeatures, planLabel } from './licenseFeatures.js';
import {
  computeMachineCode, verifyLicenseText, computeTrial, localDate, daysBetween, prettyDate,
  TRIAL_DAYS, SUPPORT_PHONE, WARN_DAYS, TRIAL_WARN_DAYS, CLOCK_TOLERANCE_MS, licenseType
} from './licenseLogic.js';

export const LOCKED_CODE = 'license_locked';
const K_FIRST = 'license_first_run', K_LAST = 'license_last_seen', K_FILE = 'license_file', K_IDS = 'license_ids';
const HOUR = 3600000;

function isPackagedRun() {
  return fileURLToPath(import.meta.url).includes('app.asar') || process.env.NODE_ENV === 'production' || process.env.NEXSTAFF_PROD === '1' ||
    process.argv.some((a) => a.includes('--production'));
}

function readWindowsMachineCode() {
  const reg = spawnSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true });
  const guid = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(reg.stdout || '')?.[1] || '';
  const drive = process.env.SystemDrive || 'C:';
  const vol = spawnSync('cmd', ['/c', 'vol', drive], { encoding: 'utf8', windowsHide: true });
  const serial = /([0-9A-F]{4}-[0-9A-F]{4})\s*$/im.exec((vol.stdout || '').trim())?.[1] || '';
  if (!guid) throw new Error('Could not read the Windows machine id.');
  return computeMachineCode(guid, serial);
}

/** Paths (relative to /api) that keep working while the app is locked. */
const LOCK_ALLOWED_PREFIXES = ['/auth', '/license', '/health', '/admin/update', '/admin/backups'];
export function isLockAllowedPath(p) {
  return LOCK_ALLOWED_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`));
}

export function createLicenseService(deps = {}) {
  const d = {
    now: () => Date.now(),
    publicKeyPem: LICENSE_PUBLIC_KEY_PEM,
    trialDays: TRIAL_DAYS, // automatic trial length, 0 = none (build-time default from licenseConfig.js; overridable in tests)
    machineCode: null, // test hook; otherwise read from Windows once
    markerFile: () => process.env.NEXSTAFF_LICENSE_MARKER || path.join(programDataRoot(), 'NexStaff', '.nxlic'),
    devOverride: () => process.env.NEXSTAFF_LICENSE_DEV === '1' && !isPackagedRun(),
    ...deps
  };
  let cachedCode = null;
  // Developer/test override of the automatic trial length; ignored in the packaged app
  const trialDays = () => (!isPackagedRun() && process.env.NEXSTAFF_TRIAL_DAYS !== undefined && process.env.NEXSTAFF_TRIAL_DAYS !== '' && d.trialDays === TRIAL_DAYS ? Number(process.env.NEXSTAFF_TRIAL_DAYS) : d.trialDays);

  const stateGet = (k) => get(`SELECT value FROM app_state WHERE key = ?`, [k])?.value ?? null;
  const statePut = (k, v) => run(`INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [k, String(v)]);

  function readMarker() {
    try { const m = JSON.parse(fs.readFileSync(d.markerFile(), 'utf8')); return { first: Number(m.first), last: Number(m.last) }; } catch { return { first: NaN, last: NaN }; }
  }
  function writeMarker(first, last) {
    const f = d.markerFile();
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      try { fs.rmSync(f, { force: true }); } catch { /* hidden file may block overwrite on some setups */ }
      fs.writeFileSync(f, JSON.stringify({ first, last }));
      if (process.platform === 'win32' && !process.env.NEXSTAFF_LICENSE_MARKER) spawnSync('attrib', ['+h', f], { windowsHide: true });
    } catch { /* best effort: the database copy still counts */ }
  }

  function machineCode() {
    if (d.machineCode) return d.machineCode;
    if (!cachedCode) {
      try { cachedCode = process.platform === 'win32' ? readWindowsMachineCode() : computeMachineCode(process.env.HOSTNAME || 'host', 'NA'); }
      catch (e) { console.error('[License]', e.message); cachedCode = 'AAAA-AAAA-AAAA-AAAA'; }
    }
    return cachedCode;
  }

  /**
   * Reads/updates the clock record in the database and the hidden marker: first run (trial) and the latest time ever
   * seen (trial + paid-license rollback detection). "Last seen" only moves forward, and is stored at most hourly.
   */
  function trial() {
    const now = d.now();
    const marker = readMarker();
    const dbFirst = Number(stateGet(K_FIRST)), dbLast = Number(stateGet(K_LAST));
    const t = computeTrial({
      firstRuns: [dbFirst || NaN, marker.first || NaN], lastSeens: [dbLast || NaN, marker.last || NaN], now, trialDays: trialDays()
    });
    const lastStored = Math.max(dbLast || 0, marker.last || 0);
    const needFirst = !dbFirst || !marker.first || dbFirst !== t.first || marker.first !== t.first;
    if (needFirst || t.effectiveNow - lastStored >= HOUR || !dbLast || !marker.last) {
      const last = Math.max(t.effectiveNow, lastStored);
      statePut(K_FIRST, t.first); statePut(K_LAST, last);
      writeMarker(t.first, last);
    }
    return t;
  }

  /** A genuinely new license (never imported here before) re-bases the clock record: the way out of a wrongly set PC date. */
  function rebaseClock(now) {
    const t = readMarker();
    const first = Math.min(...[Number(stateGet(K_FIRST)) || NaN, t.first || NaN].filter(Number.isFinite), now);
    statePut(K_FIRST, first); statePut(K_LAST, now);
    writeMarker(first, now);
  }

  function status() {
    const base = { machineCode: machineCode(), contact: SUPPORT_PHONE, trialDays: trialDays(), warnDays: WARN_DAYS, trialWarnDays: TRIAL_WARN_DAYS };
    const ok = (extra) => ({ ...base, blocked: false, locked: false, message: '', warning: false, warningMessage: '', enabledFeatures: enabledFeatures(null), ...extra });
    const lock = (state, message, extra = {}) => ({ ...base, state, blocked: true, locked: true, message, warning: false, warningMessage: '', enabledFeatures: enabledFeatures(null), ...extra });
    if (d.devOverride()) {
      return ok({ state: 'licensed', dev: true, plan: 'Pro', planLabel: 'Pro', customerName: 'Developer' });
    }
    const t = trial();
    const now = t.effectiveNow;
    const today = localDate(now);
    const text = stateGet(K_FILE);
    if (text) {
      const v = verifyLicenseText(text, { publicKeyPem: d.publicKeyPem, machineCode: base.machineCode, todayStr: today });
      if (v.ok) {
        const l = v.license;
        const kind = licenseType(l);
        const info = { licenseType: kind, plan: l.plan, planLabel: planLabel(l), basedOn: l.basedOn || null, enabledFeatures: enabledFeatures(l), customerName: l.customerName, licenseId: l.licenseId,
          issuedAt: l.issuedAt, expiresAt: l.expiresAt || null, supportUntil: l.supportUntil || null };
        // Paid license + the PC clock is more than 48 h behind the latest time NexStaff has seen: someone wound it back
        if (t.behindMs > CLOCK_TOLERANCE_MS) {
          return lock('clock-wrong', `PC date looks wrong: it is behind ${prettyDate(localDate(t.lastSeen))}, the last date NexStaff saw. Set the correct date and time in Windows, or contact ${SUPPORT_PHONE}.`,
            { ...info, lastSeenAt: new Date(t.lastSeen).toISOString() });
        }
        const daysLeft = l.expiresAt ? daysBetween(today, l.expiresAt) : null;
        const warning = daysLeft !== null && daysLeft <= (kind === 'trial' ? TRIAL_WARN_DAYS : WARN_DAYS);
        const warningMessage = !warning ? ''
          : kind === 'trial' ? `Trial: ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left (ends ${prettyDate(l.expiresAt)}). Contact ${SUPPORT_PHONE} to activate.`
            : `Your subscription ends on ${prettyDate(l.expiresAt)} — renew before this date. Contact ${SUPPORT_PHONE}.`;
        return ok({ ...info, state: 'licensed', daysLeft, warning, warningMessage });
      }
      if (v.code === 'expired') {
        const trialLic = licenseType(v.license) === 'trial';
        return lock('expired', trialLic ? `Your trial ended on ${prettyDate(v.expiresAt)}. Contact ${SUPPORT_PHONE} to activate.` : `Your subscription ended on ${prettyDate(v.expiresAt)}. Contact ${SUPPORT_PHONE} to renew.`,
          { licenseType: licenseType(v.license), plan: v.license.plan, planLabel: planLabel(v.license), basedOn: v.license.basedOn || null, enabledFeatures: enabledFeatures(v.license), customerName: v.license.customerName, licenseId: v.license.licenseId, expiresAt: v.expiresAt });
      }
      return lock('invalid', `License problem: ${v.reason} Contact ${SUPPORT_PHONE} to activate.`, { invalidReason: v.reason });
    }
    if (trialDays() <= 0) {
      return lock('not-activated', `Activation required. Send the machine code to ${SUPPORT_PHONE} and import the license file you receive.`);
    }
    if (t.expired) {
      return lock('trial-expired', `Trial ended - contact ${SUPPORT_PHONE} to activate.`, { trialDaysLeft: 0, trialEndsAt: new Date(t.endsAt).toISOString() });
    }
    return ok({ state: 'trial', trialDaysLeft: t.daysLeft, trialEndsAt: new Date(t.endsAt).toISOString() });
  }

  /** Verifies and stores a license. Throws Error(message) when rejected. Unlocks at once (no restart). */
  function importLicense(text) {
    const t = trial();
    const v = verifyLicenseText(text, { publicKeyPem: d.publicKeyPem, machineCode: machineCode(), todayStr: localDate(t.effectiveNow) });
    if (!v.ok) throw new Error(v.reason);
    let ids = [];
    try { ids = JSON.parse(stateGet(K_IDS) || '[]'); } catch { ids = []; }
    if (!ids.includes(v.license.licenseId)) {
      // first time this license is seen here (e.g. a renewal): the clock record starts again from this PC's current time
      rebaseClock(d.now());
      statePut(K_IDS, JSON.stringify([...ids, v.license.licenseId].slice(-50)));
    }
    statePut(K_FILE, String(text).trim());
    return status();
  }

  // ---- Express guards (402 = payment/license required) ----
  const deny = (res, st, error, code = LOCKED_CODE) => res.status(402).json({ error, code, machineCode: st.machineCode, state: st.state });

  /** Mounted once on /api (after sign-in): a locked app answers 402 everywhere except the allowed routes. */
  function lockGate(req, res, next) {
    if (isLockAllowedPath(req.path)) return next();
    let st;
    try { st = status(); } catch (e) { console.error('[License]', e); return next(); } // never lock people out because of a licensing bug
    if (st.locked) return deny(res, st, st.message);
    return next();
  }

  /** Per-route guard (defence in depth behind the gate). */
  function requireActive(req, res, next) {
    let st;
    try { st = status(); } catch (e) { console.error('[License]', e); return next(); }
    if (st.locked) return deny(res, st, st.message);
    return next();
  }

  return {
    d, status, importLicense, machineCode, lockGate, requireActive,
    init: () => { try { status(); } catch (e) { console.error('[License] init failed:', e.message); } }
  };
}

export const license = createLicenseService();
export const requireLicenseActive = (req, res, next) => license.requireActive(req, res, next);
export const licenseLockGate = (req, res, next) => license.lockGate(req, res, next);
