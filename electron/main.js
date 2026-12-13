import { app, BrowserWindow, Menu, Tray, nativeImage, dialog, ipcMain, shell, utilityProcess, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs';
import net from 'net';
import http from 'http';
import os from 'os';
import crypto from 'crypto';
import { execFileSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { programDataRoot, readPointer, defaultDataDir } from '../server/dataLocation.js';
import { readOwner, recordOwnerIfMissing, shouldBlockLaunch, isNonOwner } from '../server/ownerAccount.js';
import { deskKeyDir, readDeskSecret, ensureDeskSecret, makeBinding } from '../server/deskKey.js';
import { createServerSupervisor } from './serverSupervisor.js';
import { isElevatedFromWhoami, shouldRelaunchDeElevated, FROM_INSTALLER_ARG } from './elevation.js';
import { appendLaunchLog, postShowWindow } from './launchLog.js';
import { shouldAsk, addRuleElevated } from './firewall.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Production environment variables are also handed to the server child process (see forkServer)
// (server/db.js relies on NEXSTAFF_PROD because process.mainModule is unavailable in ESM).
if (app.isPackaged) {
  process.env.NEXSTAFF_PROD = '1';
  process.env.NODE_ENV = 'production';
}


const PORT = Number(process.env.PORT) || 8888;

let mainWindow = null;
let tray = null;
let isQuitting = false;
let trayStatus = null;
const HIDDEN_START = process.argv.includes('--hidden');
const DASH = String.fromCharCode(8212);
const BALLOON_FLAG = () => path.join(app.getPath('userData'), 'nexstaff-tray-balloon.json');

// ---- Elevation: the NSIS installer is elevated; an app it starts inherits admin rights, and a normal launch
// later cannot signal it (UIPI blocks 'second-instance'). Relaunch de-elevated through explorer.exe. ----
function detectElevated() {
  if (process.platform !== 'win32') return false;
  try { return isElevatedFromWhoami(execFileSync('whoami', ['/groups'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })); } catch { return false; }
}
let relaunchingDeElevated = false;
if (app.isPackaged && process.platform === 'win32') {
  const elevated = detectElevated();
  if (elevated) console.warn('[Electron] WARNING: running elevated (administrator) - launched by installer?');
  if (shouldRelaunchDeElevated({ elevated, argv: process.argv })) {
    try {
      // explorer.exe starts the target at the logged-on user's integrity level (it drops our arguments, which also prevents a loop)
      spawn(path.join(process.env.WINDIR || 'C:\Windows', 'explorer.exe'), [process.execPath], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
      relaunchingDeElevated = true;
      console.warn('[Electron] relaunching without administrator rights.');
      app.exit(0);
    } catch (e) { console.error('[Electron] de-elevated relaunch failed, continuing elevated:', e.message); }
  }
}

// ---- Single instance: a second launch (shortcut) shows the existing window ----
function launchLogDir() {
  try {
    if (process.env.NEXSTAFF_DB_PATH) return path.join(path.dirname(process.env.NEXSTAFF_DB_PATH), 'logs');
    if (app.isPackaged) return path.join(readPointer() || defaultDataDir(), 'logs');
  } catch { /* fall through */ }
  try { return path.join(app.getPath('userData'), 'logs'); } catch { return path.join(process.cwd(), 'logs'); }
}
const launchLog = (line) => appendLaunchLog(launchLogDir(), line);

// Register BEFORE requesting the lock: the event can fire as soon as another launch is refused
app.on('second-instance', (_e, argv) => {
  launchLog('second-instance received argv=' + JSON.stringify(argv));
  showWindow();
});
const gotLock = relaunchingDeElevated ? false : app.requestSingleInstanceLock();
launchLog('launch: lock ' + (gotLock ? 'acquired' : 'not acquired') + ' argv=' + JSON.stringify(process.argv.slice(1)));
if (!gotLock && !relaunchingDeElevated) {
  // 'second-instance' cannot cross integrity levels, so also ask the running server (loopback) to show the window.
  // Await the request: exiting first would kill it.
  postShowWindow(PORT, { timeoutMs: 2000 }).then((r) => {
    launchLog('show-window via loopback status=' + r.status);
    app.exit(0);
  });
}

function showWindow() {
  if (!app.isReady()) { pendingShow = true; return; }
  if (!mainWindow || mainWindow.isDestroyed()) { mainWindow = null; createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(false);
  mainWindow.show();
  mainWindow.focus();
  // Re-shown from the tray: the renderer locks itself (clears the token, shows the lock screen)
  try { mainWindow.webContents.send('nexstaff:window-shown'); } catch { /* window going away */ }
}
let pendingShow = false;
let HIDDEN_START_OVERRIDE = false;

// ---- Desk binding: sha256(hostname|username|SESSIONNAME|MachineGuid), sent as X-Client-Binding ----
function machineGuid() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('reg', ['query', String.raw`HKLM\SOFTWARE\Microsoft\Cryptography`, '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const m = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out);
    return m ? m[1] : '';
  } catch { return ''; }
}
// The binding is deskId (first 32 hex of that hash) + HMAC with the server's desk key (%PROGRAMDATA%\NexStaff\desk.key),
// so a browser cannot forge one. The owner desk creates the key if missing (same code as the server); other desks only read it.
let deskIdCache = null;
let bindingCache = null;
function clientBinding() {
  if (bindingCache) return bindingCache;
  if (!deskIdCache) {
    const parts = [os.hostname(), os.userInfo().username, process.env.SESSIONNAME || '', machineGuid()];
    deskIdCache = crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
  }
  const dir = deskKeyDir();
  const secret = nonOwnerMode ? readDeskSecret(dir) : (readDeskSecret(dir) || ensureDeskSecret(dir));
  const b = makeBinding(secret, deskIdCache);
  if (b) bindingCache = b; // not cached while the key is missing, so a later call can still succeed
  return b;
}
const bootId = crypto.randomUUID(); // per app launch: lets the renderer tell a reload from a fresh start
ipcMain.on('nexstaff:boot-id', (e) => { e.returnValue = bootId; });
ipcMain.on('nexstaff:client-binding', (e) => { e.returnValue = clientBinding(); });

// ---- Owner-account guard ----
// The owner record lives in PROGRAMDATA/NexStaff (readable by every account); the data folder itself is
// ACL-restricted, so a non-owner account must never resolve, create or read it.
const ownerDir = () => path.join(programDataRoot(), 'NexStaff');
let nonOwnerMode = false;
/** Returns true when this launch must end. Sets nonOwnerMode when another account may open the UI only. */
async function ownerGuardRefuses() {
  if (!app.isPackaged) return false;
  try {
    const owner = readOwner(ownerDir());
    const me = os.userInfo().username;
    if (!isNonOwner(owner, me)) return false;
    if (shouldBlockLaunch(owner, me, false)) {
      dialog.showErrorBox('NexStaff', `NexStaff is available only on the owner's desk (account: ${owner.username}).`);
      return true;
    }
    if (!(await existingNexStaffServing())) {
      dialog.showErrorBox('NexStaff', 'NexStaff server is not running. Sign in on the Administrator desk first.');
      return true;
    }
    nonOwnerMode = true; // UI only: no server, no tray, no auto-start, no data folder access
  } catch (e) { console.error('[Owner guard]', e.message); }
  return false;
}
function recordOwner() {
  if (!app.isPackaged) return;
  try { recordOwnerIfMissing(ownerDir(), { username: os.userInfo().username, session: process.env.SESSIONNAME, hostname: os.hostname() }); } catch (e) { console.error('[Owner record]', e.message); }
}

// ---- Always-on background mode: start at Windows login, keep running in the tray ----
function loginItemOn() {
  try { return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin; } catch { return false; }
}
function setLoginItem(on) {
  try { app.setLoginItemSettings({ openAtLogin: Boolean(on), args: ['--hidden'] }); } catch (e) { console.error('[Login item]', e.message); }
}
const loginFile = () => path.join(app.getPath('userData'), 'nexstaff-login-item.json');
ipcMain.handle('nexstaff:get-login-item', () => loginItemOn());
ipcMain.handle('nexstaff:set-login-item', (_e, on) => {
  setLoginItem(on);
  try { fs.writeFileSync(loginFile(), JSON.stringify({ chosen: true, on: Boolean(on) })); } catch { /* best effort */ }
  return loginItemOn();
});
function applyLoginDefault() {
  if (!app.isPackaged) return;
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(loginFile(), 'utf8')); } catch { /* first run */ }
  if (saved?.chosen) return; // the user's toggle wins; on by default
  setLoginItem(true);
}

function fmtAgo(iso) {
  if (!iso) return 'never';
  const t = Date.parse(String(iso).includes('T') ? iso : String(iso).replace(' ', 'T') + 'Z');
  return Number.isNaN(t) ? 'never' : new Date(t).toLocaleString();
}

function buildTrayMenu() {
  const s = trayStatus;
  const device = s ? (s.device?.connected ? 'connected' : 'not connected') : 'starting...';
  return Menu.buildFromTemplate([
    { label: 'Open NexStaff', click: () => showWindow() },
    { type: 'separator' },
    { label: 'Device: ' + device, enabled: false },
    { label: 'Last punch: ' + fmtAgo(s?.lastPunchAt), enabled: false },
    { label: 'Last backup: ' + fmtAgo(s?.backup?.lastOkAt), enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => confirmQuit() }
  ]);
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }));
    tray.setToolTip('NexStaff ' + DASH + ' receiving attendance');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => showWindow());
    tray.on('right-click', () => tray.setContextMenu(buildTrayMenu()));
  } catch (e) { console.error('[Tray]', e.message); }
}

