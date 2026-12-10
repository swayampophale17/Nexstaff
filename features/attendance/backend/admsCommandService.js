/**
 * ADMS command queue + "import users from machine".
 * The server cannot push to a ZK/eSSL terminal; it queues commands that the terminal fetches by polling
 * GET /iclock/getrequest and acknowledges with POST /iclock/devicecmd.
 */
import { get, all, run, transaction } from '../../../server/db.js';
import { writeAudit } from '../../../server/audit.js';
import { mapHardwareUserIdToEmployeeCode, parseADMSBody } from './deviceProtocol.js';
import { enqueueReprocessUnmatched, enqueueAttlogBatch, processAttlogNow, LIVE_BATCH_MAX } from './punchJobs.js';
import { broadcastAttendanceEvent } from './attendanceEventService.js';
import { makeEmployeeResolver } from './employeeMatch.js';
import { getAdmsLogger } from '../../../server/admsDiagnostics.js';

/** Commands an admin may queue. The first is the default; the second is the newer-firmware spelling. */
export const USER_QUERY_COMMANDS = [
  'DATA QUERY USERINFO',
  'DATA QUERY tablename=USERINFO,fielddesc=*,filter=*'
];
export const DEFAULT_USER_QUERY = USER_QUERY_COMMANDS[0];

/** A command that was handed to the machine but never acknowledged within this time is re-sent. */
export const STALE_SENT_MINUTES = 5;

export function isValidSn(sn) {
  return typeof sn === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(sn) && sn !== 'UNKNOWN_SN';
}

/** meta (all optional): { employeeId, kind, pin, dependsOn, requestedBy } */
export function queueCommand(sn, command, meta = {}) {
  const info = run(
    `INSERT INTO adms_commands (sn, command, status, employee_id, kind, pin, depends_on, requested_by)
     VALUES (?, ?, 'Pending', ?, ?, ?, ?, ?)`,
    [sn, command, meta.employeeId ?? null, meta.kind ?? null, meta.pin ?? null, meta.dependsOn ?? null, meta.requestedBy ?? null]
  );
  return get(`SELECT * FROM adms_commands WHERE id = ?`, [info.lastInsertRowid]);
}

/** Queue a user-list query unless an equivalent one is already waiting (or was sent very recently). */
export function queueUserImport(sn, command = DEFAULT_USER_QUERY) {
  const open = get(
    `SELECT * FROM adms_commands WHERE sn = ? AND command = ?
       AND (status = 'Pending' OR (status = 'Sent' AND sent_at > datetime('now', ?)))
     ORDER BY id DESC LIMIT 1`,
    [sn, command, `-${STALE_SENT_MINUTES} minutes`]
  );
  if (open) return { command: open, alreadyQueued: true };
  return { command: queueCommand(sn, command), alreadyQueued: false };
}

/** First handshake of a new SN: queue one import and remember that we did. */
export function autoQueueOnFirstHandshake(sn) {
  if (!isValidSn(sn)) return null;
  const state = get(`SELECT users_imported_at FROM adms_device_state WHERE sn = ?`, [sn]);
  if (state?.users_imported_at) return null;
  return transaction(() => {
    run(
      `INSERT INTO adms_device_state (sn, last_seen, users_imported_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(sn) DO UPDATE SET users_imported_at = datetime('now')`,
      [sn, new Date().toISOString()]
    );
    return queueUserImport(sn).command;
  })();
}

/** Sent but never acknowledged (machine rebooted, request lost, server restarted): back to Pending. */
export function requeueStaleCommands(sn) {
  const info = run(
    `UPDATE adms_commands SET status = 'Pending', sent_at = NULL
       WHERE sn = ? AND status = 'Sent' AND done_at IS NULL AND sent_at <= datetime('now', ?)`,
    [sn, `-${STALE_SENT_MINUTES} minutes`]
  );
  return info.changes || 0;
}

