import express from 'express';
import { all } from '../../../server/db.js';
import { requireAdmin } from '../../auth/backend/authMiddleware.js';

const router = express.Router();

// GET /api/audit?entity=&entity_id=&action=&user=&from=&to=&limit=  (administrators only, newest first)
router.get('/', requireAdmin, (req, res) => {
  try {
    const { entity, entity_id, action, user, from, to } = req.query;
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 200));
    const where = [];
    const params = [];
    if (entity) { where.push('entity = ?'); params.push(String(entity)); }
    if (entity_id) { where.push('entity_id = ?'); params.push(String(entity_id)); }
    if (action) { where.push('action LIKE ?'); params.push(`${String(action)}%`); }
    if (user) { where.push('"user" = ?'); params.push(String(user)); }
    if (from) { where.push('at >= ?'); params.push(String(from)); }
    if (to) { where.push('at <= ?'); params.push(`${String(to)}${String(to).length === 10 ? ' 23:59:59' : ''}`); }
    const rows = all(
      `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
      [...params, limit]
    ).map(r => {
      let details = null;
      try { details = r.details ? JSON.parse(r.details) : null; } catch { details = r.details; }
      return { ...r, details };
    });
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch audit log: ${err.message}` });
  }
});

export default router;
