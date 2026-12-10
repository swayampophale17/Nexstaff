// Windows Firewall helper (TCP 8888). Pure functions take an injected `execFile`
// so they can be unit tested without touching the real firewall.
import { execFile as nodeExecFile } from 'child_process';

export const RULE_NAME = 'NexStaff 8888';
export const PORT = 8888;

const run = (execFile, file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: 120000 }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
  });
});

/** True when an inbound rule named "NexStaff 8888" exists (readable without admin rights). */
export async function ruleExists(execFile = nodeExecFile) {
  const r = await run(execFile, 'netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${RULE_NAME}`]);
  return r.code === 0 && r.stdout.includes(RULE_NAME);
}

/** The elevated command line: delete any old rule, then allow inbound TCP on every profile. One UAC prompt. */
export function elevatedCommand() {
  const del = `netsh advfirewall firewall delete rule name="${RULE_NAME}"`;
  const add = `netsh advfirewall firewall add rule name="${RULE_NAME}" dir=in action=allow protocol=TCP localport=${PORT} profile=any`;
  return `Start-Process cmd -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '/c ${del} & ${add}'`;
}

/** Runs the add-rule command elevated via PowerShell (Windows asks for permission), then re-checks. */
export async function addRuleElevated(execFile = nodeExecFile) {
  const encoded = Buffer.from(elevatedCommand(), 'utf16le').toString('base64');
  await run(execFile, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]);
  const ok = await ruleExists(execFile);
  return ok ? { ok: true } : { ok: false, error: 'The firewall rule was not added (permission was declined or failed).' };
}

/** First-run decision: ask only on Windows, when the rule is missing and the user was never asked. */
export async function shouldAsk({ platform, remembered, execFile = nodeExecFile }) {
  if (platform !== 'win32' || remembered) return false;
  return !(await ruleExists(execFile));
}