/** Oldest pending command for SN in ZK wire format, marked Sent; null when none. */
export function takeNextCommand(sn) {
  if (!sn) return null;
  return transaction(() => {
    requeueStaleCommands(sn);
    let cmd = null;
    for (const c of all(`SELECT * FROM adms_commands WHERE sn = ? AND status = 'Pending' ORDER BY id ASC`, [sn])) {
      if (c.depends_on) {
        const dep = get(`SELECT status FROM adms_commands WHERE id = ?`, [c.depends_on]);
        if (dep && dep.status === 'Failed') {
          // e.g. the template backup failed: the delete is never sent
          run(`UPDATE adms_commands SET status = 'Failed', done_at = datetime('now'), result = ? WHERE id = ?`,
            [`Not sent: step #${c.depends_on} failed`, c.id]);
          writeAudit('device', 'adms.command_blocked', 'device', sn, { commandId: c.id, kind: c.kind, pin: c.pin, dependsOn: c.depends_on });
          notifyCommands(sn);
          continue;
        }
        if (dep && dep.status !== 'Done') continue; // wait for the backup to finish
      }
      cmd = c;
      break;
    }
    if (!cmd) return null;
    run(`UPDATE adms_commands SET status = 'Sent', sent_at = datetime('now') WHERE id = ?`, [cmd.id]);
    return `C:${cmd.id}:${cmd.command}`;
  })();
}

/** Parse "ID=1&Return=0&CMD=DATA" result lines; returns [{ id, returnCode, raw }]. */
export function parseCommandResults(body) {
  const out = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    const params = new URLSearchParams(line.trim());
    const id = Number(params.get('ID'));
    if (!Number.isInteger(id) || id <= 0) continue;
    const ret = params.get('Return');
    out.push({ id, returnCode: ret === null ? null : ret.trim(), raw: line.trim() });
  }
  return out;
}

function notifyCommands(sn) {
  try { broadcastAttendanceEvent('adms:commands-updated', { sn }); } catch { /* SSE is best effort */ }
}

export function applyCommandResults(sn, body) {
  const results = parseCommandResults(body);
  for (const r of results) {
    const code = r.returnCode === null ? null : Number(r.returnCode);
    const status = code === null || !(code < 0) ? 'Done' : 'Failed';
    const info = run(
      `UPDATE adms_commands SET status = ?, done_at = datetime('now'), return_code = ?, result = ?
       WHERE id = ? AND (? IS NULL OR sn = ?)`,
      [status, r.returnCode, r.raw.slice(0, 500), r.id, sn || null, sn || null]
    );
    if (!info.changes) continue;
    const cmd = get(`SELECT * FROM adms_commands WHERE id = ?`, [r.id]);
    if (cmd && (cmd.kind === 'history' || cmd.kind === 'history-check')) onHistoryCommandResult(cmd, status, r.raw, getAdmsLogger());
    if (cmd && cmd.kind) {
      if (cmd.kind === 'backup' && status === 'Done') markBackupComplete(cmd);
      writeAudit('device', 'adms.command_result', 'device', cmd.sn, {
        commandId: cmd.id, kind: cmd.kind, pin: cmd.pin, employeeId: cmd.employee_id, status, returnCode: r.returnCode
      });
    }
  }
  if (results.length) notifyCommands(sn);
  return results;
}

/**
 * Extract user records from whatever the firmware sends:
 *   "USER PIN=1<TAB>Name=Ann<TAB>Pri=0<TAB>Passwd=<TAB>Card=<TAB>Grp=1"  (OPERLOG / USERINFO, with prefix)
 *   "PIN=1<TAB>Name=Ann ..."                                               (bare USERINFO rows)
 *   "USERINFO PIN=1 ..."                                                   (querydata)
 * "FP PIN=..." (fingerprint templates) and all other lines are ignored.
 */
