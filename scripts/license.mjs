// Vendor tool: issue a license file for one PC (a subscription, or a trial license with --trial).
// npm run license -- --code XXXX-XXXX-XXXX-XXXX --name "Shop name" --plan Standard (--years 1 | --months 6 | --days 30 | --expires YYYY-MM-DD | --perpetual) [--trial]
//                    [--features payroll,leave,loans] [--support-until YYYY-MM-DD] [--out folder]
// The signing format lives in server/licenseLogic.js (issueLicense), shared with the local License Manager.
import fs from 'node:fs';
import path from 'node:path';
import { licenseKeyPath } from './license-keys.mjs';
import { PLAN_NAMES } from '../server/licenseFeatures.js';
import { issueLicense, licenseFileName, normalizeMachineCode, addPeriod, localDate, isDateStr } from '../server/licenseLogic.js';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] === undefined ? true : process.argv[++i];
}
const fail = (m) => { console.error(m); process.exit(1); };

if (!normalizeMachineCode(args.code)) fail('--code must be the 16-character machine code (XXXX-XXXX-XXXX-XXXX) shown in Settings > License.');
if (typeof args.name !== 'string' || !args.name.trim()) fail('--name "Shop name" is required.');
// A trial license defaults to all features (Pro) when no --plan / --features is given
const plan = PLAN_NAMES.find((p) => p.toLowerCase() === String(args.plan || (args.trial ? 'Pro' : '')).toLowerCase());
if (!plan) fail(`--plan must be one of: ${PLAN_NAMES.join(', ')}.`);
// --features a,b,c = the final feature list (default: the plan's own); core attendance is always included
const features = typeof args.features === 'string' ? args.features.split(',').map((x) => x.trim()).filter(Boolean) : undefined;

// Licenses have an end date (perpetual only when asked for explicitly). Period: --days N, --months N, --years N (combinable) or --expires date.
let expiresAt = null;
const whole = (name, max) => {
  if (args[name] === undefined) return 0;
  const n = Number(args[name]);
  if (!Number.isInteger(n) || n < 1 || n > max) fail(`--${name} must be a whole number from 1 to ${max}.`);
  return n;
};
const period = { days: whole('days', 3650), months: whole('months', 120), years: whole('years', 10) };
if (args.expires !== undefined) { if (!isDateStr(args.expires)) fail('--expires must be YYYY-MM-DD.'); expiresAt = args.expires; }
else if (period.days || period.months || period.years) expiresAt = addPeriod(localDate(Date.now()), period);
else if (!args.perpetual) fail('An end date is required: use --years 1, --months 6, --days 30, --expires YYYY-MM-DD, or --perpetual (exceptional).');
const type = args.trial ? 'trial' : 'subscription';
if (type === 'trial' && !expiresAt) fail('A trial license needs an end date (--days / --months / --expires).');

const keyFile = licenseKeyPath();
if (!fs.existsSync(keyFile)) fail(`License signing key not found at ${keyFile}. Run: node scripts/license-keys.mjs`);

let issued;
try {
  issued = issueLicense({
    customerName: args.name, machineCode: args.code, plan, features, expiresAt, supportUntil: args['support-until'] || null, type
  }, fs.readFileSync(keyFile, 'utf8'));
} catch (e) { fail(e.message); }
const { payload, file } = issued;
const out = path.resolve(typeof args.out === 'string' ? args.out : '.', licenseFileName(payload.customerName, payload.machineCode));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(file, null, 2));
console.log(`License ${payload.licenseId} (${type === 'trial' ? 'TRIAL, ' : ''}${plan}, ${payload.plan === 'Custom' ? `Custom based on ${payload.basedOn}, ` : ''}${payload.features.length} features, ${payload.expiresAt ? `ends ${payload.expiresAt}` : 'perpetual'}) written to ${out}`);
