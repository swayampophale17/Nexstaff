// Packages the Windows build with the Electron-ABI better-sqlite3 binary,
// then restores the Node binary in node_modules for tests/dev.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { changelogEntry, whatsNewText } from '../server/versionLogic.js';
// Keep caches and build temp (NSIS/7z) off C: so builds work regardless of the calling shell.
const toolsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools');
process.env.ELECTRON_BUILDER_CACHE = path.join(toolsDir, 'eb-cache');
process.env.ELECTRON_CACHE = path.join(toolsDir, 'electron-cache');
fs.mkdirSync(path.join(toolsDir, 'build-tmp'), { recursive: true });
process.env.TMP = process.env.TEMP = path.join(toolsDir, 'build-tmp');
// Not imported from server/updateReceiver.js: that pulls in better-sqlite3, which locks the .node file we swap below.
const signDigest = (hex, pem) => crypto.sign(null, Buffer.from(hex, 'hex'), crypto.createPrivateKey(pem)).toString('base64');

// Sign the Setup exe (Ed25519 over its SHA-256) so servers accept it as a push/file update. Missing key = warn, no signature.
function signRelease(exe, dir, version) {
  const keyFile = process.env.NEXSTAFF_UPDATE_KEY || path.join(os.homedir(), '.nexstaff', 'update-signing.key');
  if (!fs.existsSync(keyFile)) {
    console.warn(`WARNING: signing key not found (${keyFile}). Release is UNSIGNED; run "npm run update-keys" once. Push/file updates will be refused.`);
    return;
  }
  const digest = sha(exe);
  const signature = signDigest(digest, fs.readFileSync(keyFile, 'utf8'));
  fs.writeFileSync(exe + '.sig', signature);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version, sha256: digest, size: fs.statSync(exe).size, signature }, null, 2));
  console.log('Signed', path.basename(exe));
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bsDir = path.join(root, 'node_modules', 'better-sqlite3');
const nodeBin = path.join(bsDir, 'build', 'Release', 'better_sqlite3.node');
const backup = nodeBin + '.nodeabi.bak';
const outRoot = path.join(root, 'dist-electron');
const unpackedBinary = (outDir) => path.join(outDir, 'win-unpacked', 'resources', 'app.asar.unpacked',
  'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
const outDir = path.join(outRoot, 'server');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const isWin = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: isWin, cwd: root, ...opts });
  return r.status === 0;
}
function dlopenCheck(file) {
  const code = `try{process.dlopen({exports:{}},${JSON.stringify(file)});console.log('LOADED')}catch(e){console.log('ERR '+e.message)}`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: (() => { const e = { ...process.env }; delete e.ELECTRON_RUN_AS_NODE; return e; })() });
  return (r.stdout || '') + (r.stderr || '');
}

let failed = false;
try {
  const versionEarly = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const changelogText = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  if (!changelogEntry(changelogText, versionEarly)) throw new Error(`CHANGELOG.md has no entry for version ${versionEarly}`);
  fs.writeFileSync(path.join(root, 'build', 'build-info.json'), JSON.stringify({ version: versionEarly, buildDate: new Date().toISOString() }));
  const electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  fs.copyFileSync(nodeBin, backup);
  console.log('Backed up Node binary', sha(backup));

  const prebuild = path.join(root, 'node_modules', '.bin', isWin ? 'prebuild-install.cmd' : 'prebuild-install');
  const ok = run(`"${prebuild}"`, ['--runtime', 'electron', '--target', electronVersion, '--arch', 'x64', '--platform', 'win32', '--force'], { cwd: bsDir });
  if (!ok) {
    const alt = process.env.ELECTRON_SQLITE_BINARY;
    if (!alt || !fs.existsSync(alt)) throw new Error('prebuild-install failed and ELECTRON_SQLITE_BINARY not usable');
    fs.copyFileSync(alt, nodeBin);
    console.log('Used ELECTRON_SQLITE_BINARY fallback');
  }
  const pre = dlopenCheck(nodeBin);
  if (!/NODE_MODULE_VERSION 132/.test(pre)) throw new Error('Source binary is not Electron ABI 132: ' + pre);

  if (!run('npx', ['vite', 'build'])) throw new Error('vite build failed');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const { createRequire } = await import('node:module');
  const asar = createRequire(import.meta.url)('@electron/asar');
  console.log('=== Building NexStaff ===');
  if (!run('npx', ['electron-builder', '--win', '-c.npmRebuild=false', `-c.directories.output=${outDir}`])) {
    throw new Error('electron-builder failed');
  }
  const packed = unpackedBinary(outDir);
  if (!fs.existsSync(packed)) throw new Error('Packaged binary missing: ' + packed);
  const out = dlopenCheck(packed);
  console.log('Packaged binary', sha(packed), '->', out.trim().split(String.fromCharCode(10))[0]);
  if (!/NODE_MODULE_VERSION 132/.test(out)) throw new Error('Packaged binary is not ABI 132');
  const meta = JSON.parse(asar.extractFile(path.join(outDir, 'win-unpacked', 'resources', 'app.asar'), 'package.json').toString('utf8'));
  if (meta.nexstaffEdition !== undefined) throw new Error('asar still carries edition metadata');
  console.log('VERIFIED: packaged binary is Electron ABI 132');

  const name = `NexStaff-Setup-${version}.exe`;
  const releaseDir = path.join(root, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });
  // Remove everything from earlier builds (old server/client exes, folders and zips)
  for (const f of fs.readdirSync(releaseDir).filter((n) => n !== 'archive')) fs.rmSync(path.join(releaseDir, f), { recursive: true, force: true });
  const src = path.join(outDir, name);
  if (!fs.existsSync(src)) throw new Error('Missing build output: ' + src);
  const dir = path.join(releaseDir, 'NexStaff');
  const zip = path.join(releaseDir, `NexStaff-${version}.zip`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, name));
  signRelease(path.join(dir, name), dir, version);
  const tplRoot = path.join(root, 'scripts', 'release-templates');
  for (const f of fs.readdirSync(tplRoot)) fs.copyFileSync(path.join(tplRoot, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'WHATS-NEW.txt'), whatsNewText(changelogText, version));
  fs.writeFileSync(path.join(dir, 'VERSION.txt'), `NexStaff ${version}\r\nBuilt ${new Date().toISOString()}\r\n`);
  const ps = `Compress-Archive -Path '${dir}' -DestinationPath '${zip}' -Force`;
  const z = spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
  if (z.status !== 0) throw new Error('zip failed');
  console.log('Created release/NexStaff/ and release/NexStaff-' + version + '.zip');
} catch (e) {
  failed = true;
  console.error('PACKAGE FAILED:', e.message);
} finally {
  try {
    if (fs.existsSync(backup)) {
      fs.copyFileSync(backup, nodeBin);
      fs.unlinkSync(backup);
    }
    const chk = dlopenCheck(nodeBin);
    console.log('Restored Node binary ->', chk.trim().split('\n')[0]);
    if (!/^LOADED/.test(chk.trim())) { failed = true; console.error('Restored binary does not load under Node'); }
  } catch (e) { failed = true; console.error('Restore failed:', e.message); }
}
process.exit(failed ? 1 : 0);