export function parseUserRecords(body) {
  const users = [];
  if (!body || typeof body !== 'string') return users;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^(?:(?:USERINFO|USER)\s+)?(PIN\s*=.*)$/i.exec(line);
    if (!m) continue; // FP / OPLOG / ATTLOG-style / unknown lines
    const fields = {};
    const parts = m[1].includes('\t') ? m[1].split('\t') : m[1].split(/\s+(?=[A-Za-z]+=)/);
    for (const part of parts) {
      const i = part.indexOf('=');
      if (i < 1) continue;
      fields[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    }
    const pin = (fields.pin || '').trim();
    if (!pin) continue;
    if ('fid' in fields || 'tmp' in fields) continue; // a fingerprint template row, not a user
    users.push({ pin, name: (fields.name || '').trim(), pri: fields.pri === undefined || fields.pri === '' ? null : Number(fields.pri) });
  }
  return users;
}

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Create/refresh employees from device users, then attach earlier unmatched punches. */
export function importDeviceUsers(users, { sn = null, user = null } = {}) {
  const seen = new Set();
  const resolver = makeEmployeeResolver();
  let created = 0;
  let updated = 0;
  let unchanged = 0;

  transaction(() => {
    for (const u of users) {
      const code = mapHardwareUserIdToEmployeeCode(u.pin);
      if (!code || seen.has(code)) continue;
      seen.add(code);
      const name = u.name || `Employee ${String(u.pin).trim()}`;
      const match = resolver.resolve(code); // tolerant: EMP30 / EMP030 / case / whitespace
      const existing = match ? get(`SELECT * FROM employees WHERE id = ?`, [match.id]) : null;
      // ZK privilege: 14 = administrator, anything else = normal user
      const isAdmin = Number(u.pri) === 14;
      const devType = isAdmin ? 'Admin' : 'Staff';
      if (!existing) {
        const info = run(
          `INSERT INTO employees (employee_code, name, department, designation, joining_date, phone,
                                  current_salary, status, needs_setup, source, employee_type)
           VALUES (?, ?, 'General', ?, ?, '', 0, 'Active', 1, 'device', ?)`,
          [code, name, devType, null, devType]
        );
        created++;
        resolver.reset();
        run(`UPDATE employees SET device_seen_at = datetime('now'), device_pin = ? WHERE id = ?`, [String(u.pin).trim(), info.lastInsertRowid]);
        writeAudit(user, 'employee.device_import', 'employee', info.lastInsertRowid, { employeeCode: code, name, sn });
      } else if (existing.needs_setup === 1 && existing.source === 'device' && u.pri !== null && u.pri !== undefined
                 && (existing.employee_type || 'Staff') !== devType
                 && (existing.designation === 'Staff' || existing.designation === 'Admin')) {
        // untouched device import: follow the device privilege (manual edits flip source to 'device-edited')
        const renamed = u.name && existing.name !== u.name;
        run(`UPDATE employees SET employee_type = ?, designation = ?, name = ?, updated_at = datetime('now') WHERE id = ?`,
          [devType, devType, renamed ? u.name : existing.name, existing.id]);
        updated++;
        writeAudit(user, 'employee.device_type', 'employee', existing.id, { employeeCode: code, type: devType, sn });
      } else if (existing.needs_setup === 1 && existing.source === 'device' && u.name && existing.name !== u.name) {
        run(`UPDATE employees SET name = ?, updated_at = datetime('now') WHERE id = ?`, [u.name, existing.id]);
        updated++;
        writeAudit(user, 'employee.device_rename', 'employee', existing.id, { employeeCode: code, from: existing.name, to: u.name, sn });
      } else {
        unchanged++;
      }
      if (existing) {
        // seen on the machine: remember the PIN; a "removed from machine" flag no longer applies
        run(`UPDATE employees SET device_seen_at = datetime('now'), device_pin = ?, removed_from_machine = 0 WHERE id = ?`,
          [String(u.pin).trim(), existing.id]);
      }
    }
    writeAudit(user, 'adms.import_users', 'device', sn, { sn, received: users.length, created, updated, unchanged });
  })();

  if (sn && isValidSn(sn) && users.length > 0) {
    try {
      run(
        `INSERT INTO adms_device_state (sn, last_seen, users_received_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(sn) DO UPDATE SET users_received_at = COALESCE(users_received_at, datetime('now'))`,
        [sn, new Date().toISOString()]
      );
    } catch (e) {
      console.error('[ADMS] Failed to mark users received:', e.message);
    }
  }

  let reprocess = null;
  try {
    reprocess = { queued: true, jobId: enqueueReprocessUnmatched().id };
  } catch (e) {
    console.error('[ADMS] queueing unmatched punch reprocess after user import failed:', e.message);
  }
  try {
    broadcastAttendanceEvent('employees:updated', { sn, created, updated });
  } catch { /* SSE is best effort */ }
  return { received: users.length, created, updated, unchanged, reprocess };
}

