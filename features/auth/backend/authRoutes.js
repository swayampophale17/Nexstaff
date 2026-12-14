import express from 'express';
import { get, run, db } from '../../../server/db.js';
import { license } from '../../../server/licenseService.js';
import { hashPassword, verifyPassword } from './authLogic.js';
import { createSession, deleteSession, requireAdmin, readBinding, isPushRequest, deskGuardConfig, BROWSER_BLOCKED_MESSAGE } from './authMiddleware.js';

const router = express.Router();

const MIN_PASSWORD_LENGTH = 8;

// In-memory login throttle: 5 failures per username+IP within 15 minutes -> 429
const MAX_FAILED_LOGINS = 5;
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const failedLogins = new Map(); // key -> { count, firstAt }

function throttleKey(username, req) {
  return `${username}|${req.socket?.remoteAddress || req.ip || ''}`;
}

function isThrottled(key) {
  const entry = failedLogins.get(key);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > THROTTLE_WINDOW_MS) {
    failedLogins.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILED_LOGINS;
}

function recordFailure(key) {
  const now = Date.now();
  for (const [k, v] of failedLogins) {
    if (now - v.firstAt > THROTTLE_WINDOW_MS) failedLogins.delete(k);
  }
  const entry = failedLogins.get(key);
  if (entry) entry.count += 1;
  else failedLogins.set(key, { count: 1, firstAt: now });
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    role: u.role || 'Super Administrator',
    mustChangePassword: Boolean(u.must_change_password)
  };
}

/**
 * POST /api/auth/login (public)
 * Username + Password Authentication Endpoint, returns a session token
 */
