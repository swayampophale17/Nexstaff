// Usage: npm run release -- <version>   (bumps package.json, checks the CHANGELOG entry, runs package:win)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { changelogEntry } from '../server/versionLogic.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: npm run release -- <version>   e.g. npm run release -- 1.2.0');
  process.exit(1);
}
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
if (!changelogEntry(changelog, version)) {
  console.error(`CHANGELOG.md has no "## ${version}" entry. Add one first.`);
  process.exit(1);
}
const pkgFile = path.join(root, 'package.json');
const raw = fs.readFileSync(pkgFile, 'utf8');
const next = raw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`);
if (next !== raw) fs.writeFileSync(pkgFile, next);
console.log(`package.json version -> ${version}`);
const r = spawnSync('npm', ['run', 'package:win'], { stdio: 'inherit', shell: process.platform === 'win32', cwd: root });
process.exit(r.status ?? 1);