/** Known terminals (anything that ever contacted us or got a command) with their latest command. */
export function listKnownDevices() {
  const sns = all(
    `SELECT sn FROM adms_device_state UNION SELECT sn FROM adms_commands ORDER BY sn`
  ).map(r => r.sn);
  return sns.map((sn) => {
    const st = get(`SELECT last_seen, users_imported_at FROM adms_device_state WHERE sn = ?`, [sn]) || {};
    const last = get(
      `SELECT id, command, status, created_at, sent_at, done_at, return_code FROM adms_commands
       WHERE sn = ? ORDER BY id DESC LIMIT 1`, [sn]
    );
    return { sn, lastSeen: st.last_seen || null, usersImportedAt: st.users_imported_at || null, lastCommand: last || null };
  });
}

// ---------------------------------------------------------------------------------------------
// Two-way user sync
// ---------------------------------------------------------------------------------------------

/** ZK operation-log codes that mean "a user was deleted on the machine" (obj1 = the user's PIN). */
export const OPLOG_DELETE_USER_CODES = new Set([9, 103]);

/**
 * PINs deleted on the machine according to an OPERLOG body, e.g.
 *   "OPLOG 103\t1\t2026-11-01 10:00:00\t30\t0\t0\t0"   (OpCode, AdminPIN, Time, Obj1 = PIN, ...)
 * Also tolerates space separated fields. Other op codes are ignored.
 */
export function parseOperlogDeletions(body) {
  const pins = [];
  if (!body || typeof body !== 'string') return pins;
  for (const rawLine of body.split(/\r?\n/)) {
    const m = /^\s*OPLOG\s+(\d+)[\t ]+(.*)$/i.exec(rawLine);
    if (!m || !OPLOG_DELETE_USER_CODES.has(Number(m[1]))) continue;
    const norm = m[2].replace(/(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2}(?::\d{2})?)/, '$1T$2'); // timestamp = one field
    const fields = norm.includes('\t') ? norm.split('\t') : norm.split(/\s+/);
    // fields: AdminPIN, time, Obj1 (the PIN), ...
    const obj1 = (fields[2] ?? '').trim();
    if (obj1 && !pins.includes(obj1)) pins.push(obj1);
  }
  return pins;
}

/** Flags an ACTIVE employee as removed from the machine. Never changes the employee's status. */
export function flagRemovedFromMachine(employeeId, details = {}) {
  const info = run(
    `UPDATE employees SET removed_from_machine = 1, removed_from_machine_at = datetime('now')
      WHERE id = ? AND COALESCE(status, 'Active') != 'Inactive' AND removed_from_machine = 0`, [employeeId]
  );
  if (!info.changes) return false;
  writeAudit(null, 'employee.removed_from_machine', 'employee', employeeId, details);
  try { broadcastAttendanceEvent('employees:updated', { removedFromMachine: employeeId }); } catch { /* best effort */ }
  return true;
}

/** OPERLOG user-deletion records -> flag the matching employees. Returns the flagged employee ids. */
export function handleOperlogDeletions(body, { sn = null } = {}) {
  const flagged = [];
  const resolver = makeEmployeeResolver();
  for (const pin of parseOperlogDeletions(body)) {
    const match = resolver.resolve(mapHardwareUserIdToEmployeeCode(pin));
    if (match && flagRemovedFromMachine(match.id, { pin, sn, via: 'operlog' })) flagged.push(match.id);
  }
  return flagged;
}

/**
 * A COMPLETE user list from the machine (answer to DATA QUERY USERINFO / a USERINFO table push): active employees that
 * were seen on the machine before but are missing now are flagged. Never use this for partial lists (OPERLOG USER lines).
 */
export function reconcileFullUserList(users, { sn = null } = {}) {
  if (!users || users.length === 0) return [];
  const present = new Set();
  const resolver = makeEmployeeResolver();
  for (const u of users) {
    const m = resolver.resolve(mapHardwareUserIdToEmployeeCode(u.pin));
    if (m) present.add(m.id);
  }
  const flagged = [];
  for (const e of all(
    `SELECT id, employee_code, device_pin FROM employees
      WHERE device_seen_at IS NOT NULL AND COALESCE(status, 'Active') != 'Inactive' AND removed_from_machine = 0`
  )) {
    if (!present.has(e.id) && flagRemovedFromMachine(e.id, { pin: e.device_pin, sn, via: 'userlist' })) flagged.push(e.id);
  }
  return flagged;
}

