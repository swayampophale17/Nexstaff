import { get, run, all } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';

/**
 * ADMS sender trust. The /iclock routes are mounted BEFORE auth (terminals cannot log in), so anyone on the LAN
 * could post fake punches. A request is trusted only when its SN is bound to a registered device
 * (attendance_devices.serial_number). Trust-on-first-use: while NO device has a serial, the first terminal
 * that talks with a valid-looking SN is bound (so existing installs keep working with zero setup).
 */
const PLACEHOLDER_SNS = new Set(['UNKNOWN_SN', 'MB160']);
export const isValidSn = (sn) => typeof sn === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(sn) && !PLACEHOLDER_SNS.has(sn);

/** Peer address from the TCP socket only. x-forwarded-for is attacker-controlled and never used here. */
export function senderIp(req) {
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '');
}

const warned = new Map(); // "ip|sn" -> last audit ms (rate limit: one audit row per sender per hour)
function noteRejected(ip, sn, reason) {
  console.warn(`[ADMS SECURITY] Rejected sender | IP: ${ip || '?'} | SN: ${sn || '(none)'} | ${reason}`);
  const key = `${ip}|${sn || ''}`;
  const now = Date.now();
  if (now - (warned.get(key) || 0) < 3600_000) return;
  warned.set(key, now);
  if (warned.size > 500) warned.clear();
  writeAudit('system', 'adms.rejected_sender', 'attendance_device', sn || null, { ip, sn: sn || null, reason });
}

/** Returns { ok, deviceId, reason }. May bind (first use) or refresh the stored IP; never throws. */
export function checkAdmsSender(req) {
  const sn = String(req.query.SN || req.query.sn || '').trim();
  const ip = senderIp(req);
  try {
    if (!sn) { noteRejected(ip, '', 'missing SN'); return { ok: false, reason: 'missing SN' }; }
    if (!isValidSn(sn)) { noteRejected(ip, sn, 'invalid SN'); return { ok: false, reason: 'invalid SN' }; }

    const dev = get(`SELECT id, device_name, ip_address FROM attendance_devices WHERE serial_number = ?`, [sn]);
    if (dev) {
      if (dev.ip_address && dev.ip_address !== ip) {
        run(`UPDATE attendance_devices SET ip_address = ? WHERE id = ?`, [ip, dev.id]);
        console.warn(`[ADMS SECURITY] Device ${sn} changed IP ${dev.ip_address} -> ${ip}; stored IP updated`);
        writeAudit('system', 'adms.device_ip_changed', 'attendance_device', dev.id, { sn, from: dev.ip_address, to: ip });
      }
      return { ok: true, deviceId: dev.id };
    }

    const anyBound = get(`SELECT 1 AS x FROM attendance_devices WHERE serial_number IS NOT NULL AND serial_number != '' LIMIT 1`);
    if (!anyBound) {
      // First use: bind to the registered row that matches by IP, then by name; otherwise create one
      let row = get(`SELECT id FROM attendance_devices WHERE ip_address = ? AND ip_address != '' LIMIT 1`, [ip])
        || get(`SELECT id FROM attendance_devices WHERE device_name LIKE ? LIMIT 1`, [`%${sn}%`]);
      let id;
      if (row) {
        id = row.id;
        run(`UPDATE attendance_devices SET serial_number = ? WHERE id = ?`, [sn, id]);
      } else {
        id = run(
          `INSERT INTO attendance_devices (device_name, device_type, ip_address, port, status, last_sync, serial_number)
           VALUES (?, 'ADMS Push', ?, 8888, 'Connected', datetime('now'), ?)`,
          [`ADMS Device ${sn}`, ip, sn]
        ).lastInsertRowid;
      }
      console.warn(`[ADMS SECURITY] First device paired: SN ${sn} from ${ip} bound to device #${id}`);
      writeAudit('system', 'adms.device_paired', 'attendance_device', id, { sn, ip, mode: row ? 'existing-row' : 'created' });
      return { ok: true, deviceId: id };
    }

    // Admin-registered row for exactly this IP with no serial yet: pair it (additional terminal)
    const reg = get(`SELECT id FROM attendance_devices WHERE ip_address = ? AND ip_address != '' AND (serial_number IS NULL OR serial_number = '') LIMIT 1`, [ip]);
    if (reg) {
      run(`UPDATE attendance_devices SET serial_number = ? WHERE id = ?`, [sn, reg.id]);
      writeAudit('system', 'adms.device_paired', 'attendance_device', reg.id, { sn, ip, mode: 'registered-ip' });
      return { ok: true, deviceId: reg.id };
    }

    noteRejected(ip, sn, 'SN not registered');
    return { ok: false, reason: 'SN not registered' };
  } catch (e) {
    // Fail closed: an error must never open the door
    console.error('[ADMS SECURITY] trust check failed:', e.message);
    return { ok: false, reason: 'check failed' };
  }
}

/** Recently rejected senders for the admin (from the audit log). */
export function listRejectedSenders(limit = 20) {
  return all(`SELECT at AS created_at, details FROM audit_log WHERE action = 'adms.rejected_sender' ORDER BY id DESC LIMIT ?`, [limit]);
}

export function isBoundSn(sn) {
  try { return !!get(`SELECT 1 AS x FROM attendance_devices WHERE serial_number = ?`, [String(sn || '')]); } catch { return false; }
}
