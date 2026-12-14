// Plan-based feature gating (server side). Mounted on /api after sign-in and the lock gate.
// Maps API route prefixes to a feature id; a feature that is not in the installed licence answers 403 { code: 'feature_not_in_plan', feature }.
// Never gated: /iclock punches (mounted before auth), auth, license, health, backups, updates, settings/system reads, core attendance, employees.
import path from 'node:path';
import { license } from './licenseService.js';
import { writeOwnerAllowFlag } from './ownerAccount.js';
import { programDataRoot } from './dataLocation.js';
import { get } from './db.js';

export const FEATURE_DENIED_CODE = 'feature_not_in_plan';

// First matching rule wins. method: optional; path: regex on the path relative to /api.
export const FEATURE_ROUTES = [
  // The day-by-day breakdown of one employee feeds the core attendance calendar and muster roll: always allowed
  { method: 'GET', re: /^\/payroll\/\d{4}-\d{2}\/employee\/[^/]+\/?$/, feature: null },
  // Loan deductions inside a payroll review belong to Loans
  { re: /^\/payroll\/[^/]+\/items\/[^/]+\/loan-deductions\/?$/, feature: 'loans' },
  { re: /^\/payroll(\/|$)/, feature: 'payroll' },
  { re: /^\/loans(\/|$)/, feature: 'loans' },
  { re: /^\/configurations\/leave-types(\/|$)/, feature: 'leave' }
];

export function featureForRequest(method, p) {
  for (const r of FEATURE_ROUTES) {
    if (r.method && r.method !== method) continue;
    if (r.re.test(p)) return r.feature;
  }
  return null;
}

export const hasFeature = (id) => {
  try { return license.status().enabledFeatures.includes(id); } catch { return true; } // never lock people out because of a licensing bug
};

export function featureGate(req, res, next) {
  const feature = featureForRequest(req.method, req.path);
  if (!feature || hasFeature(feature)) return next();
  return res.status(403).json({ error: 'This feature is not included in your plan.', code: FEATURE_DENIED_CODE, feature });
}

/** Effective "other Windows accounts" switch = Settings switch AND the multi-desk feature. Mirrored next to the DB for the desktop launcher. */
export function syncOwnerAllowFlag() {
  try {
    const c = get(`SELECT allow_other_windows_accounts FROM configurations ORDER BY id ASC LIMIT 1`);
    const setting = c ? Boolean(c.allow_other_windows_accounts) : true;
    return writeOwnerAllowFlag(setting && hasFeature('multi_desk'), path.join(programDataRoot(), 'NexStaff'));
  } catch (e) { console.error('[Features] owner flag not mirrored:', e.message); return false; }
}