/** Fingerprint template rows ("FINGERTMP PIN=..<TAB>FID=..<TAB>Size=..<TAB>Valid=..<TAB>TMP=..", "FP PIN=..."): [{ pin, fid, data }]. */
export function parseFingerTemplates(body) {
  const out = [];
  if (!body || typeof body !== 'string') return out;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = /^(?:(?:FINGERTMP|FP)\s+)?(PIN\s*=.*)$/i.exec(line);
    if (!m || !/(?:^|[\t ])TMP\s*=/i.test(m[1])) continue;
    const pin = /PIN\s*=\s*([^\t ]+)/i.exec(m[1])?.[1];
    if (!pin) continue;
    out.push({ pin, fid: /FID\s*=\s*([^\t ]+)/i.exec(m[1])?.[1] ?? null, data: m[1] });
  }
  return out;
}

/** Stores template rows that belong to an open backup command (unsolicited FP uploads are ignored). */
export function storeBackupTemplates(sn, body) {
  const templates = parseFingerTemplates(body);
  let stored = 0;
  for (const t of templates) {
    const cmd = get(
      `SELECT id FROM adms_commands WHERE kind = 'backup' AND pin = ? AND (? IS NULL OR sn = ?) AND status IN ('Pending', 'Sent', 'Done')
        ORDER BY id DESC LIMIT 1`, [t.pin, sn || null, sn || null]
    );
    if (!cmd) continue;
    if (get(`SELECT 1 AS x FROM device_user_backups WHERE command_id = ? AND pin = ? AND type = 'FINGERTMP' AND data = ?`, [cmd.id, t.pin, t.data])) continue;
    run(`INSERT INTO device_user_backups (pin, type, data, sn, command_id) VALUES (?, 'FINGERTMP', ?, ?, ?)`, [t.pin, t.data, sn || null, cmd.id]);
    stored++;
  }
  return stored;
}

/** The backup command finished: leave a USERINFO marker (name at that time) so a restore can be offered even without fingers. */
function markBackupComplete(cmd) {
  if (get(`SELECT 1 AS x FROM device_user_backups WHERE command_id = ? AND type = 'USERINFO'`, [cmd.id])) return;
  const emp = cmd.employee_id ? get(`SELECT name FROM employees WHERE id = ?`, [cmd.employee_id]) : null;
  run(`INSERT INTO device_user_backups (pin, type, data, sn, command_id) VALUES (?, 'USERINFO', ?, ?, ?)`,
    [cmd.pin, `PIN=${cmd.pin}\tName=${cleanField(emp?.name || '')}`, cmd.sn, cmd.id]);
}

const cleanField = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
const SAFE_PIN = /^[A-Za-z0-9_-]{1,24}$/;

/** The PIN the machine knows the employee by (reported PIN, else derived from the code: EMP030 -> 30). */
export function pinForEmployee(emp) {
  if (emp.device_pin && SAFE_PIN.test(String(emp.device_pin).trim())) return String(emp.device_pin).trim();
  const code = String(emp.employee_code || '').trim();
  const m = /^EMP0*(\d+)$/i.exec(code);
  return m ? String(Number(m[1])) : code;
}

/** The machine to send to: the given SN, or the only known machine. */
export function resolveTargetSn(sn) {
  if (sn !== undefined && sn !== null && sn !== '') {
    if (!isValidSn(sn)) throw Object.assign(new Error('Invalid device serial number.'), { status: 400 });
    return sn;
  }
  const known = listKnownDevices();
  if (known.length === 1) return known[0].sn;
  throw Object.assign(new Error(known.length ? 'Several machines are known: choose one.' : 'No attendance machine has connected yet.'), { status: 400 });
}

