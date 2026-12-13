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
- **Automatic trial** (no license file): starts at first start, all features (Pro), rollback-resistant (database + marker). Its length is ONE build-time setting: `DEFAULT_TRIAL_DAYS` (default 15) in `server/licenseConfig.js`; the trial clock, status API, lock and UI all follow it. Change it there and rebuild. `WARN_DAYS` (30, subscriptions) and `TRIAL_WARN_DAYS` (3, trial licenses) live in the same file.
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
The mapping lives in `server/licenseFeatures.js` (shared with the License Manager). The status API (`GET /api/license`) returns `enabledFeatures`; the `useLicense` hook exposes `features` and `hasFeature(id)`. **Hiding UI / blocking routes by feature is not done yet** (follow-up task).

## CLI

```
npm run license -- --code ABCD-2345-EFGH-6789 --name "Shop name" --plan Standard (--years 1 | --months 6 | --days 30 | --expires YYYY-MM-DD | --perpetual) [--trial] [--features payroll,leave,loans] [--support-until YYYY-MM-DD] [--out folder]
```

`--features` is the final list (default: the plan's own; core attendance is always added). The plan label follows the list. An end date is required (`--perpetual` only for exceptions). `--days` / `--months` / `--years` can be combined and count from today. `--trial` issues a trial license (needs an end date; plan defaults to Pro = all features).

## Customer steps

1. **Settings > License** shows the **machine code**; send it to you.
2. Import the `.nexlic` file there (or on the lock screen) as an administrator.

The machine code comes from the Windows machine id and the system drive volume serial: it survives reinstalling NexStaff and changes on a different PC or after reformatting the system drive (use "Change PC" in the License Manager).

## One-time setup (vendor)

`node scripts/license-keys.mjs` creates the key pair. The private key (`C:\Users\<you>\.nexstaff\license-signing.key`) stays outside the repository and must be backed up offline; the public key is embedded in `server/licensePublicKey.js`. Re-running refuses to overwrite.

## Developer override

`NEXSTAFF_LICENSE_DEV=1` treats the app as licensed (Pro). It is ignored in packaged builds.
