/** Pure helpers for the ADMS device status (no DB access, unit tested). */

export const HEARTBEAT_TIMEOUT_MS = 120 * 1000; // Connected when last_seen is within 2 minutes
export const RECEIVING_WINDOW_MS = 120 * 1000; // "Receiving history" while ATTLOG pushes keep arriving

/** Milliseconds for an ISO string, or a SQLite 'YYYY-MM-DD HH:MM:SS' (UTC, no zone). NaN when unusable. */
export function parseStoredTime(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    return Date.parse(`${s.replace(' ', 'T')}${s.length === 16 ? ':00' : ''}Z`);
  }
  return Date.parse(s);
}

/** { status, isAlive } from the persisted last_seen. */
export function computeConnection(lastSeen, nowMs = Date.now()) {
  if (!lastSeen) return { status: 'Connecting / Waiting', isAlive: false };
  const t = parseStoredTime(lastSeen);
  if (Number.isNaN(t)) return { status: 'Connecting / Waiting', isAlive: false };
  const alive = nowMs - t <= HEARTBEAT_TIMEOUT_MS;
  return { status: alive ? 'Connected' : 'Disconnected', isAlive: alive };
}

export function isReceiving(lastAttlogAt, nowMs = Date.now()) {
  const t = parseStoredTime(lastAttlogAt);
  return !Number.isNaN(t) && nowMs - t <= RECEIVING_WINDOW_MS;
}

const toCount = (v) => {
  const n = Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isInteger(n) && n >= 0 ? n : null;
};

/**
 * Device info from a POST table=options body such as
 *   "~DeviceName=x2008,MAC=..,UserCount=3,TransactionCount=120"  (comma or newline separated).
 * Keys are case-insensitive and a leading "~" is ignored.
 */
export function parseDeviceOptions(body) {
  const out = { deviceName: null, userCount: null, transactionCount: null };
  if (!body || typeof body !== 'string') return out;
  for (const part of body.split(/[\r\n,&]+/)) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const key = part.slice(0, i).trim().replace(/^~/, '').toLowerCase();
    const val = part.slice(i + 1).trim();
    if (key === 'devicename' && val) out.deviceName = val;
    else if (key === 'usercount') out.userCount = toCount(val);
    else if (key === 'transactioncount' || key === 'transcount' || key === 'attlogcount') out.transactionCount = toCount(val);
  }
  return out;
}

/** "INFO=Ver 6.60,3,5,120,192.168.1.50,..." on getrequest: firmware, users, fingerprints, transactions, ip. */
export function parseInfoParam(info) {
  const out = { userCount: null, transactionCount: null };
  if (!info || typeof info !== 'string') return out;
  const parts = info.split(',');
  out.userCount = toCount(parts[1]);
  out.transactionCount = toCount(parts[3]);
  return out;
}

/** Text for the last received punch: employee code, or "unmatched PIN 7". */
export function describePunch({ employeeCode = null, employeeName = null, pin = null } = {}) {
  if (employeeCode) return employeeName ? `${employeeName} (${employeeCode})` : String(employeeCode);
  return `unmatched PIN ${pin ?? '?'}`;
}

/** Strip IPv6 prefixes / lists; null for loopback or empty. */
export function cleanIp(raw) {
  const first = String(raw || '').split(',')[0].trim().replace(/^.*:/, '');
  if (!first || first === '1' || first === '127.0.0.1') return null;
  return first;
}

/** Whole seconds since last_seen (null when never / unparsable). Never negative. */
export function secondsSince(lastSeen, nowMs = Date.now()) {
  const t = parseStoredTime(lastSeen);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((nowMs - t) / 1000));
}

/** Verdict for "Check connection": reachable (TCP) + how recently the device called us. */
export function diagnoseCheck({ reachable, lastSeenSecondsAgo, pollIntervalSeconds = 10 }) {
  const heard = lastSeenSecondsAgo !== null && lastSeenSecondsAgo !== undefined
    && lastSeenSecondsAgo <= Math.max(30, pollIntervalSeconds * 3);
  if (heard) return { state: 'connected', hint: null };
  if (!reachable) return { state: 'unreachable', hint: 'Machine off or different network' };
  return { state: 'silent', hint: 'Check Cloud Server IP:port on the machine (must be <this PC IP>:8888) and the firewall' };
}
