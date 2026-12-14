# NexStaff licensing (vendor guide)

Licensing is offline and per PC. Each PC has a machine code; a license file (.nexlic, Ed25519-signed) is made for exactly that code.
Issue licenses with the local **License Manager** (`license-manager/`, a portable Windows exe: `license-manager\dist\NexStaff-License-Manager.exe`, built with `npm run build:exe` there; see its README) or the CLI below. Both use the same signing code (`server/licenseLogic.js`).

## Subscriptions

- A license is a **yearly subscription** with an end date (older perpetual files, with no end date, still verify).
- **30 days before the end date** (WARN_DAYS): banner "Your subscription ends on <date> — renew before this date. Contact 86694 39226." Everything works.
- **On the end date (and when a trial ends): full lock.** After sign-in the app shows only a lock screen: import / paste a new license, copy the machine code, the contact number, and **Export / back up my data** (full backup file + CSV of employees, daily attendance and punches). Sign-in still needs the admin password, so staff cannot export salary data.
- While locked the API answers HTTP 402 `{ code: 'license_locked' }` except: sign-in/auth, `/api/license/*` (status, import, export), `/api/admin/update/*` and `/api/admin/backups/*` (updates and data push still work), and health.
- **Never locked**: punches from the attendance machine (`/iclock`) are accepted and stored; scheduled automatic backups keep running.
- **Clock rollback**: the latest time ever seen is kept in the database and in the hidden ProgramData marker. If the PC date is more than 48 h behind it, a paid license locks with "PC date looks wrong". Small drift (NTP jitter, up to 48 h) does not lock. Recovery: fix the date, or import a newly issued license (a license id not imported before re-bases the record).
- Importing a valid license unlocks at once, no restart. The contact number lives in one constant: `SUPPORT_PHONE` in `server/licenseLogic.js`.
- **Automatic trial: OFF by default (client edition).** `DEFAULT_TRIAL_DAYS` in `server/licenseConfig.js` is `0` = disabled; a number > 0 re-enables the old rollback-resistant 15-day style trial (all features) and every part (clock, status API, lock, UI) follows it. With 0, an install with no license file is **not activated**: the API answers 402 `license_locked` (state `not-activated`) except auth bootstrap, license routes, `/iclock` (punches are still stored) and health. Prospects get a **trial license** instead.
- **Trial license** (per prospect, from the License Manager or `--trial`): a normal signed license with `type: 'trial'`, any length and any feature set (all by default). NexStaff shows "Trial: X days left" (Settings > License badge "Trial"), warns in the last 3 days, and locks on the end date with "Your trial ended on ...". Convert by issuing a normal (paid) license for the same client. Files without `type` (all older ones) are subscriptions; the field is only written for trials, so the format of subscriptions is unchanged.
- **Periods**: any end date. Presets (7 days, 1 month, 3 months, 6 months, 1 year, 2 years; `PERIOD_PRESETS` in `server/licenseLogic.js`) or a custom end date in the Manager; month additions clamp to month end (31 Jan + 1 month = 28 Feb). Renewal adds the chosen period to the later of the old end date and today.

## Plans and features (no employee limit)

Employees are unlimited on every plan. A license stores the **final features list** (`features`); `plan` is a label: Basic, Standard, Pro, or Custom (with `basedOn`).

| Plan | Features |
|------|----------|
| Basic | core attendance: employees, machine + live punches, calendar, dashboard (always on, cannot be removed) |
| Standard | Basic + payroll, payslips, leave |
| Pro | Standard + loans, phone/browser access, multi-desk, Excel and PDF exports |

Any combination is possible (e.g. Standard + loans, Basic + exports). Older files without `features` get the defaults of their plan (Basic/Standard) or all features (Starter, Business, Pro); any old `maxEmployees` is ignored.
The mapping lives in `server/licenseFeatures.js` (shared with the License Manager). The status API (`GET /api/license`) returns `enabledFeatures`; the `useLicense` hook exposes `features` and `hasFeature(id)`. 

### Feature gating (UI and server)

