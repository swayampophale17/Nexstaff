// Single source of truth for features and plans. Imported by NexStaff (server + UI) and by the local License Manager.
// Pure module: no database, no files.
//
// A license stores the FINAL list of enabled features (license.features); "plan" is only a label
// (Basic / Standard / Pro, or Custom when the ticks differ from every plan, with basedOn = the closest plan).
// Core attendance can never be switched off.

/** Feature ids. */
export const FEATURES = {
  // Core (always on)
  employees: 'Employees',
  attendance_machine: 'Attendance machine punches',
  live_punches: 'Live punches',
  calendar: 'Attendance calendar',
  dashboard: 'Dashboard',
  // Standard adds
  payroll: 'Payroll',
  payslips: 'Payslips',
  leave: 'Leave',
  // Pro adds
  loans: 'Loans',
  remote_access: 'Phone / browser access',
  multi_desk: 'Multi-desk (other Windows accounts)',
  export_excel: 'Excel exports',
  export_pdf: 'PDF exports'
};
export const FEATURE_IDS = Object.keys(FEATURES);

export const CORE_FEATURES = ['employees', 'attendance_machine', 'live_punches', 'calendar', 'dashboard'];
const STANDARD = [...CORE_FEATURES, 'payroll', 'payslips', 'leave'];
const PRO = [...STANDARD, 'loans', 'remote_access', 'multi_desk', 'export_excel', 'export_pdf'];

/** Default feature sets of the plans sold. */
export const PLAN_FEATURES = { Basic: [...CORE_FEATURES], Standard: STANDARD, Pro: PRO };
export const PLAN_NAMES = Object.keys(PLAN_FEATURES);
export const CUSTOM_PLAN = 'Custom';
// No employee limit on any plan: pricing is by plan / features only.

/**
 * Plan names of older license files (Starter / Business / Pro, with a maxEmployees number that is now ignored).
 * Files without a features array get ALL features (treated as Pro) unless their plan is Basic/Standard.
 */
export const LEGACY_PLAN_NAMES = ['Starter', 'Business'];
export const isKnownPlan = (p) => PLAN_NAMES.includes(p) || p === CUSTOM_PLAN || LEGACY_PLAN_NAMES.includes(p);

/** Normalises a list of ids: only known ids, always including the core, in catalogue order. */
export const normalizeFeatures = (list) => {
  const set = new Set(CORE_FEATURES);
  for (const x of Array.isArray(list) ? list : []) if (FEATURES[x]) set.add(x);
  return FEATURE_IDS.filter((f) => set.has(f));
};

/**
 * Feature ids enabled for a license payload. `features` (the explicit final set) wins; core is always added.
 * Without it (older files) the plan defaults apply: Basic/Standard as listed, everything else (Starter, Business, Pro) = Pro.
 * No license (the trial) = Pro, so prospects see everything. Unknown ids are ignored (a newer vendor tool may know more).
 */
export function enabledFeatures(license) {
  if (!license || typeof license !== 'object') return [...PRO];
  if (Array.isArray(license.features)) return normalizeFeatures(license.features);
  return normalizeFeatures(PLAN_FEATURES[license.plan] || PRO);
}

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** Plan defaults for a plan name (Custom/unknown -> Pro). */
export const planDefaults = (plan) => normalizeFeatures(PLAN_FEATURES[plan] || PRO);

/**
 * Label for a feature set: the plan whose defaults match exactly, else Custom with the closest plan as basedOn
 * (fewest differences; `hint` wins a tie).
 */
export function labelForFeatures(features, hint = null) {
  const set = normalizeFeatures(features);
  for (const p of PLAN_NAMES) if (sameSet(set, planDefaults(p))) return { plan: p, basedOn: null };
  const diff = (p) => { const d = planDefaults(p); return set.filter((f) => !d.includes(f)).length + d.filter((f) => !set.includes(f)).length; };
  const best = [...PLAN_NAMES].sort((a, b) => diff(a) - diff(b) || (b === hint) - (a === hint))[0];
  return { plan: CUSTOM_PLAN, basedOn: PLAN_NAMES.includes(hint) && diff(hint) === diff(best) ? hint : best };
}

/** "Standard" or "Custom (based on Standard)" */
export const planLabel = (lic) => (lic?.plan === CUSTOM_PLAN ? `Custom${lic.basedOn ? ` (based on ${lic.basedOn})` : ''}` : (lic?.plan || ''));
