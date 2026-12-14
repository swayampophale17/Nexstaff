import crypto from 'crypto';
import { get, run } from '../../../server/db.js';
import { serverDeskSecret, verifyBinding } from '../../../server/deskKey.js';
import { hasFeature } from '../../../server/featureGate.js';

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// Roles allowed to manage users ('Super Administrator' is the seeded admin's role)
const ADMIN_ROLES = ['Administrator', 'Super Administrator'];

// While must_change_password = 1 only these (paths relative to /api) are reachable
const PASSWORD_CHANGE_ALLOWED = new Set(['/auth/me', '/auth/change-password', '/auth/logout', '/auth/touch']);

// EventSource cannot send headers, so SSE endpoints may pass ?token= instead
const QUERY_TOKEN_PATHS = new Set(['/events', '/attendance/events']);

// Always reachable without a session (paths relative to /api)
function isPublicRoute(req) {
  // Activation / first-run setup endpoints: each one checks its own preconditions (no licence, or no users yet)
  return (req.method === 'POST' && (req.path === '/auth/login' || req.path === '/auth/setup-admin' || req.path === '/license/activate')) ||
    (req.method === 'GET' && req.path === '/license/public') ||
    (req.method === 'GET' && req.path === '/health');
}

let lastPurge = 0;
function purgeExpiredSessions() {
  const nowMs = Date.now();
  if (nowMs - lastPurge < 5 * 60 * 1000) return;
  lastPurge = nowMs;
  try {
    run(`DELETE FROM sessions WHERE expires_at <= ?`, [new Date(nowMs).toISOString()]);
  } catch (e) {
    // Non-blocking
  }
}

/** Dedicated LAN push client (scripts/push-update.mjs): header-only marker, never replaces auth. */
export function isPushRequest(req) {
  return req.headers['x-nexstaff-push'] === '1';
}
const isUpdatePath = (req) => req.path === '/admin/update' || req.path.startsWith('/admin/update/') || req.path === '/admin/backups' || req.path.startsWith('/admin/backups/') || req.path === '/admin/punches/export' || req.path === '/restore';

const BINDING_RE = /^[0-9a-f]{64}$/;

/** Client binding sent by the desktop app (header, or ?cb= for SSE). '' when absent/invalid. */
export function readBinding(req) {
  const raw = req.headers['x-client-binding'] || (req.method === 'GET' && QUERY_TOKEN_PATHS.has(req.path) ? req.query.cb : '');
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  // Shape alone proves nothing (any browser can send 64 hex): it must carry a valid HMAC from the desk key
  return BINDING_RE.test(v) && verifyBinding(serverDeskSecret(), v) ? v : '';
}

/** Desk-guard settings (read per request so a Settings change applies at once). */
export function deskGuardConfig() {
  try {
    const c = get(`SELECT allow_browser_access, auto_lock_minutes FROM configurations ORDER BY id ASC LIMIT 1`);
    return {
      // NEXSTAFF_ALLOW_BROWSER=1 is a developer/test override (browser dev server on :3000)
      // Browser access needs the setting AND the phone/browser feature in the plan (a plan without it refuses browsers whatever the setting says)
      allowBrowser: (Boolean(c && c.allow_browser_access) && hasFeature('remote_access')) || process.env.NEXSTAFF_ALLOW_BROWSER === '1',
      autoLockMinutes: c && c.auto_lock_minutes !== null && c.auto_lock_minutes !== undefined ? Number(c.auto_lock_minutes) : 10
    };
  } catch {
    return { allowBrowser: false, autoLockMinutes: 10 };
  }
}

export const BROWSER_BLOCKED_MESSAGE = 'Browser access is turned off (or not included in your plan). Open NexStaff from the desktop app on the owner PC (or enable browser access in Settings → Advanced).';

export function createSession(userId, binding = '') {
  purgeExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
  run(
    `INSERT INTO sessions (token, user_id, created_at, expires_at, client_binding, last_seen) VALUES (?, ?, ?, ?, ?, ?)`,
    [token, userId, new Date(now).toISOString(), expiresAt, binding || null, new Date(now).toISOString()]
  );
  return { token, expiresAt };
}

export function deleteSession(token) {
  run(`DELETE FROM sessions WHERE token = ?`, [token]);
}

export function requireAuth(req, res, next) {
  if (isPublicRoute(req)) return next();

  let token = null;
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    token = header.slice(7).trim();
  } else if (req.method === 'GET' && QUERY_TOKEN_PATHS.has(req.path) && typeof req.query.token === 'string') {
    token = req.query.token;
  }
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    purgeExpiredSessions();
    const row = get(
      `SELECT u.id, u.username, u.role, u.must_change_password, s.expires_at, s.client_binding, s.last_seen
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`,
      [token]
    );
    if (!row || row.expires_at <= new Date().toISOString()) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    // Session is bound to the desk it was created on
    const binding = readBinding(req);
    const guard = deskGuardConfig();
    const stored = row.client_binding || '';
    // Push client: a valid (binding-less) session may use only /admin/update/*, /admin/backups/*, /admin/punches/export and /restore, without desk binding or idle lock
    const pushOk = isPushRequest(req) && !binding && !stored && isUpdatePath(req) && (req.path.startsWith('/admin/update') || ADMIN_ROLES.includes(row.role || 'Super Administrator'));
    const nowMs = Date.now();
    if (!pushOk) {
    if (!binding && !stored && !guard.allowBrowser) {
      return res.status(401).json({ error: BROWSER_BLOCKED_MESSAGE, code: 'browser_blocked' });
    }
    // A desktop client (sends a binding) never accepts an unbound (legacy/browser) session, and vice versa
    if (binding && !stored) {
      return res.status(401).json({ error: 'Please sign in again.', code: 'binding_mismatch' });
    }
    if (binding !== stored) {
      return res.status(401).json({ error: 'This session belongs to another desk. Please sign in again.', code: 'binding_mismatch' });
    }

    // Idle expiry: only user activity touches last_seen (login, writes, /auth/touch), not background polling
    const lastMs = Date.parse(row.last_seen || '') || 0;
    if (guard.autoLockMinutes > 0 && lastMs && nowMs - lastMs > guard.autoLockMinutes * 60000) {
      deleteSession(token);
      return res.status(401).json({ error: 'Locked after inactivity. Please sign in again.', code: 'idle_locked' });
    }
    }
    if (req.method !== 'GET' || req.path === '/auth/touch') {
      run(`UPDATE sessions SET last_seen = ? WHERE token = ?`, [new Date(nowMs).toISOString(), token]);
    }

    req.token = token;
    req.user = {
      id: row.id,
      username: row.username,
      role: row.role || 'Super Administrator',
      mustChangePassword: Boolean(row.must_change_password)
    };
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (req.user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(req.path)) {
    return res.status(403).json({ error: 'Password change required' });
  }
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user || !ADMIN_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Administrator role required' });
  }
  next();
}