- **UI**: items of a feature that is not in the plan are hidden completely (not greyed): sidebar items (an empty "Payroll" group disappears), pages (a stale/direct navigation to a hidden page returns to the dashboard with a toast "Not included in your plan"), tabs, cards and buttons. Changing the license (import) updates everything at once, no restart. Data is never deleted; re-enabling a feature shows the old data again.
- **Server**: `server/featureGate.js` (mounted on `/api` after sign-in and the lock gate) answers **403** `{ code: 'feature_not_in_plan', feature }`. Never gated: `/iclock` punches, auth, license routes, backups, updates, health, settings reads, employees, attendance, dashboard data and the day-by-day breakdown `GET /payroll/:month/employee/:id` (it feeds the attendance calendar). The data export on the lock screen (`/license/export/data`) stays available in every plan.
- **Phone/browser access** (`remote_access`): without it, browsers (no desktop binding) are refused whatever `allow_browser_access` says. **Multi-desk** (`multi_desk`): without it the "other Windows accounts" switch is mirrored as OFF to the launcher (`owner-account.json`) whatever the setting says; the owner's desktop is never affected.

| Feature | Hidden screens / routes |
|---|---|
| payroll | Payroll page, dashboard payroll cards/reminders/quick actions/gross-net columns, profile payroll button + Salary/Payroll tabs + Net payable/base salary cards, calendar day deductions, `/api/payroll/*` |
| payslips | Payslip button/modal (payroll page and review) |
| leave | Configuration "Leave & deductions" + "Leave types" tabs, leave balance panel, "On leave" rows/cards/filter, leave types in the day dialog, `/api/configurations/leave-types` |
| loans | Loans page, loan cards/columns/sections in dashboard, payroll, review and profile, Add loan, `/api/loans/*`, `/api/payroll/:id/items/:itemId/loan-deductions` |
| remote_access | Settings "Allow browser access"; browser sign-in refused |
| multi_desk | Settings "Allow other Windows accounts"; other accounts refused |
| export_excel | "Export CSV" on tables and the muster roll, payroll "Excel" |
| export_pdf | Print / Save as PDF in the print preview, payroll "PDF", "Print review" |

Settings > License shows the **Included features** as chips; the "Support (AMC) until" row is hidden when not set.

## First-run onboarding (client edition)

The installer is run by you at every client. A fresh install flows:

1. **Activation screen** (before any sign-in): machine code with a Copy button and "Activate: import license file / paste license". No sign-in form, no data. Public endpoints: `GET /api/license/public` (machine code + which step to show), `POST /api/license/activate`.
2. After a valid license is imported: **Create admin account** (username defaults to `admin`, password + confirm, minimum 6 characters, "write it down" note). `POST /api/auth/setup-admin` works only while **zero users exist AND the license is valid (not locked)**; otherwise 403. There is **no default password** anywhere in the client edition (the old `admin`/`admin123` seed is gone; it exists only as a test hook, `NEXSTAFF_SEED_DEFAULT_ADMIN=1`).
3. The normal **login page**, which has a small "License / machine code" link (code + import) for renewals, also while locked. `POST /api/license/activate` only works while the app is locked/not activated (or no users exist); on a valid, unlocked install the license must be imported by an administrator in Settings > License.

Existing installs: users already exist, so create-admin is skipped; a license already present goes straight to login; an expired license keeps the post-login lock screen. An existing install that relied on the old automatic trial and has no license file now shows the activation screen until a license is imported.

## CLI

```
npm run license -- --code ABCD-2345-EFGH-6789 --name "Shop name" --plan Standard (--years 1 | --months 6 | --days 30 | --expires YYYY-MM-DD | --perpetual) [--trial] [--features payroll,leave,loans] [--support-until YYYY-MM-DD] [--out folder]
```

`--features` is the final list (default: the plan's own; core attendance is always added). The plan label follows the list. An end date is required (`--perpetual` only for exceptions). `--days` / `--months` / `--years` can be combined and count from today. `--trial` issues a trial license (needs an end date; plan defaults to Pro = all features).

## Customer steps

1. **Settings > License** shows the **machine code**; send it to you.
2. Import the `.nexlic` file there (or on the lock screen) as an administrator. On a fresh install the activation screen shows the code before anyone has signed in.

The machine code comes from the Windows machine id and the system drive volume serial: it survives reinstalling NexStaff and changes on a different PC or after reformatting the system drive (use "Change PC" in the License Manager).

## One-time setup (vendor)

`node scripts/license-keys.mjs` creates the key pair. The private key (`C:\Users\<you>\.nexstaff\license-signing.key`) stays outside the repository and must be backed up offline; the public key is embedded in `server/licensePublicKey.js`. Re-running refuses to overwrite.

## Developer override

`NEXSTAFF_LICENSE_DEV=1` treats the app as licensed (Pro). It is ignored in packaged builds.
