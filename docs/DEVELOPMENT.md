# NexStaff Development

## Node
Use Node 22. In PowerShell: `$env:PATH='d:\tools\node22;'+$env:PATH`

## npm scripts
| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run server` | Express API (dev DB is created at `database/nexstaff.sqlite`) |
| `npm run build` | Vite production build to `dist/` |
| `npm run lint` | oxlint |
| `npm test` | Node test runner over `tests/**` |
| `npm run package:win` | Build the Windows installer and the release zip |
| `npm run release -- <version>` | Bump the version, check the CHANGELOG entry, run `package:win` |

## Tests
`tests/*.test.js` and `tests/unit/*.test.mjs`. Integration tests use a temporary database via `NEXSTAFF_DB_PATH`.

## package:win and the ABI swap
`scripts/package-win.mjs` backs up the Node-ABI `better_sqlite3.node`, installs the Electron ABI 132 binary, runs `vite build` and `electron-builder`, verifies the packaged binary, copies the two exes into `release/`, then restores the Node binary so tests and dev keep working. Build output goes to `dist-electron/` (git-ignored).

## Releasing a version
1. Add a `## <version> - <date>` section at the top of `CHANGELOG.md` (plain English, for the shop owner).
2. Run `npm run release -- 1.2.0`. It sets `package.json` to that version, fails if the CHANGELOG has no entry for it, then runs `package:win`.
3. `release/NexStaff-<version>.zip` holds `NexStaff/` with `NexStaff-Setup-<version>.exe`, READ ME FIRST.txt, Allow-Firewall.cmd, WHATS-NEW.txt and VERSION.txt.

`package:win` itself also fails when CHANGELOG.md has no entry for the current version. The CHANGELOG and `build/build-info.json` (written at build time) ship inside the app for Settings > About. On the first start after an upgrade the app takes a pre-update backup (compares the stored last-run version with the app version) and shows an "Updated to X" toast once.

## Folder structure
```
assets/      source logos (icon.svg, logo-wordmark.svg)
build/       icon.ico / icon.png used by electron-builder
database/    schema.sql (dev DB is generated, git-ignored)
docs/        SETUP.md, DEVELOPMENT.md
electron/    main.js, preload.js
features/    attendance, audit, auth, configuration, dashboard, employees, loans, payroll, settings (frontend/ + backend/)
public/      favicon.svg
release/     final exes (git-ignored)
scripts/     package-win.mjs
server/      server.js, db.js
src/         App, context, shared components, utils
tests/       integration tests, unit/
```

## Signing and pushing updates
- Once: `npm run update-keys` creates the Ed25519 pair. The PRIVATE key lives at `%USERPROFILE%\.nexstaff\update-signing.key` (override: `NEXSTAFF_UPDATE_KEY`), never in the repo; back it up offline. The public key is committed as `build/update-public-key.pem` and `server/updatePublicKey.js`. Do not regenerate it once shops are installed (they would reject new builds).
- `package:win` signs the Setup exe (Ed25519 over its SHA-256) and writes `NexStaff-Setup-<ver>.exe.sig` and `manifest.json` into `release/NexStaff/` (and the zip). No key means a warning and an unsigned build.
- Push: `npm run push-update -- <server-ip> [--port 8888] [--file <Setup.exe>] [--force]` (env `NEXSTAFF_ADMIN_USER` / `NEXSTAFF_ADMIN_PASS` skip the prompts). Server code: `server/updateReceiver.js`. UI: Settings > About > Updates (also "Update from file...").
- A pre-update backup is taken automatically on the first start of a new version (`<Data>\backups\preupgrade`).