async function confirmQuit() {
  const { response } = await dialog.showMessageBox(mainWindow && mainWindow.isVisible() ? mainWindow : undefined, {
    type: 'warning', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, title: 'NexStaff',
    message: "Attendance won't be received and backups won't run while NexStaff is stopped. Quit?"
  });
  if (response === 0) { isQuitting = true; app.quit(); }
}

function maybeShowBalloon() {
  try {
    if (fs.existsSync(BALLOON_FLAG())) return;
    fs.writeFileSync(BALLOON_FLAG(), JSON.stringify({ shown: true }));
    tray?.displayBalloon({ title: 'NexStaff', content: 'NexStaff keeps running in the background', iconType: 'info' });
  } catch { /* best effort */ }
}

// ---- Data folder: open in Explorer, pick a new one, relaunch after a location change ----
ipcMain.handle('nexstaff:open-path', async (_e, p) => {
  if (typeof p !== 'string' || !p) return 'Invalid path';
  return shell.openPath(p);
});
// Save the page being previewed (the print stylesheet shows only the preview sheet) as a PDF the user names
ipcMain.handle('nexstaff:print-pdf', async (e, defaultName) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender) || mainWindow || undefined;
    const name = String(defaultName || 'document.pdf').replace(/[\/:*?"<>|]+/g, '_');
    const r = await dialog.showSaveDialog(win, { title: 'Save as PDF', defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    const data = await e.sender.printToPDF({ printBackground: true, preferCSSPageSize: true });
    fs.writeFileSync(r.filePath, data);
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not save the PDF.' };
  }
});
ipcMain.handle('nexstaff:pick-folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow || undefined, {
    title: 'Choose the NexStaff data folder',
    properties: ['openDirectory', 'createDirectory']
  });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle('nexstaff:pick-update-file', async () => {
  const r = await dialog.showOpenDialog(mainWindow || undefined, {
    title: 'Choose the NexStaff update (Setup .exe or release .zip)',
    properties: ['openFile'],
    filters: [{ name: 'NexStaff update', extensions: ['zip', 'exe'] }]
  });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle('nexstaff:pick-license-file', async () => {
  const r = await dialog.showOpenDialog(mainWindow || undefined, {
    title: 'Choose your NexStaff license file',
    properties: ['openFile'],
    filters: [{ name: 'NexStaff license', extensions: ['nexlic', 'json', 'txt'] }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  try {
    if (fs.statSync(r.filePaths[0]).size > 20000) return { error: 'That file is too large to be a license.' };
    return { text: fs.readFileSync(r.filePaths[0], 'utf8') };
  } catch { return { error: 'Could not read that file.' }; }
});
ipcMain.handle('nexstaff:confirm-update', async (_e, version) => {
  const { response } = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'question', buttons: ['Update now', 'Cancel'], defaultId: 1, cancelId: 1,
    title: 'NexStaff update', message: `Update to ${String(version).slice(0, 20)} now?`, detail: 'NexStaff will restart.'
  });
  return response === 0;
});
ipcMain.handle('nexstaff:relaunch', async () => {
  // app.exit() skips before-quit, so stop the server process (flushes SQLite) first
  await stopServer();
  app.relaunch();
  app.exit(0);
});

// ---- Windows Firewall one-time prompt at first run + Settings "Fix firewall" ----
const firewallFile = () => path.join(app.getPath('userData'), 'nexstaff-firewall.json');
const readFirewallChoice = () => { try { return JSON.parse(fs.readFileSync(firewallFile(), 'utf8')); } catch { return null; } };
const saveFirewallChoice = (answer) => { try { fs.writeFileSync(firewallFile(), JSON.stringify({ asked: true, answer, at: new Date().toISOString() })); } catch { /* best effort */ } };
ipcMain.handle('nexstaff:fix-firewall', async () => {
  const r = await addRuleElevated();
  if (r.ok) saveFirewallChoice('yes');
  return r;
});
async function maybeAskFirewall() {
  try {
    if (!app.isPackaged) return;
    if (!(await shouldAsk({ platform: process.platform, remembered: readFirewallChoice()?.asked }))) return;
    const { response } = await dialog.showMessageBox(mainWindow || undefined, {
      type: 'question', buttons: ['Yes', 'No'], defaultId: 0, cancelId: 1, title: 'NexStaff',
      message: 'Allow attendance machines to connect?',
      detail: '(Windows will ask for permission)'
    });
    if (response === 0) { const r = await addRuleElevated(); saveFirewallChoice(r.ok ? 'yes' : 'failed'); }
    else saveFirewallChoice('no');
  } catch (err) { console.error('[Firewall]', err.message); }
}

// ---- Helpers ----
function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, process.env.HOST || '0.0.0.0');
  });
}

