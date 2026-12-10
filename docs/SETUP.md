# NexStaff Setup

## Install
`npm run package:win` builds one installer into `release/NexStaff/` (with READ ME FIRST.txt and Allow-Firewall.cmd) and zips it as `release/NexStaff.zip`:
- **NexStaff-Setup-<ver>.exe** - install on the one PC that runs NexStaff. Shortcut: "NexStaff". It always runs the embedded server and database, and upgrades an existing NexStaff install in place.

NexStaff runs on one PC only. It installs to `D:NexStaffApp` (or `C:NexStaffApp` when there is no fixed D: drive; per-user, no admin rights needed) and keeps the database in the sibling `D:NexStaffData`. It serves the REST API and receives terminal punches, all on port 8888. Settings > Server status shows the PC's LAN IP addresses; use them only to configure the attendance machine.

## Data folder and backups
- The database is `<data folder>\nexstaff.sqlite` and backups are in `<data folder>\backups`. Everything is in `D:\NexStaff` - `App` = program, `Data` = your data. Back up the Data folder. If the program is installed somewhere not writable (e.g. Program Files) the data goes to `D:\NexStaff Data` (or `C:\NexStaff Data`) instead. A folder chosen in Settings is remembered in `%PROGRAMDATA%\NexStaff\data-location.json` and overrides the default. Upgrades keep the existing install location.
- Updating or reinstalling NexStaff never touches this folder; your data is kept.
- On first start a database from an older location (the old pointer target, `D:\NexStaff Data`, `C:\NexStaff Data`, `%PROGRAMDATA%\NexStaff\database`, in that order) is migrated into `Data` automatically (SQLite backup, integrity check, backups copied, never overwriting); the old folder is renamed `database_migrated_<time>` and not deleted.
- Settings > Data folder shows the path, opens it, and lets an administrator move it (the data is copied, the app restarts, and the old copy is left in place).
- To back up: Settings > Create backup, and regularly copy the whole data folder to a pen drive or another PC.

## vSpace / multi-desk
- NexStaff opens only on the **owner's Windows account** (the one that first ran it, e.g. `Administrator` on the Console desk). Other accounts (staff desks such as `ShopUser`) see "NexStaff is available only on the owner's desk". The owner is recorded in `owner-account.json` in the data folder. To allow other accounts: Settings > Advanced > "Allow other Windows accounts to open NexStaff".
- If NexStaff is already serving on port 8888, a second launch opens its window against that server instead of starting another.
- Sign-in is tied to the desk (hostname, Windows account, session, machine id); a token copied to another desk is rejected. Plain browsers are refused unless Settings > Advanced > "Allow browser access" is on.
- **Lock, don't sign out**: NexStaff locks after the idle time in Settings > Security (default 10 minutes, 0 = off) and whenever the window is reopened from the tray. Closing the window hides it to the tray so attendance keeps being received; signing out is not needed when leaving the desk.

## ADMS device setup (eSSL / ZKTeco)
On the terminal open Comm. > Cloud Server Setting and set:
- Server address: this PC's LAN IP (shown in Settings > Server status)
- Server port: 8888
- Enable domain name: off

Punches are pushed to `/iclock/cdata`. Keep `TCP_AUTO_SYNC=false` if another application already holds the device TCP connection (port 4370).

## Firewall
Allow inbound TCP 8888 on this PC (attendance machine):
```
netsh advfirewall firewall add rule name="NexStaff" dir=in action=allow protocol=TCP localport=8888
```

## First login
Sign in with the admin username and password set via `ADMIN_USERNAME` / `ADMIN_PASSWORD` (synced to the database on every server start). Change the default password immediately. The packaged exe does not read `.env`.

## .env keys (see `.env.example`)
| Key | Purpose |
| --- | --- |
| PORT | Single port for UI/API and ADMS push (default 8888) |
| HOST | Bind address (default 0.0.0.0) |
| NODE_ENV | `production` uses the visible data folder |
| ADMS_PORT | Deprecated; ignored (a warning is logged) |
| TCP_AUTO_SYNC | Enable TCP polling of the terminal (default false) |
| ADMIN_USERNAME / ADMIN_PASSWORD | Admin login |
| NEXSTAFF_DB_PATH | Optional database path override (used by tests) |
| NEXSTAFF_PROGRAMDATA / NEXSTAFF_DRIVES | Test-only overrides for the pointer/legacy root and the candidate drive list |

## Updating (push / file)
See `docs/UPDATE-GUIDE.md` (shipped as `HOW TO UPDATE.txt`). An update is installed only if its SHA-256 matches and its Ed25519 signature verifies against the public key embedded in the server (`server/updatePublicKey.js`, `build/update-public-key.pem`). Only administrators can push (`/api/admin/update/*`). The push client sends `X-NexStaff-Push: 1`, which only skips the desk-binding check for a valid binding-less admin session on those routes, never authentication. Anyone with an admin password on the LAN can push a signed installer, so keep admin passwords strong. Unsigned files are refused unless an admin ticks the "unsigned" box on the server PC itself. The last 2 installers are kept in `<Data>\updates`.
