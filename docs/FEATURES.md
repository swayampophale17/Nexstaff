# NexStaff features

Each item below was checked against the source code. Where a setting exists it is under Configuration or Settings in the app.

## Attendance

- **Live punches from the machine.** An eSSL or ZKTeco terminal (fingerprint or face) is set to "Cloud Server" and pushes punches to NexStaff over ADMS on the same port as the app (8888). The activity feed updates as punches arrive.
- **Automatic In/Out pairing.** The first punch of the day is In and the last is Out; the app works out hours worked from them.
- **Double-tap filter.** Punches by the same person within a short window (default 2 minutes, adjustable) are treated as one.
- **Late mark.** Optional rule with a grace period and a count of late marks that makes up a half day.
- **Missing-punch flag.** A day with one punch only is flagged so it can be corrected.
- **Absent by default.** A working day with no punch counts as absent until a punch arrives.
- **Half-day rules.** Optional thresholds: below a number of hours is a half day, below another is absent.
- **Weekly schedule.** Each weekday can be Full Day, Half Day, Custom Working Hours or Weekly Off, so a shop that works a short day on Tuesday can set it once. Overtime is optional.
- **Holidays and leave types.** Holidays are listed per date. Leave types have a monthly quota and can be paid or unpaid.
- **Muster roll and calendar.** Monthly calendar, muster roll view, unmatched punches, and import history.
- **Request history from the machine.** The app can ask the terminal to send its stored punch history again, to fill gaps.

## Employees

- Employee profiles with a month calendar, attendance summary, salary history and loans.
- Staff and Owner types. Owners are tracked for attendance but never paid through payroll.
- CSV export of the employee list.

## Leave

- Paid leave allowance per month (default 2), optional half-day leave, and optional carry forward of unused days.
- A half day can be set to use the paid leave allowance or not.

## Payroll

- Payroll dashboard for the month: gross, deductions, loan deductions, net, paid and pending.
- Generate the whole month, or one employee at a time; review each employee day by day (click a day to see punches or correct it), then finalize one payslip or all remaining. Finalized payslips are read-only until unlocked by an admin; a run can be locked.
- Deductions: absent days, half days, optional PF, ESIC, professional tax, LWF and TDS, set under Configuration.
- Loans: record a loan with a monthly deduction; the deduction is applied when a payslip is finalized. Loans can be edited and closed.
- Payslips can be printed or saved as PDF. The month's payroll can be exported to Excel or PDF.
- Mark a payslip as paid with a payment mode and note (for example UPI or cash); unmark if needed.
- All amounts are stored as integer paise.

## Backups

- Automatic daily, weekly and monthly backups, plus a copy before each update and before a restore.
- Backups are gzip-compressed. Optional encryption (AES-256-GCM).
- A restore test opens a backup read-only and checks it, without touching live data.

## Safety on shared PCs

- The app opens only on the Windows account that first ran it (the owner account); other accounts, such as remote desktop (vSpace) sessions, are blocked unless allowed in Settings.
- A login session is tied to the desk it was created on.
- Auto-lock after a set number of idle minutes asks for the password again.

## Access

- Desktop app (Electron) with a tray icon; closing the window keeps the server running so punches keep arriving.
- Optional browser access from other devices on the LAN, including phones (off by default; turn on in Settings). The layout is responsive, with a bottom navigation bar on small screens.
- Light and dark themes.

## Updates

- Push an update to the shop PC over the LAN, or choose "Update from file" in Settings.
- Update packages are signed with Ed25519 and the public key is built into the app; unsigned packages are refused unless explicitly allowed.
