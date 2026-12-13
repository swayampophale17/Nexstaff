# NexStaff changelog

## 1.1.10 - 2026-12-13
- Security: punches are accepted only from your paired attendance machine. The machine pairs itself automatically the first time it connects after this update.
- Punches sent from any other device on the network are ignored and recorded as a warning.
- If the machine's IP address changes (for example after a router restart), it keeps working and the new address is saved.
- Security: with "Browser access" off, only the real NexStaff desktop app can sign in; other devices on the network can no longer pretend to be it. After updating, sign in once again.

## 1.1.9 - 2026-11-22
- Updates now ask for Windows permission when needed and reopen the old version if an update fails.
- Payroll review: one combined salary box, shown below the attendance calendar and the Loans box.
- Net pay is rounded to the nearest rupee (shown as a Round off line); payslip, dashboard, exports and Mark paid use the same amount.
- Payroll review opened from an employee profile goes Back to that profile; finalizing returns to the Employees list ready to search.
- Loan amounts in the payroll review save automatically.
- Calendar days covered by the paid-leave allowance show a "Paid leave" tag instead of a deduction.
- Print review and Print payslip open one preview with Print, Save as PDF and Close.
- Loans can be edited, deleted (until a deduction is recorded) or closed.
- Machine log moved to Settings > Advanced, in plain words; app traffic no longer fills the log.

## 1.1.8 - 2026-11-21
- Payroll dashboard: every employee for the month in one list, with Excel and PDF export.
- Generate one employee's payroll straight from their profile.
- Dashboard reminder when last month's payroll is not finished or paid.
- Mark paid now records how it was paid (Cash, Bank, UPI, Cheque).
- Half days now use the monthly paid leave (2 half days = 1 leave); can be switched off in Configuration.
- Paid leave carry forward now works: unused paid leave rolls into the next month (when switched on).
- Payslip and payroll review show clear Days and Salary boxes (present, half days, absent, paid leave, paid days, daily rate, deductions, net).
## 1.1.7 - 2026-11-21
- Fits every screen â€” phones, tablets, laptops and big monitors (calendar, buttons and text resized)

## 1.1.6 - 2026-11-11
- Fixed: opening an employee (or payroll review) from a scrolled list now starts at the top; going Back returns to where you were in the list.
- Monthly backups are now kept for 4 years by default; change it in Settings â†’ Backups
- Back from a profile returns to the same page and position in the list

## 1.1.5 - 2026-11-10
Smoother updates and a tidy-up tool.
- Fixed: after an update, clicking the NexStaff icon now always shows the window.
- NexStaff restarts after an update without admin rights, like a normal start.
- New tidy-up tool (admin) to clean up double-tap punches.
- More automatic checks on the attendance-history import.
- Click a day in the calendar to see everyone's punches for that day in the activity feed (all punches, scrollable, with a people/punch count).
- Attendance: the activity feed can be viewed for any date; "Live" shows only for today.
- Desktop layout on every Windows PC; the phone layout applies only on phones and tablets.
- The salary column is removed from the Employees list.
- The month arrows inside an employee profile change only that profile, not the top bar.

## 1.1.4 - 2026-11-09
Bring your old attendance history over, and send data from the laptop to the shop PC.
- A new machine connection now asks the machine to send ALL its stored punches (before, a machine that had already uploaded elsewhere stayed silent).
- Devices tab: "Request history from machine..." asks the machine for punches from a date you pick. Records already in NexStaff are skipped. It works only if the machine's firmware supports it.
- Send data from the laptop to the shop PC over the network (developer command). Punches the shop PC collected meanwhile are put back afterwards.
- Fixed: Settings > About now shows an update as installed, instead of staying on "applying".

## 1.1.3 - 2026-11-09
Use NexStaff from your phone or tablet, and easier updates.
- Phone and tablet: when browser access is on, open NexStaff in your phone's browser and it now fits the screen, with tabs at the bottom and easy cards instead of wide tables. Use "Add to Home Screen" to keep it like an app.
- Update from the laptop over the network: the developer can send an update to your shop PC over the shop network. You will see it in Settings > About.
- Update from a file: save the update zip (sent by Drive or WhatsApp), then choose it in Settings > About > Update from file. NexStaff checks the file is genuine and refuses anything changed or unsigned.
- Browser/phone: refreshing the page keeps you signed in; closing the browser signs you out.
- A new "HOW TO UPDATE.txt" is included in the download with simple steps.
- Clearer wording when marking an employee Inactive: it now explains that the attendance machine record is kept unless you choose to remove it.

## 1.1.2 - 2026-11-09
Login hardening and backup tidy-up.
- Password is asked every time NexStaff starts; the update signs out old sessions.
- Pre-update backup is now compressed like the others.

## 1.1.1 - 2026-11-09
Safer for shops with several desks (vSpace), plus a locked-down login.
- Activity feed: the employee's name is no longer hidden on long rows (for example a late mark).
- Several desks (vSpace): the NexStaff server runs only under the owner's Windows account. Other accounts see the login page through the running server, or a "server not running" message.
- New setting "Allow other Windows accounts" lets you control this.
- The data folder is locked to the owner's account when you install.
- Your login is tied to your Windows account, session and PC.
- NexStaff locks itself after some idle minutes (Settings > Security, default 10) and when you reopen it from the tray.
- Browser access (off by default): when you turn it on, open http://<server-ip>:8888 from any PC or phone on the shop network.
- Devices: shows "Last heard N s ago" and a "Check connection" button that tells you what is wrong.
- After NexStaff restarts, the attendance machine reconnects by itself in about 1 minute.
- Dates are shown the same way everywhere (01 Jan 2026).
- The installer now installs for all Windows accounts.
## 1.1.0 - 2026-11-08
The single-PC release. NexStaff now runs on one PC that keeps all your data.
- Attendance machine (ADMS) punches arrive live, and you can import the machine's user list.
- Punches are paired automatically into In/Out times for each day.
- Payroll is reviewed and finalized one employee at a time, with a clear summary.
- Loans: you can override the monthly deduction for a month when needed.
- Leave balance is tracked for each employee.
- You can add owners, each with their own sign-in.
- Backups run daily, weekly and monthly, are compressed, and can be encrypted with a password.
- NexStaff test-restores a backup regularly, so you know your backups really work.
- A backup is taken automatically before an update changes anything.
- NexStaff keeps running in the system tray, so attendance is received even with the window closed.
- It can start with Windows (always-on mode).
- Choose 12-hour or 24-hour time display.
- Settings now has an About section with the version and this list of changes.
- A simpler install: one installer, a READ ME FIRST guide and a firewall helper.