/** Backup the templates, then (only once the backup is Done) delete the user from the machine. */
export function queueUserRemoval(employeeId, { sn, requestedBy = null } = {}) {
  const emp = get(`SELECT * FROM employees WHERE id = ?`, [employeeId]);
  if (!emp) throw Object.assign(new Error('Employee not found.'), { status: 404 });
  const target = resolveTargetSn(sn);
  const pin = pinForEmployee(emp);
  if (!SAFE_PIN.test(pin)) throw Object.assign(new Error('This employee has no usable machine PIN.'), { status: 400 });
  const open = get(
    `SELECT * FROM adms_commands WHERE kind = 'delete' AND pin = ? AND sn = ? AND status IN ('Pending', 'Sent') ORDER BY id DESC LIMIT 1`, [pin, target]
  );
  if (open) return { sn: target, pin, alreadyQueued: true, commands: listEmployeeCommands(emp.id) };
  const result = transaction(() => {
    const backup = queueCommand(target, `DATA QUERY FINGERTMP PIN=${pin}`, { employeeId: emp.id, kind: 'backup', pin, requestedBy });
    writeAudit(requestedBy, 'adms.queue_user_backup', 'device', target, { commandId: backup.id, employeeId: emp.id, employeeCode: emp.employee_code, pin });
    const del = queueCommand(target, `DATA DELETE USERINFO PIN=${pin}`, { employeeId: emp.id, kind: 'delete', pin, dependsOn: backup.id, requestedBy });
    writeAudit(requestedBy, 'adms.queue_user_delete', 'device', target, { commandId: del.id, employeeId: emp.id, employeeCode: emp.employee_code, pin, dependsOn: backup.id });
    return { backup, del };
  })();
  notifyCommands(target);
  return { sn: target, pin, alreadyQueued: false, ...result, commands: listEmployeeCommands(emp.id) };
}

/** The latest backup of a PIN: { commandId, templates: [rows], createdAt } or null. */
export function latestBackupFor(pin) {
  const marker = get(`SELECT command_id, created_at FROM device_user_backups WHERE pin = ? ORDER BY id DESC LIMIT 1`, [String(pin)]);
  if (!marker) return null;
  const templates = all(
    `SELECT * FROM device_user_backups WHERE pin = ? AND type = 'FINGERTMP' AND command_id IS ? ORDER BY id ASC`, [String(pin), marker.command_id]
  );
  return { commandId: marker.command_id, templates, createdAt: marker.created_at };
}

export function hasBackup(emp) {
  return !!get(`SELECT 1 AS x FROM device_user_backups WHERE pin = ? LIMIT 1`, [pinForEmployee(emp)]);
}

/** Restore a removed user: DATA UPDATE USERINFO, then DATA UPDATE FINGERTMP for every backed-up template. Face data is not restorable. */
export function queueUserRestore(employeeId, { sn, requestedBy = null } = {}) {
  const emp = get(`SELECT * FROM employees WHERE id = ?`, [employeeId]);
  if (!emp) throw Object.assign(new Error('Employee not found.'), { status: 404 });
  const pin = pinForEmployee(emp);
  const backup = latestBackupFor(pin);
  if (!backup) throw Object.assign(new Error('There is no backup of this employee to restore.'), { status: 404 });
  const target = resolveTargetSn(sn);
  const cmds = transaction(() => {
    const out = [];
    const user = queueCommand(target, `DATA UPDATE USERINFO PIN=${pin}\tName=${cleanField(emp.name)}`, { employeeId: emp.id, kind: 'restore-user', pin, requestedBy });
    out.push(user);
    for (const t of backup.templates) {
      out.push(queueCommand(target, `DATA UPDATE FINGERTMP ${t.data}`, { employeeId: emp.id, kind: 'restore-finger', pin, dependsOn: user.id, requestedBy }));
    }
    for (const c of out) {
      writeAudit(requestedBy, 'adms.queue_user_restore', 'device', target, { commandId: c.id, kind: c.kind, employeeId: emp.id, employeeCode: emp.employee_code, pin });
    }
    return out;
  })();
  notifyCommands(target);
  return { sn: target, pin, queued: cmds.length, templates: backup.templates.length, faceNote: 'Face must be re-enrolled', commands: listEmployeeCommands(emp.id) };
}

/** Recent sync commands of one employee (newest first) for the UI status panel. */
export function listEmployeeCommands(employeeId, limit = 20) {
  return all(
    `SELECT id, sn, command, kind, pin, status, created_at, sent_at, done_at, return_code, result, depends_on, requested_by
       FROM adms_commands WHERE employee_id = ? ORDER BY id DESC LIMIT ?`, [employeeId, limit]
  ).map((c) => ({ ...c, command: c.command.length > 120 ? `${c.command.slice(0, 120)}...` : c.command }));
}

// ---------------------------------------------------------------------------------------------
// Request history from the machine (1.1.4)
// ---------------------------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');
export const fmtDateTime = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

