# NexStaff

NexStaff is an attendance and payroll desktop app for small shops. It receives punches from eSSL or ZKTeco biometric machines (fingerprint or face) using the machines' ADMS push, keeps attendance per day, and turns it into monthly payroll with payslips, loans and exports.

It runs on one Windows PC. The app, the web server and the SQLite database all live on that PC; there is no cloud service.

## Features

- Live attendance from the machine via ADMS push, with automatic In/Out pairing and a double-tap filter
- Late marks, missing-punch flags, absent-by-default, half-day rules and a weekly schedule (for example a half day on Tuesday)
- Paid leave allowance with half days and carry forward, holidays and leave types
- Employee profiles with calendar; owners are excluded from payroll
- Payroll dashboard, per-employee generate, review and finalize, payment mode, payslips (print or PDF), Excel and PDF export
- Loans with monthly deduction, edit and close
- Daily, weekly and monthly backups (gzip, optional encryption, restore test)
- Safety on shared PCs: owner Windows account only, session bound to the desk, auto-lock
- Browser and phone access on the LAN (off by default), responsive layout
- Updates pushed over the LAN or applied from a file, verified with Ed25519 signatures
- Tray icon so the server keeps receiving punches when the window is closed

Details: [docs/FEATURES.md](docs/FEATURES.md)

## Screenshots

The screenshots use generated demo data.

| Light | Dark |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard-light.png) | ![Dashboard](docs/screenshots/dashboard-dark.png) |
| ![Attendance](docs/screenshots/attendance-light.png) | ![Attendance](docs/screenshots/attendance-dark.png) |
| ![Employees](docs/screenshots/employees-light.png) | ![Employees](docs/screenshots/employees-dark.png) |
| ![Employee profile](docs/screenshots/employee-profile-light.png) | ![Employee profile](docs/screenshots/employee-profile-dark.png) |
| ![Payroll](docs/screenshots/payroll-light.png) | ![Payroll](docs/screenshots/payroll-dark.png) |
| ![Payroll review](docs/screenshots/payroll-review-light.png) | ![Payroll review](docs/screenshots/payroll-review-dark.png) |
| ![Settings](docs/screenshots/settings-light.png) | ![Settings](docs/screenshots/settings-dark.png) |

Phone:

<img src="docs/screenshots/phone-dashboard.png" width="260"> <img src="docs/screenshots/phone-payroll.png" width="260">

## Tech stack

- Electron (desktop shell, tray)
- React 19, Vite, Tailwind CSS
- Express REST API
- SQLite via better-sqlite3
- Packaged for Windows with electron-builder (NSIS installer)

## Setup

Requires Node.js 22.

Development:

```
npm install
npm run server    # API on port 8888
npm run dev       # Vite dev server
```

Run the tests with `npm test`.

Build a Windows installer:

```
npm run release
```

For first-time deployment (firewall, pointing the machine at the PC, backups) see [docs/SETUP.md](docs/SETUP.md). Developer notes are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and update steps in [docs/UPDATE-GUIDE.md](docs/UPDATE-GUIDE.md).

A fresh install (client edition) has no default account: it shows the activation screen (machine code + license import), then a first-run "Create admin account" screen, then the login page. See `docs/LICENSING.md`.

## Project structure

```
electron/    desktop shell, tray, server supervisor
server/      Express server, database, backups, update receiver
features/    one folder per area (attendance, payroll, employees, loans, ...), each with backend and frontend
src/         app shell, shared components and hooks
database/    schema.sql (the database file itself is not in the repo)
scripts/     release, update and signing scripts
tests/       node:test suites
docs/        setup, development, features, screenshots
```

## License

License: All rights reserved — see LICENSE