router.post('/login', (req, res) => {
  const { username, password } = req.body || {};

  if (!username || !String(username).trim()) {
    return res.status(400).json({ error: 'Username is required.' });
  }
  if (!password) {
    return res.status(400).json({ error: 'Password is required.' });
  }

  const binding = readBinding(req);
  if (!binding && !isPushRequest(req) && !deskGuardConfig().allowBrowser) {
    return res.status(401).json({ error: BROWSER_BLOCKED_MESSAGE, code: 'browser_blocked' });
  }

  const normalizedUsername = String(username).trim().toLowerCase();
  const key = throttleKey(normalizedUsername, req);

  if (isThrottled(key)) {
    return res.status(429).json({ error: 'Too many failed login attempts. Try again in 15 minutes.' });
  }

  try {
    const user = get(`SELECT * FROM users WHERE LOWER(username) = ?`, [normalizedUsername]);

    if (!user || !verifyPassword(String(password), user.password_hash)) {
      recordFailure(key);
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    failedLogins.delete(key);
    const { token, expiresAt } = createSession(user.id, binding);

    res.json({
      success: true,
      message: 'Authentication successful',
      token,
      expiresAt,
      user: publicUser(user)
    });
  } catch (err) {
    res.status(500).json({ error: `Authentication failed: ${err.message}` });
  }
});

/**
 * POST /api/auth/setup-admin (public) { username, password } : first-run "Create admin account".
 * Only while NO user exists AND a valid (not locked) license is present. There is no default password anywhere.
 */
const SETUP_MIN_PASSWORD = 6;
router.post('/setup-admin', (req, res) => {
  if (!readBinding(req) && !isPushRequest(req) && !deskGuardConfig().allowBrowser) {
    return res.status(401).json({ error: BROWSER_BLOCKED_MESSAGE, code: 'browser_blocked' });
  }
  const username = String(req.body?.username ?? 'admin').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  if (!/^[a-z0-9._-]{1,40}$/.test(username)) return res.status(400).json({ error: 'Username may use letters, numbers, dot, dash and underscore (max 40).' });
  if (password.length < SETUP_MIN_PASSWORD) return res.status(400).json({ error: `Password must be at least ${SETUP_MIN_PASSWORD} characters.` });
  try {
    if (license.status().locked) return res.status(403).json({ error: 'Activate NexStaff with a license file first.', code: 'not_activated' });
    const hash = hashPassword(password);
    const created = db.transaction(() => {
      if (Number(get(`SELECT COUNT(*) AS n FROM users`)?.n || 0) > 0) return false;
      db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, ?, 'Super Administrator', 0)`).run(username, hash);
      return true;
    })();
    if (!created) return res.status(403).json({ error: 'An administrator account already exists. Sign in instead.', code: 'already_set_up' });
    res.status(201).json({ success: true, username });
  } catch (err) {
    res.status(500).json({ error: `Could not create the account: ${err.message}` });
  }
});

// Everything below requires a session (server.js mounts requireAuth on /api first;
// this guard fails closed if the router is ever mounted without it)
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  next();
});

/** POST /api/auth/touch: renderer reports user activity (keeps the session from idle-expiring) */
router.post('/touch', (req, res) => res.json({ success: true }));

/**
 * POST /api/auth/logout
 */
router.post('/logout', (req, res) => {
  try {
    deleteSession(req.token);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Logout failed' });
  }
});

/**
 * POST /api/auth/users (Administrator only)
 * Create Administrative User with Duplicate Protection
 */
router.post('/users', requireAdmin, (req, res) => {
  const { username, password, role } = req.body || {};

  if (!username || !String(username).trim()) {
    return res.status(400).json({ error: 'Username is required.' });
  }
  if (!password || String(password).length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
  }

  const newRole = role || 'Administrator';
  if (newRole === 'Super Administrator' && req.user.role !== 'Super Administrator') {
    return res.status(403).json({ error: 'Only a Super Administrator can create a Super Administrator.' });
  }

  const normalizedUsername = String(username).trim().toLowerCase();

  try {
    const existing = get(`SELECT id FROM users WHERE LOWER(username) = ?`, [normalizedUsername]);
    if (existing) {
      return res.status(400).json({ error: `Username '${normalizedUsername}' already exists.` });
    }

    const passwordHash = hashPassword(String(password));
    // Admin-chosen passwords are temporary: the new user must change it at first login
    const info = run(
      `INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, ?, ?, 1)`,
      [normalizedUsername, passwordHash, newRole]
    );

    const newUser = get(`SELECT id, username, role, created_at FROM users WHERE id = ?`, [info.lastInsertRowid]);
    res.status(201).json({
      success: true,
      user: newUser
    });
  } catch (err) {
    res.status(500).json({ error: `Failed to create user: ${err.message}` });
  }
});

/**
 * GET /api/auth/me
 * Profile of the authenticated user
 */
router.get('/me', (req, res) => {
  try {
    const user = get(`SELECT id, username, role, must_change_password, created_at FROM users WHERE id = ?`, [req.user.id]);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    res.json({ ...publicUser(user), created_at: user.created_at });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch administrator profile' });
  }
});

/**
 * POST /api/auth/change-password
 * Changes the password of the authenticated user (body username is ignored)
 */
router.post('/change-password', (req, res) => {
  const { currentPassword, newPassword } = req.body || {};

  if (!currentPassword) {
    return res.status(400).json({ error: 'Current password is required.' });
  }
  if (!newPassword || String(newPassword).length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
  }
  if (String(newPassword) === String(currentPassword)) {
    return res.status(400).json({ error: 'New password must be different from the current password.' });
  }

  try {
    const user = get(`SELECT * FROM users WHERE id = ?`, [req.user.id]);
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    const envAdmin = String(process.env.ADMIN_USERNAME || '').trim();
    if (envAdmin && String(process.env.ADMIN_PASSWORD || '').trim() &&
        String(user.username).toLowerCase() === envAdmin.toLowerCase()) {
      return res.status(409).json({ error: "This account's password is managed in the .env file (ADMIN_PASSWORD). Change it there and restart the server." });
    }

    if (!verifyPassword(String(currentPassword), user.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    const newHash = hashPassword(String(newPassword));
    run(
      `UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = datetime('now') WHERE id = ?`,
      [newHash, user.id]
    );
    // Invalidate every other session of this user
    run(`DELETE FROM sessions WHERE user_id = ? AND token != ?`, [user.id, req.token]);

    res.json({
      success: true,
      message: 'Password changed successfully'
    });
  } catch (err) {
    res.status(500).json({ error: `Password change failed: ${err.message}` });
  }
});

export default router;
