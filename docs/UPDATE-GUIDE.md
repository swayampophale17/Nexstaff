HOW TO UPDATE NEXSTAFF
======================

Updating never deletes your data. NexStaff takes a backup by itself before it
starts the new version.

1. PUSH FROM THE LAPTOP (same Wi-Fi / network as the shop PC)
-------------------------------------------------------------
1. On the shop PC (the one running NexStaff): open NexStaff > Settings > Server
   status and write down the IP address, for example 192.168.1.20.
2. On the laptop, open PowerShell in the D:\AMS folder.
3. Type:  $env:PATH='d:\tools\node22;'+$env:PATH
4. If the new version is not built yet:  npm run release -- 1.2.0
   (use the real version number; this also signs the installer).
5. Type:  npm run push-update -- 192.168.1.20
6. Enter the NexStaff administrator name and password when asked.
7. Wait. You will see "Uploading 100%", then "Upload verified", then dots, and at
   the end:  Updated to 1.2.0.  The shop PC restarts NexStaff by itself.

What the messages mean
- "Cannot reach NexStaff": wrong IP, the shop PC is off, NexStaff is not running,
  or the laptop is on a different network / the firewall blocks port 8888.
- "Wrong username or password": check the administrator login. After 5 wrong
  tries you must wait 15 minutes.
- "Signature rejected": the installer was not signed with the NexStaff update
  key. Rebuild it on the developer laptop with "npm run release".
- "Version ... is not newer": the shop already runs this version or a newer one.
- "NexStaff is busy": payroll or a background job is running. Wait a minute
  and run the command again.
- "No signature file": run "npm run update-keys" once (first time only), then
  build again.

2. UPDATE FROM A FILE (zip sent by Google Drive / WhatsApp)
-----------------------------------------------------------
1. Copy the release zip (NexStaff-<version>.zip) to the shop PC. Do not unzip it.
2. Open NexStaff on the shop PC > Settings > About > Updates.
3. Click "Update from file...", pick the zip, and press Open.
4. Read the question "Update to <version> now? NexStaff will restart." and click
   "Update now".
5. NexStaff closes and opens again by itself after about a minute.

If you only have a lone Setup file with no signature, the box "This file came
directly from the developer (unsigned)" must be ticked first. Leave it unticked
for anything you are not sure about.

Other way: unzip the file and double-click NexStaff-Setup-<version>.exe. The
installer closes the running NexStaff, updates it and opens it again.

IF SOMETHING GOES WRONG
-----------------------
- Your data is safe. Before each new version the first start makes a backup in
  the Data folder under  backups\preupgrade  (next to your other backups).
- To go back: install the previous NexStaff-Setup-<old version>.exe the same
  way, then restore the backup from Settings > Backups if the data looks wrong.
- Old installers received by push are kept (last 2) in the Data folder under
  updates.
- Still stuck: keep the PC as it is and contact the developer.


SEND DATA FROM THE LAPTOP TO THE SHOP PC
----------------------------------------
Use this to put the laptop's NexStaff data (employees, attendance, payroll) on the
shop PC. Both PCs must be on the same network and the shop PC must run NexStaff 1.1.4
or newer. The shop PC's current data is saved first (safety copy in its backups folder).

On the laptop, in the NexStaff folder:

  npm run push-data -- <shop-pc-ip> --replay-since "2026-11-09 08:00"

- Replace 2026-11-09 08:00 with the time the laptop copy was last in step with the shop
  PC. Punches the shop PC stored after that time are saved before the restore and
  re-applied afterwards (already present ones are skipped). Leave the option out to
  skip this: punches taken at the shop since then would be lost.
- It asks for the shop PC admin username and password (or set NEXSTAFF_ADMIN_USER and
  NEXSTAFF_ADMIN_PASS first).
- Other options: --port 8888, --file <backup file> (send a backup instead of a fresh
  copy of the laptop data), --sn <machine serial> (only if it cannot tell the machine).
- After the restore, sign in on the shop PC with the LAPTOP's logins.

GET OLD HISTORY FROM THE ATTENDANCE MACHINE
-------------------------------------------
Settings > Devices > "Request history from machine...", pick the start date. The machine
sends the punches it still stores; records NexStaff already has are skipped. Works only
if the machine's firmware supports it. Details are written to logsadms.log.