const existingNexStaffServing = () => checkBackendHealth(5);

async function checkBackendHealth(maxTries = 15) {
  for (let i = 0; i < maxTries; i++) {
    const ok = await new Promise((resolve) => {
      const req = http.get(`http://localhost:${PORT}/api/health`, (r) => {
        r.resume();
        resolve(r.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.setTimeout(500, () => { req.destroy(); resolve(false); });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// The server (Express + SQLite) runs in its own process so heavy synchronous work never freezes the window.
// utilityProcess runs on the Electron binary, so the Electron-ABI better-sqlite3 loads (also from app.asar.unpacked).
let supervisor = null;

function forkServer() {
  const env = { ...process.env, PORT: String(PORT), NEXSTAFF_VERSION: app.getVersion(), ...(app.isPackaged ? { NEXSTAFF_CHANGELOG: path.join(process.resourcesPath, 'CHANGELOG.md'), NEXSTAFF_BUILD_INFO: path.join(process.resourcesPath, 'build', 'build-info.json') } : {}) };
  delete env.ELECTRON_RUN_AS_NODE;
  if (app.isPackaged) {
    env.NEXSTAFF_PROD = '1';
    env.NODE_ENV = 'production';
    env.NEXSTAFF_RESOURCES_PATH = process.resourcesPath;
  }
  return utilityProcess.fork(path.join(__dirname, 'serverEntry.js'), [], {
    env, cwd: process.cwd(), stdio: 'pipe', serviceName: 'NexStaff Server'
  });
}

function stopServer() {
  return supervisor ? supervisor.stop() : Promise.resolve();
}

async function startBackendServer() {
  if (!(await isPortFree(PORT))) {
    dialog.showErrorBox(
      'NexStaff server already running',
      `Port ${PORT} is already in use. Another NexStaff server is probably already running on this PC.\n\n` +
      'This window will open as a user interface only and will use the existing server.'
    );
    return false;
  }
  try {
    supervisor = createServerSupervisor({
      fork: forkServer,
      onMessage: (m) => {
        if (m && m.type === 'status') trayStatus = m;
        if (m && m.type === 'show-window') showWindow();
        // Backup-key protection (Windows DPAPI through Electron safeStorage); the server never sees an unprotected key at rest
        if (m && m.type === 'safe-storage') {
          let reply;
          try {
            if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows key protection is not available');
            reply = m.op === 'protect'
              ? { data: safeStorage.encryptString(String(m.data)).toString('base64') }
              : { data: safeStorage.decryptString(Buffer.from(String(m.data), 'base64')) };
          } catch (e) { reply = { error: e.message }; }
          supervisor && supervisor.send({ type: 'safe-storage-result', id: m.id, ...reply });
        }
      },
      onGiveUp: () => dialog.showErrorBox('NexStaff server stopped', 'The NexStaff server process crashed repeatedly and was not restarted. Close and reopen NexStaff.')
    });
    supervisor.start();
    console.log('[Electron] NexStaff server process started.');
    return true;
  } catch (err) {
    console.error('[Electron Error] Failed to start the server process:', err.message);
    return false;
  }
}

// Last resort: never leave the server holding the port if the main process goes away
process.on('exit', () => { try { supervisor?.killNow(); } catch { /* ignore */ } });

let quitting = false;
app.on('before-quit', (event) => {
  isQuitting = true;
  if (quitting || !supervisor || !supervisor.running) return;
  event.preventDefault();
  quitting = true;
  stopServer().finally(() => app.quit());
});
function iconPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'build', 'icon.png')
    : path.join(__dirname, '../build/icon.png');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 850,
    minWidth: 1024,
    minHeight: 720,
    title: `NexStaff ${app.getVersion()}`,
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      // Preload only uses contextBridge + ipcRenderer, which work in a sandboxed renderer
      sandbox: true
    }
  });

  // Keep the window title fixed instead of following the page <title>
  mainWindow.on('page-title-updated', (e) => e.preventDefault());

  const isDev = !app.isPackaged && process.env.NODE_ENV === 'development';
  const appOrigin = isDev ? 'http://localhost:3000' : null;

  const openExternal = (url) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  };

  // Deny new windows; open http(s) links in the system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  // Block navigation away from the app itself
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const internal = appOrigin ? url.startsWith(appOrigin) : url.startsWith('file://');
    if (!internal) {
      event.preventDefault();
      openExternal(url);
    }
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:3000');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Closing hides to the tray so attendance keeps being received
  mainWindow.on('close', (e) => {
    if (tray && !isQuitting) {
      e.preventDefault();
      mainWindow.hide();
      maybeShowBalloon();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  Menu.setApplicationMenu(null);
  if (await ownerGuardRefuses()) { isQuitting = true; app.quit(); return; }
  if (nonOwnerMode) { createWindow(); return; }
  applyLoginDefault();

  const started = await startBackendServer();
  if (started && (await checkBackendHealth(150))) recordOwner();
  createTray();
  const background = HIDDEN_START && !HIDDEN_START_OVERRIDE && tray;
  if (!background) createWindow();
  if (!background) maybeAskFirewall();

  app.on('activate', () => {
    showWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !(tray && !isQuitting)) {
    app.quit();
  }
});
