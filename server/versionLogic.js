// Pure helpers: version comparison and CHANGELOG.md parsing (no file access, easy to test).

/** Parses "1.2.3" (optionally prefixed with v or suffixed with -beta) to [1,2,3]; null if not a version. */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** -1 / 0 / 1; null when either side is not a valid version. */
export function compareVersions(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

/** True when the app was upgraded: a version was stored earlier and the running version is newer. */
export function isUpgrade(stored, current) {
  return compareVersions(stored, current) === -1;
}

/** Pre-update backup is needed on any version change with a stored previous version, once per target version. */
export function needsPreupgradeBackup(stored, current, preupgradeFor = null) {
  if (!stored || !current) return false;
  if (String(stored) === String(current)) return false;
  return preupgradeFor !== current;
}

/** Splits CHANGELOG.md into [{ version, date, lines }] (lines = the section body, trimmed). */
export function parseChangelog(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const h = /^##\s+v?(\d+\.\d+\.\d+)\s*(?:[-–—]\s*(.+?))?\s*$/.exec(raw);
    if (h) { cur = { version: h[1], date: h[2] || null, lines: [] }; out.push(cur); continue; }
    if (/^#\s/.test(raw)) { cur = null; continue; }
    if (cur) cur.lines.push(raw);
  }
  for (const s of out) {
    while (s.lines.length && !s.lines[0].trim()) s.lines.shift();
    while (s.lines.length && !s.lines[s.lines.length - 1].trim()) s.lines.pop();
  }
  return out;
}

export function changelogEntry(text, version) {
  return parseChangelog(text).find((s) => s.version === version) || null;
}

/** Plain-text "What's new" for the top section (or the given version). */
export function whatsNewText(text, version = null) {
  const s = version ? changelogEntry(text, version) : parseChangelog(text)[0];
  if (!s) return null;
  return `NexStaff ${s.version}${s.date ? ` (${s.date})` : ''} - what's new\r\n\r\n${s.lines.join('\r\n')}\r\n`;
}
