import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { resolveDataDir, DB_FILE } from './dataLocation.js';
import { hashPassword, verifyPassword } from '../features/auth/backend/authLogic.js';
import { verifyMethodFromRaw } from '../features/attendance/backend/deviceProtocol.js';
import { slimDatabase } from './dbSlim.js';
import { preUpgradeSnapshotIfNeeded } from './preUpgrade.js';

dotenv.config();

/**
 * Programmatic SQLite Database Path Resolver
 * Development: <cwd>/database/nexstaff.sqlite
 * Production / Packaged: <dataDir>\nexstaff.sqlite where dataDir comes from the Settings pointer file
 * %PROGRAMDATA%\NexStaff\data-location.json, else <install parent>\Data (fallback "D:\NexStaff Data"/C:). See dataLocation.js.
 */
async function resolveDatabasePath() {
  // Test/override hook: explicit database file path (default behaviour unchanged when unset)
  if (process.env.NEXSTAFF_DB_PATH) {
    fs.mkdirSync(path.dirname(process.env.NEXSTAFF_DB_PATH), { recursive: true });
    return process.env.NEXSTAFF_DB_PATH;
  }

  const isPackaged = process.mainModule?.filename?.includes('app.asar') ||
    process.argv.some(arg => arg.includes('--production')) ||
    process.env.NODE_ENV === 'production' ||
    process.env.NEXSTAFF_PROD === '1';

  if (isPackaged || process.env.NEXSTAFF_PROGRAMDATA) {
    const { dataDir } = await resolveDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    return path.join(dataDir, DB_FILE);
  }

  const devDir = path.join(process.cwd(), 'database');
  if (!fs.existsSync(devDir)) {
    fs.mkdirSync(devDir, { recursive: true });
  }
  return path.join(devDir, 'nexstaff.sqlite');
}

export const dbPath = await resolveDatabasePath();
export const db = new Database(dbPath);

// Execute Initialization Pragmas
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

// First start after a version change: copy the database BEFORE this version's migrations run
preUpgradeSnapshotIfNeeded(db, dbPath, process.env.NEXSTAFF_VERSION || null);