/** PUSH SDK 2.4.1: tab between StartTime and EndTime. */
export function historyQueryCommand(fromDate, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fromDate || ''))) throw Object.assign(new Error('Enter the start date as YYYY-MM-DD.'), { status: 400 });
  return `DATA QUERY ATTLOG StartTime=${fromDate} 00:00:00\tEndTime=${fmtDateTime(now)}`;
}
/** Fallback when the machine does not know DATA QUERY ATTLOG: ask it to check and upload what it has not uploaded. */
export const HISTORY_CHECK_COMMAND = 'CHECK';

/**
 * Ask a machine for its history: the next options handshake answers stamp 0 (device uploads everything) and the
 * DATA QUERY ATTLOG command is queued; if the machine rejects it, applyCommandResults queues CHECK.
 */
export function requestHistory(sn, fromDate, { requestedBy = null, now = new Date() } = {}) {
  if (!isValidSn(sn)) throw Object.assign(new Error('Invalid device serial number.'), { status: 400 });
  const command = historyQueryCommand(fromDate, now);
  run(
    `INSERT INTO adms_device_state (sn, last_seen, request_full_history) VALUES (?, ?, 1)
     ON CONFLICT(sn) DO UPDATE SET request_full_history = 1`,
    [sn, now.toISOString()]
  );
  const cmd = queueCommand(sn, command, { kind: 'history', requestedBy });
  writeAudit('device', 'adms.request_history', 'device', sn, { sn, commandId: cmd.id, from: fromDate });
  notifyCommands(sn);
  return { command: cmd };
}

/** The reply to a history command: always logged (so we learn whether the firmware supports it); failure queues CHECK. */
export function onHistoryCommandResult(cmd, status, raw, logger) {
  try { logger?.log(`HISTORY_REPLY sn=${cmd.sn} kind=${cmd.kind} cmd#${cmd.id} status=${status} reply="${String(raw).slice(0, 300)}"`); } catch { /* log only */ }
  if (cmd.kind === 'history' && status === 'Failed') {
    const check = queueCommand(cmd.sn, HISTORY_CHECK_COMMAND, { kind: 'history-check', dependsOn: null });
    try { logger?.log(`HISTORY_FALLBACK sn=${cmd.sn} DATA QUERY ATTLOG rejected; queued CHECK as cmd#${check.id}`); } catch { /* log only */ }
    return check;
  }
  return null;
}

/** On server start: machines that never delivered punches to THIS server get a stamp-0 flag and a history request. */
export function queueHistoryForNewDevices({ now = new Date() } = {}) {
  const from = `${now.getFullYear() - 1}-01-01`;
  const out = [];
  for (const r of all(`SELECT sn FROM adms_device_state WHERE attlog_stamp IS NULL AND last_attlog_at IS NULL`)) {
    if (!isValidSn(r.sn)) continue;
    const open = get(`SELECT id FROM adms_commands WHERE sn = ? AND kind IN ('history','history-check') AND status IN ('Pending','Sent')`, [r.sn]);
    if (open) continue;
    out.push(requestHistory(r.sn, from, { now }).command);
  }
  return out;
}

/** Rows a machine returns for DATA QUERY ATTLOG (devicecmd / querydata body): stored like a normal push (duplicates are skipped). */
export function ingestHistoryRows(sn, body) {
  if (!isValidSn(sn) || typeof body !== 'string' || !/\d{4}[-/]\d{2}[-/]\d{2}/.test(body)) return 0;
  const open = get(`SELECT id FROM adms_commands WHERE sn = ? AND kind = 'history' AND created_at > datetime('now', '-2 days') LIMIT 1`, [sn]);
  if (!open) return 0;
  const lines = body.split(/\r?\n/).filter((l) => !/^\s*(ID=|USER|FP|FACE|PIN\s*=|OPLOG)/i.test(l)).join('\n').replace(/^ATTLOG\s+/gim, '');
  const punches = parseADMSBody(lines, {}).map((p) => ({ ...p, deviceSn: sn }));
  if (!punches.length) return 0;
  if (punches.length <= LIVE_BATCH_MAX) processAttlogNow({ sn, deviceId: null, punches });
  else enqueueAttlogBatch({ sn, deviceId: null, query: {}, body: lines, punches });
  try { getAdmsLogger().log(`HISTORY_ROWS sn=${sn} stored=${punches.length} (duplicates are skipped)`); } catch { /* log only */ }
  return punches.length;
}
