import { run } from './db.js';

/** Appends one row to audit_log. `user` may be a username string or an Express req (uses req.user.username). */
export function writeAudit(user, action, entity, entityId, details = null) {
  const name = typeof user === 'string' ? user : (user?.user?.username || null);
  try {
    run(
      `INSERT INTO audit_log ("user", action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)`,
      [name, action, entity || null, entityId === undefined || entityId === null ? null : String(entityId),
        details === null || details === undefined ? null : JSON.stringify(details)]
    );
  } catch (err) {
    console.error('[Audit] failed to write audit row:', err.message);
  }
}