// Controlled Migration System
db.exec(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

const migrations = [
  {
    version: 1,
    name: 'initial_schema',
    up: (database) => {
      const devPath = path.join(process.cwd(), 'database', 'schema.sql');
      const prodPath = path.join(process.resourcesPath || process.env.NEXSTAFF_RESOURCES_PATH || '', 'database', 'schema.sql');
      const schemaPath = fs.existsSync(prodPath) ? prodPath : devPath;
      if (fs.existsSync(schemaPath)) {
        database.exec(fs.readFileSync(schemaPath, 'utf8'));
      }
    }
  },
  {
    version: 2,
    name: 'add_configurations_updated_at',
    up: (database) => {
      const cols = database.prepare("PRAGMA table_info(configurations)").all();
      if (!cols.some(c => c.name === 'updated_at')) {
        database.exec("ALTER TABLE configurations ADD COLUMN updated_at TEXT");
      }
    }
  },
  {
    version: 3,
    name: 'create_users_table_and_seed_admin',
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT DEFAULT 'Super Administrator',
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );
      `);
      const existing = database.prepare("SELECT COUNT(*) as cnt FROM users").get();
      // Client edition: NO default account. The first administrator is created on the first-run screen after activation.
      // (Developer/test hook only: NEXSTAFF_SEED_DEFAULT_ADMIN=1 seeds the old admin/admin123 account for the legacy test suite.)
      if (process.env.NEXSTAFF_SEED_DEFAULT_ADMIN === '1' && (!existing || existing.cnt === 0)) {
        // Dynamic PBKDF2 hash of default admin password 'admin123'
        const salt = 'a8f7c9e102b34d5e';
        const hash = crypto.pbkdf2Sync('admin123', salt, 10000, 64, 'sha512').toString('hex');
        const passwordHash = `${salt}:${hash}`;
        database.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)").run('admin', passwordHash, 'Super Administrator');
      }
    }
  },
  {
    version: 4,
    name: 'add_statutory_taxes_and_compliance',
    up: (database) => {
      // 1. Alter configurations table
      const configCols = database.prepare("PRAGMA table_info(configurations)").all().map(c => c.name);
      const newConfigCols = [
        { name: 'pf_enabled', type: 'INTEGER DEFAULT 1' },
        { name: 'pf_rate_employee', type: 'REAL DEFAULT 12.0' },
        { name: 'pf_rate_employer', type: 'REAL DEFAULT 12.0' },
        { name: 'pf_wage_ceiling', type: 'INTEGER DEFAULT 1500000' },
        { name: 'esic_enabled', type: 'INTEGER DEFAULT 1' },
        { name: 'esic_rate_employee', type: 'REAL DEFAULT 0.75' },
        { name: 'esic_rate_employer', type: 'REAL DEFAULT 3.25' },
        { name: 'esic_wage_limit', type: 'INTEGER DEFAULT 2100000' },
        { name: 'pt_enabled', type: 'INTEGER DEFAULT 1' },
        { name: 'pt_slab_config', type: "TEXT DEFAULT 'Standard'" },
        { name: 'lwf_enabled', type: 'INTEGER DEFAULT 0' },
        { name: 'lwf_amount_employee', type: 'INTEGER DEFAULT 2000' },
        { name: 'lwf_amount_employer', type: 'INTEGER DEFAULT 4000' },
        { name: 'tds_enabled', type: 'INTEGER DEFAULT 1' }
      ];
      for (const col of newConfigCols) {
        if (!configCols.includes(col.name)) {
          database.exec(`ALTER TABLE configurations ADD COLUMN ${col.name} ${col.type}`);
        }
      }

      // 2. Alter payrolls table
      const payrollCols = database.prepare("PRAGMA table_info(payrolls)").all().map(c => c.name);
      const newPayrollCols = [
        { name: 'total_pf_employee', type: 'INTEGER DEFAULT 0' },
        { name: 'total_pf_employer', type: 'INTEGER DEFAULT 0' },
        { name: 'total_esic_employee', type: 'INTEGER DEFAULT 0' },
        { name: 'total_esic_employer', type: 'INTEGER DEFAULT 0' },
        { name: 'total_pt', type: 'INTEGER DEFAULT 0' },
        { name: 'total_lwf', type: 'INTEGER DEFAULT 0' },
        { name: 'total_tds', type: 'INTEGER DEFAULT 0' },
        { name: 'total_tax_deductions', type: 'INTEGER DEFAULT 0' },
        { name: 'total_employer_contribution', type: 'INTEGER DEFAULT 0' }
      ];
      for (const col of newPayrollCols) {
        if (!payrollCols.includes(col.name)) {
          database.exec(`ALTER TABLE payrolls ADD COLUMN ${col.name} ${col.type}`);
        }
      }

      // 3. Alter payroll_items table
      const itemCols = database.prepare("PRAGMA table_info(payroll_items)").all().map(c => c.name);
      const newItemCols = [
        { name: 'pf_employee', type: 'INTEGER DEFAULT 0' },
        { name: 'pf_employer', type: 'INTEGER DEFAULT 0' },
        { name: 'esic_employee', type: 'INTEGER DEFAULT 0' },
        { name: 'esic_employer', type: 'INTEGER DEFAULT 0' },
        { name: 'pt_deduction', type: 'INTEGER DEFAULT 0' },
        { name: 'lwf_deduction', type: 'INTEGER DEFAULT 0' },
        { name: 'tds_deduction', type: 'INTEGER DEFAULT 0' },
        { name: 'total_statutory_deduction', type: 'INTEGER DEFAULT 0' }
      ];
      for (const col of newItemCols) {
        if (!itemCols.includes(col.name)) {
          database.exec(`ALTER TABLE payroll_items ADD COLUMN ${col.name} ${col.type}`);
        }
      }
    }
  },
  {
    version: 5,
    name: 'add_sessions_and_must_change_password',
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TEXT DEFAULT (datetime('now')),
            expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      `);
      const userCols = database.prepare("PRAGMA table_info(users)").all();
      if (!userCols.some(c => c.name === 'must_change_password')) {
        database.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0");
      }
      // Force a password change for any account still using the default 'admin123'
      const users = database.prepare("SELECT id, password_hash FROM users").all();
      for (const u of users) {
        const [salt, stored] = String(u.password_hash || '').split(':');
        if (!salt || !stored) continue;
        const attempt = crypto.pbkdf2Sync('admin123', salt, 10000, 64, 'sha512').toString('hex');
        if (attempt === stored) {
          database.prepare("UPDATE users SET must_change_password = 1 WHERE id = ?").run(u.id);
        }
      }
    }
  },
  {
    version: 6,
    name: 'add_adms_device_state_and_unmatched_punches',
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS adms_device_state (
            sn TEXT PRIMARY KEY,
            attlog_stamp TEXT,
            operlog_stamp TEXT,
            last_seen TEXT
        );
        CREATE TABLE IF NOT EXISTS unmatched_punches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_sn TEXT,
            device_id INTEGER,
            pin TEXT,
            mapped_code TEXT,
            timestamp TEXT,
            status TEXT,
            raw_line TEXT,
            source TEXT,
            received_at TEXT DEFAULT CURRENT_TIMESTAMP,
            resolved_at TEXT,
            UNIQUE(pin, timestamp, device_sn)
        );
        CREATE INDEX IF NOT EXISTS idx_unmatched_punches_unresolved ON unmatched_punches(resolved_at);
      `);
    }
  },
  {
    version: 7,
    name: 'add_relieving_date_and_payroll_run_summary',
    up: (database) => {
      const hasCol = (table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
      if (!hasCol('employees', 'relieving_date')) {
        database.exec(`ALTER TABLE employees ADD COLUMN relieving_date TEXT`);
      }
      if (!hasCol('payrolls', 'run_summary')) {
        database.exec(`ALTER TABLE payrolls ADD COLUMN run_summary TEXT`);
      }
    }
  },
  {
    version: 8,
    name: 'add_attendance_rules_holidays_leave_types_adjustments_audit',
    up: (database) => {
      const hasCol = (table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
      const addCol = (table, col, type) => {
        if (!hasCol(table, col)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      };
      // Attendance rule configuration (defaults are neutral: nothing changes unless enabled)
      addCol('configurations', 'late_grace_minutes', 'INTEGER DEFAULT 0');
      addCol('configurations', 'late_rule_enabled', 'INTEGER DEFAULT 0');
      addCol('configurations', 'late_count_per_half_day', 'INTEGER DEFAULT 3');
      addCol('configurations', 'half_day_min_hours', 'REAL');
      addCol('configurations', 'absent_below_hours', 'REAL');
      addCol('configurations', 'overtime_enabled', 'INTEGER DEFAULT 0');
      addCol('configurations', 'overtime_rate_multiplier', 'REAL DEFAULT 1.0');
      // Payment status + overtime on payroll items
      addCol('payroll_items', 'paid_at', 'TEXT');
      addCol('payroll_items', 'payment_mode', 'TEXT');
      addCol('payroll_items', 'payment_note', 'TEXT');
      addCol('payroll_items', 'overtime_hours', 'REAL DEFAULT 0');
      addCol('payroll_items', 'overtime_pay', 'INTEGER DEFAULT 0');
      database.exec(`
        CREATE TABLE IF NOT EXISTS holidays (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            paid INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS leave_types (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            monthly_quota REAL NOT NULL DEFAULT 0,
            carry_forward INTEGER NOT NULL DEFAULT 0,
            paid INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS leave_balances (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id INTEGER NOT NULL,
            leave_type_id INTEGER NOT NULL,
            month TEXT NOT NULL,
            opening REAL NOT NULL DEFAULT 0,
            used REAL NOT NULL DEFAULT 0,
            closing REAL NOT NULL DEFAULT 0,
            UNIQUE(employee_id, leave_type_id, month)
        );
        CREATE TABLE IF NOT EXISTS attendance_adjustments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id INTEGER NOT NULL,
            date TEXT NOT NULL,
            status TEXT NOT NULL,
            check_in TEXT,
            check_out TEXT,
            reason TEXT NOT NULL,
            requested_by TEXT,
            requested_at TEXT DEFAULT (datetime('now')),
            approval_status TEXT NOT NULL DEFAULT 'Pending',
            approved_by TEXT,
            approved_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS unique_active_adjustment
            ON attendance_adjustments(employee_id, date) WHERE approval_status != 'Rejected';
        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            at TEXT DEFAULT (datetime('now')),
            "user" TEXT,
            action TEXT NOT NULL,
            entity TEXT,
            entity_id TEXT,
            details TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity, entity_id);
      `);
      // Seed the legacy paid-leave allowance as the first leave type (only when none exist yet)
      const cnt = database.prepare('SELECT COUNT(*) AS c FROM leave_types').get().c;
      if (!cnt) {
        const cfg = database.prepare('SELECT paid_leave_per_month FROM configurations ORDER BY id ASC LIMIT 1').get();
        const quota = cfg && cfg.paid_leave_per_month !== null && cfg.paid_leave_per_month !== undefined
          ? Number(cfg.paid_leave_per_month) : 2;
        database.prepare(`INSERT INTO leave_types (name, monthly_quota, carry_forward, paid) VALUES ('Paid Leave', ?, 0, 1)`).run(quota);
      }
    }
  },
  {
    version: 9,
    name: 'add_adms_commands_and_device_imported_employees',
    up: (database) => {
      const hasCol = (table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
      database.exec(`
        CREATE TABLE IF NOT EXISTS adms_device_state (
            sn TEXT PRIMARY KEY,
            attlog_stamp TEXT,
            operlog_stamp TEXT,
            last_seen TEXT
        );
        CREATE TABLE IF NOT EXISTS adms_commands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sn TEXT NOT NULL,
            command TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Pending', -- Pending, Sent, Done, Failed
            created_at TEXT DEFAULT (datetime('now')),
            sent_at TEXT,
            done_at TEXT,
            return_code TEXT,
            result TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_adms_commands_sn_status ON adms_commands(sn, status);
      `);
      if (!hasCol('adms_device_state', 'users_imported_at')) {
        database.exec(`ALTER TABLE adms_device_state ADD COLUMN users_imported_at TEXT`);
      }
      if (!hasCol('employees', 'needs_setup')) {
        database.exec(`ALTER TABLE employees ADD COLUMN needs_setup INTEGER NOT NULL DEFAULT 0`);
      }
      if (!hasCol('employees', 'source')) {
        database.exec(`ALTER TABLE employees ADD COLUMN source TEXT`);
      }
    }
  },
  {
    version: 10,
    name: 'add_punch_pairing_and_per_employee_finalize',
    up: (database) => {
      const hasCol = (table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
      const addCol = (table, col, type) => {
        if (!hasCol(table, col)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      };
      // Punch pairing: debounce window (minutes) and the per-day missing-punch flag
      addCol('configurations', 'punch_debounce_minutes', 'INTEGER DEFAULT 2');
      database.exec(`UPDATE configurations SET punch_debounce_minutes = 2 WHERE punch_debounce_minutes IS NULL`);
      addCol('attendance', 'missing_punch', 'INTEGER DEFAULT 0');
      // Per-employee finalize
      addCol('payroll_items', 'status', "TEXT NOT NULL DEFAULT 'Draft'");
      addCol('payroll_items', 'finalized_at', 'TEXT');
      addCol('payroll_items', 'finalized_by', 'TEXT');
      addCol('payroll_items', 'unlock_reason', 'TEXT');
      // Runs that were already Finalized/Locked: every item is Finalized
      if (hasCol('payrolls', 'status')) {
        const at = hasCol('payrolls', 'finalized_at') ? '(SELECT p.finalized_at FROM payrolls p WHERE p.id = payroll_items.payroll_id)' : 'NULL';
        const by = hasCol('payrolls', 'finalized_by') ? '(SELECT p.finalized_by FROM payrolls p WHERE p.id = payroll_items.payroll_id)' : 'NULL';
        database.exec(`
          UPDATE payroll_items
             SET status = 'Finalized', finalized_at = COALESCE(${at}, datetime('now')), finalized_by = ${by}
           WHERE payroll_id IN (SELECT id FROM payrolls WHERE status IN ('Finalized', 'Locked'))
        `);
      }
    }
  },
  {
    version: 11,
    name: 'add_payroll_loan_overrides',
    up: (database) => {
      // Manual per-loan deduction amounts (paise) chosen while reviewing a payslip; kept across recalculation
      database.exec(`
        CREATE TABLE IF NOT EXISTS payroll_loan_overrides (
            payroll_id INTEGER NOT NULL,
            employee_id INTEGER NOT NULL,
            loan_id INTEGER NOT NULL,
            amount INTEGER NOT NULL,
            set_by TEXT,
            set_at TEXT DEFAULT (datetime('now')),
            PRIMARY KEY (payroll_id, employee_id, loan_id)
        );
      `);
    }
  },
  {
    version: 12,
    name: 'add_punch_verify_method',
    up: (database) => {
      // Normalized verify method per punch: face | fingerprint | card | password | palm | other
      const cols = database.prepare(`PRAGMA table_info(attendance_punches)`).all();
      if (cols.length === 0) return; // table absent (old restored backup); schema.sql creates it with the column
      if (!cols.some(c => c.name === 'verify_method')) {
        database.exec(`ALTER TABLE attendance_punches ADD COLUMN verify_method TEXT`);
      }
      const upd = database.prepare(`UPDATE attendance_punches SET verify_method = ? WHERE id = ?`);
      for (const r of database.prepare(`SELECT id, raw_data FROM attendance_punches WHERE verify_method IS NULL`).all()) {
        upd.run(verifyMethodFromRaw(r.raw_data), r.id);
      }
    }
  },
  {
    version: 13,
    name: 'add_adms_device_state_live_status_columns',
    up: (database) => {
      // adms_device_state is the single source of the Devices card status (survives restarts)
      database.exec(`
        CREATE TABLE IF NOT EXISTS adms_device_state (
            sn TEXT PRIMARY KEY,
            attlog_stamp TEXT,
            operlog_stamp TEXT,
            last_seen TEXT,
            users_imported_at TEXT
        );
      `);
      const hasCol = (table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
      for (const [col, type] of [
        ['ip', 'TEXT'], ['device_name', 'TEXT'], ['user_count', 'INTEGER'], ['transaction_count', 'INTEGER'],
        ['last_request_type', 'TEXT'], ['last_request_at', 'TEXT'], ['last_attlog_at', 'TEXT']
      ]) {
        if (!hasCol('adms_device_state', col)) database.exec(`ALTER TABLE adms_device_state ADD COLUMN ${col} ${type}`);
      }
    }
  },
  {
    version: 14,
    name: 'add_adms_device_state_users_received_at',
    up: (database) => {
      const has = database.prepare(`PRAGMA table_info(adms_device_state)`).all().some(c => c.name === 'users_received_at');
      if (!has) database.exec(`ALTER TABLE adms_device_state ADD COLUMN users_received_at TEXT`);
    }
  },
  {
    version: 15,
    name: 'add_employee_type',
    up: (database) => {
      const has = database.prepare(`PRAGMA table_info(employees)`).all().some(c => c.name === 'employee_type');
      if (!has) database.exec(`ALTER TABLE employees ADD COLUMN employee_type TEXT DEFAULT 'Staff'`);
      database.exec(`UPDATE employees SET employee_type = 'Staff' WHERE employee_type IS NULL`);
    }
  },
  {
    version: 16,
    name: 'add_indexes_pending_jobs_punch_summary',
    up: (database) => {
      const has = (t) => database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
      // Indexes: per-day recompute and status/reprocess queries must never scan the whole punch tables
      if (has('attendance_punches')) {
        database.exec(`CREATE INDEX IF NOT EXISTS idx_punches_emp_ts ON attendance_punches(employee_id, timestamp);
                       CREATE INDEX IF NOT EXISTS idx_punches_import ON attendance_punches(import_id);`);
      }
      if (has('unmatched_punches')) {
        database.exec(`CREATE INDEX IF NOT EXISTS idx_unmatched_sn_ts ON unmatched_punches(device_sn, timestamp);
                       CREATE INDEX IF NOT EXISTS idx_unmatched_pin_ts ON unmatched_punches(pin, timestamp);
                       CREATE INDEX IF NOT EXISTS idx_unmatched_punches_unresolved ON unmatched_punches(resolved_at);`);
      }
      // Durable background work: re-run on startup after a crash (idempotent)
      database.exec(`
        CREATE TABLE IF NOT EXISTS pending_jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT NOT NULL,
            payload TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS adms_punch_summary (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            received_count INTEGER NOT NULL DEFAULT 0,
            latest_ts TEXT,
            latest_code TEXT,
            latest_pin TEXT
        );
      `);
      // One-time backfill of the O(1) status counters (previously computed with full scans on every request)
      let count = 0; let ts = null; let code = null; let pin = null;
      if (has('attendance_punches') && has('import_history')) {
        count += database.prepare(`SELECT COUNT(*) AS c FROM attendance_punches p JOIN import_history h ON h.id = p.import_id WHERE h.source LIKE '%ADMS%'`).get().c;
        const m = database.prepare(`SELECT p.timestamp AS ts, e.employee_code AS code FROM attendance_punches p JOIN employees e ON e.id = p.employee_id
          JOIN import_history h ON h.id = p.import_id WHERE h.source LIKE '%ADMS%' ORDER BY p.timestamp DESC LIMIT 1`).get();
        if (m) { ts = m.ts; code = m.code; }
      }
      if (has('unmatched_punches')) {
        count += database.prepare(`SELECT COUNT(*) AS c FROM unmatched_punches WHERE resolved_at IS NULL AND source LIKE '%ADMS%'`).get().c;
        const u = database.prepare(`SELECT timestamp AS ts, pin FROM unmatched_punches WHERE resolved_at IS NULL AND source LIKE '%ADMS%' ORDER BY timestamp DESC LIMIT 1`).get();
        if (u && (!ts || u.ts > ts)) { ts = u.ts; code = null; pin = u.pin; }
      }
      database.prepare(`INSERT OR REPLACE INTO adms_punch_summary (id, received_count, latest_ts, latest_code, latest_pin) VALUES (1, ?, ?, ?, ?)`)
        .run(count, ts, code, pin);
    }
  },
  {
    version: 17,
    name: 'add_device_user_sync_and_app_state',
    up: (database) => {
      const hasCol = (table, col) => database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
      const addCol = (table, col, type) => {
        if (!hasCol(table, col)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      };
      database.exec(`
        CREATE TABLE IF NOT EXISTS app_state (
            key TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS device_user_backups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pin TEXT NOT NULL,
            type TEXT NOT NULL,           -- FINGERTMP (one row per template) | USERINFO (marker: a backup run happened)
            data TEXT,                    -- the device row without its table prefix ("PIN=..<TAB>FID=..<TAB>...")
            created_at TEXT DEFAULT (datetime('now')),
            sn TEXT,
            command_id INTEGER            -- the DATA QUERY FINGERTMP command that produced this backup
        );
        CREATE INDEX IF NOT EXISTS idx_device_user_backups_pin ON device_user_backups(pin);
      `);
      // Command bookkeeping for the two-way user sync (all optional: older rows stay valid)
      addCol('adms_commands', 'employee_id', 'INTEGER');
      addCol('adms_commands', 'kind', 'TEXT');          // backup | delete | restore-user | restore-finger | query
      addCol('adms_commands', 'pin', 'TEXT');
      addCol('adms_commands', 'depends_on', 'INTEGER'); // not handed to the machine before that command is Done
      addCol('adms_commands', 'requested_by', 'TEXT');
      if (hasCol('employees', 'id')) {
        addCol('employees', 'removed_from_machine', 'INTEGER NOT NULL DEFAULT 0');
        addCol('employees', 'removed_from_machine_at', 'TEXT');
        addCol('employees', 'device_seen_at', 'TEXT'); // set once the employee was seen in a machine user list
        addCol('employees', 'device_pin', 'TEXT');     // the PIN exactly as the machine reports it
      }
    }
  },
  {
    version: 18,
    name: 'add_employee_joining_date_manual',
    up: (database) => {
      const has = database.prepare(`PRAGMA table_info(employees)`).all().some(c => c.name === 'joining_date_manual');
      if (!has) database.exec(`ALTER TABLE employees ADD COLUMN joining_date_manual INTEGER NOT NULL DEFAULT 0`);
    }
  },
  {
    version: 19,
    name: 'employees_joining_date_nullable',
    up: (database) => makeJoiningDateNullable(database)
  },
  {
    // Migration 19 shipped with a broken regex (no-op on existing databases): repeat it correctly.
    version: 20,
    name: 'employees_joining_date_nullable_fix',
    up: (database) => makeJoiningDateNullable(database)
  },
  {
    // Display preference shared by every PC: '12h' (default) | '24h'
    version: 21,
    name: 'add_configuration_time_format',
    up: (database) => {
      const has = database.prepare(`PRAGMA table_info(configurations)`).all().some(c => c.name === 'time_format');
      if (!has) database.exec(`ALTER TABLE configurations ADD COLUMN time_format TEXT NOT NULL DEFAULT '12h'`);
    }
  },
  {
    // The daily "worked less than 4h = Half Day" rule is now the half_day_min_hours setting; 4 keeps existing results.
    // From here on blank (NULL) means the rule was switched off on purpose.
    version: 22,
    name: 'half_day_min_hours_default_4',
    up: (database) => {
      database.exec(`UPDATE configurations SET half_day_min_hours = 4 WHERE half_day_min_hours IS NULL`);
    }
  },
  {
    // Smaller database (and backups): no JSON copy of every punch, no resolved unmatched punches, no duplicate index.
    // The VACUUM that returns the freed pages runs later as a quiet background step (dbSlim.vacuumIfDue).
    version: 23,
    name: 'slim_punch_raw_data_and_unmatched',
    up: (database) => { slimDatabase(database); }
  },
  {
    // Multi-desk (vSpace) safety: other-account and browser switches, auto-lock, session binding + idle tracking
    version: 24,
    name: 'desk_guard_config_and_session_binding',
    up: (database) => {
      const add = (table, col, def) => {
        if (!database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table)) return; // sessions is re-created by ensureMigrations
        if (!database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
      };
      add('configurations', 'allow_other_windows_accounts', 'INTEGER NOT NULL DEFAULT 1');
      add('configurations', 'allow_browser_access', 'INTEGER NOT NULL DEFAULT 0');
      add('configurations', 'auto_lock_minutes', 'INTEGER NOT NULL DEFAULT 10');
      add('sessions', 'client_binding', 'TEXT');
      add('sessions', 'last_seen', 'TEXT');
    }
  },
  {
    // 1.1.2: every start asks for the password; sessions created before session binding are signed out
    version: 25,
    name: 'sign_out_legacy_sessions',
    up: (database) => {
      if (database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'`).get()) database.exec(`DELETE FROM sessions`);
    }
  },
  {
    // 1.1.4: admin can ask a machine to re-upload its history (handshake replies stamp 0 until the first batch arrives)
    version: 26,
    name: 'adms_device_state_request_full_history',
    up: (database) => {
      if (!database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'adms_device_state'`).get()) return;
      if (!database.prepare(`PRAGMA table_info(adms_device_state)`).all().some(c => c.name === 'request_full_history')) database.exec(`ALTER TABLE adms_device_state ADD COLUMN request_full_history INTEGER NOT NULL DEFAULT 0`);
    }
  },
  {
    // 1.1.6: how many years of monthly backups to keep (1-10)
    version: 27,
    name: 'backup_monthly_years_config',
    up: (database) => {
      if (!database.prepare("PRAGMA table_info(configurations)").all().some(c => c.name === 'backup_monthly_years')) database.exec('ALTER TABLE configurations ADD COLUMN backup_monthly_years INTEGER NOT NULL DEFAULT 4');
    }
  },
  {
    // 1.1.8: half days use the shared monthly paid-leave allowance (0.5 each); switch off to charge every half day
    version: 28,
    name: 'half_day_uses_paid_leave_config',
    up: (database) => {
      if (!database.prepare("PRAGMA table_info(configurations)").all().some(c => c.name === 'half_day_uses_paid_leave')) database.exec('ALTER TABLE configurations ADD COLUMN half_day_uses_paid_leave INTEGER NOT NULL DEFAULT 1');
    }
  },
  {
    // ADMS sender trust: terminal serial bound to a registered device (NULL until first push pairs it)
    version: 29,
    name: 'attendance_devices_serial_number',
    up: (database) => {
      if (!database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attendance_devices'`).get()) return;
      if (!database.prepare(`PRAGMA table_info(attendance_devices)`).all().some(c => c.name === 'serial_number')) database.exec(`ALTER TABLE attendance_devices ADD COLUMN serial_number TEXT`);
    }
  }
];
/** SQLite cannot drop NOT NULL with ALTER: edit the stored table definition (the documented safe method). Idempotent. */
export function makeJoiningDateNullable(database) {
  const row = database.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'employees'`).get();
  if (!row || !/joining_date\s+TEXT\s+NOT\s+NULL/i.test(row.sql)) return false;
  const ver = database.pragma('schema_version', { simple: true });
  database.unsafeMode(true); // defensive mode otherwise blocks writes to sqlite_master
  database.pragma('writable_schema = ON');
  database.prepare(`UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = 'employees'`)
    .run(row.sql.replace(/(joining_date\s+TEXT)\s+NOT\s+NULL/i, '$1'));
  database.pragma(`schema_version = ${ver + 1}`);
  database.pragma('writable_schema = OFF');
  database.unsafeMode(false);
  return true;
}
/**
 * Device-imported employees were stamped with the import date as joining date. Joining date is optional
 * now: clear it (NULL) unless the user edited it. Idempotent; each change is audit-logged.
 */
export function clearDeviceJoiningDates() {
  const rows = db.prepare(`
    SELECT id, employee_code, joining_date FROM employees
     WHERE source IN ('device', 'device-edited') AND COALESCE(joining_date_manual, 0) = 0
       AND joining_date IS NOT NULL AND joining_date IN (date(created_at), date(created_at, 'localtime'))
    UNION
    SELECT id, employee_code, joining_date FROM employees
     WHERE needs_setup = 1 AND (source IS NULL OR source IN ('device', 'device-edited')) AND COALESCE(joining_date_manual, 0) = 0 AND joining_date = '2026-11-08'`).all();
  const upd = db.prepare(`UPDATE employees SET joining_date = NULL WHERE id = ?`);
  const audit = db.prepare(`INSERT INTO audit_log ("user", action, entity, entity_id, details) VALUES (NULL, 'employee.joining_cleared', 'employee', ?, ?)`);
  for (const e of rows) {
    upd.run(e.id);
    audit.run(String(e.id), JSON.stringify({ employeeCode: e.employee_code, from: e.joining_date }));
  }
  return rows.length;
}

export let migrationError = null;

export function runMigrations() {
  const appliedRows = db.prepare(`SELECT version FROM schema_migrations`).all();
  const appliedVersions = new Set(appliedRows.map(r => r.version));

  for (const m of migrations) {
    if (!appliedVersions.has(m.version)) {
      console.log(`[Migration] Applying version ${m.version}: ${m.name}`);
      db.transaction(() => {
        m.up(db);
        db.prepare(`INSERT INTO schema_migrations (version, name) VALUES (?, ?)`).run(m.version, m.name);
      })();
    }
  }
}

/**
 * Run all pending migrations on the live connection. Never throws: failures are logged,
 * recorded in `migrationError` and reflected in health output. Safe to call repeatedly.
 */
export function ensureMigrations() {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
    runMigrations();
    // Sessions must always exist (a restored backup may carry a stale migration ledger)
    db.exec(`CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);`);
    const sessionCols = db.prepare(`PRAGMA table_info(sessions)`).all().map(c => c.name);
    if (!sessionCols.includes('client_binding')) db.exec(`ALTER TABLE sessions ADD COLUMN client_binding TEXT`);
    if (!sessionCols.includes('last_seen')) db.exec(`ALTER TABLE sessions ADD COLUMN last_seen TEXT`);
    migrationError = null;
    try { clearDeviceJoiningDates(); } catch (err) { console.error('[Joining clear] failed:', err.message); }
  } catch (err) {
    migrationError = err.message;
    console.error('[Migration System ERROR]: migrations failed:', err.message);
  }
  return { ok: migrationError === null, error: migrationError };
}

ensureMigrations();

/**
 * Sync admin credentials from ADMIN_USERNAME / ADMIN_PASSWORD (.env) into the users table.
 * No-op when either variable is unset/blank. Safe to call repeatedly.
 */
export function syncAdminFromEnv() {
  const username = String(process.env.ADMIN_USERNAME || '').trim();
  const password = String(process.env.ADMIN_PASSWORD || '').trim();
  if (!username || !password) return false;
  if (password.length < 8) {
    console.warn('[Auth] Warning: ADMIN_PASSWORD is shorter than 8 characters.');
  }
  const user = db.prepare(`SELECT id, password_hash, must_change_password FROM users WHERE LOWER(username) = LOWER(?)`).get(username);
  if (!user) {
    db.prepare(`INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, ?, 'Super Administrator', 0)`)
      .run(username, hashPassword(password));
  } else if (!verifyPassword(password, user.password_hash)) {
    db.prepare(`UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = datetime('now') WHERE id = ?`)
      .run(hashPassword(password), user.id);
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(user.id);
  } else if (user.must_change_password) {
    db.prepare(`UPDATE users SET must_change_password = 0, updated_at = datetime('now') WHERE id = ?`).run(user.id);
  }
  console.log(`Admin credentials synced from .env for user '${username}'`);
  return true;
}

try {
  syncAdminFromEnv();
} catch (err) {
  console.error('[Admin Sync Warning]:', err.message);
}

// Database Helpers
export function query(sql, params = []) {
  if (sql.trim().toUpperCase().startsWith('SELECT')) {
    return { rows: db.prepare(sql).all(params) };
  } else {
    const info = db.prepare(sql).run(params);
    return {
      rows: info.lastInsertRowid ? [{ id: Number(info.lastInsertRowid) }] : [],
      rowCount: info.changes,
      lastInsertRowid: Number(info.lastInsertRowid)
    };
  }
}

export function get(sql, params = []) {
  return db.prepare(sql).get(params);
}

export function all(sql, params = []) {
  return db.prepare(sql).all(params);
}

export function run(sql, params = []) {
  return db.prepare(sql).run(params);
}

export function transaction(fn) {
  return db.transaction(fn);
}
