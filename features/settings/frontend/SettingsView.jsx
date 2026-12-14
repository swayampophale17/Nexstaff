import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Card, PageHeader, Button, Badge, Modal, DataTable, Avatar, Input, toast } from '../../../src/components/Common';
import { FolderOpen, Database, Download, RotateCcw, AlertTriangle, Server, RefreshCw, ScrollText, CheckCircle2 } from 'lucide-react';
import { apiRequest, getServerPort, testServerConnection } from '../../../src/config/api';
import { useApp } from '../../../src/AppContext';
import { formatDateTime, formatDate } from '../../../src/utils/formatters';
import { ServerAddressBlock } from '../../configuration/frontend/ConfigDevicesTab';
import { machineLogRows } from '../../../src/utils/machineLog';
import { AttendanceImportCard } from '../../attendance/frontend/AttendanceSections';
import { LicenseCard } from './LicenseCard';
import { useLicense } from '../../../src/hooks/useLicense';

const fmtSize = (b) => {
  const n = Number(b) || 0;
  if (n > 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n > 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};
const fmtDate = (d) => formatDateTime(d);

// Runs "Back up now" as a background job: the request returns at once, we poll the job for progress and toast when done.
async function runBackupJob(onProgress) {
  const { job } = await apiRequest('/backups/run?async=1', 'POST');
  let cur = job;
  for (let i = 0; i < 600 && cur && (cur.status === 'queued' || cur.status === 'running'); i++) {
    onProgress?.(cur);
    await new Promise((r) => setTimeout(r, 700));
    try { cur = await apiRequest(`/jobs/${job.id}`, 'GET'); } catch { cur = null; }
  }
  return cur;
}

function Row({ label, children }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] py-2.5 text-sm last:border-0">
      <span className="text-[var(--text-3)]">{label}</span>
      <span className="text-right font-medium text-[var(--text)]">{children}</span>
    </div>
  );
}

const ADMIN_ROLES = ['Administrator', 'Super Administrator'];

/** General > time format. Stored in the database (configurations.time_format), so every PC uses the same one. */
function TimeFormatCard({ isAdmin }) {
  const { config, saveTimeFormat } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const value = config?.timeFormat === '24h' ? '24h' : '12h';
  const change = async (v) => {
    if (v === value) return;
    setBusy(true);
    setMsg(null);
    try {
      await saveTimeFormat(v);
      setMsg({ ok: true, text: 'Time format saved for all PCs.' });
    } catch (e) {
      setMsg({ ok: false, text: `Could not save: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="General">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-[var(--text)]">Time format</div>
          <div className="text-xs text-[var(--text-3)]">Used for punches, check-in/out, clock, audit log and backups on every PC. Example: {value === '24h' ? '21:46' : '9:46 PM'}</div>
        </div>
        <div className="flex gap-2" role="group" aria-label="Time format">
          <Button size="sm" variant={value === '12h' ? 'primary' : 'secondary'} disabled={busy || !isAdmin} onClick={() => change('12h')} aria-pressed={value === '12h'}>12-hour</Button>
          <Button size="sm" variant={value === '24h' ? 'primary' : 'secondary'} disabled={busy || !isAdmin} onClick={() => change('24h')} aria-pressed={value === '24h'}>24-hour</Button>
        </div>
      </div>
      {!isAdmin && <p className="mt-2 text-xs text-[var(--text-3)]">Only administrators can change this.</p>}
      {msg && <p role="status" className={`mt-2 text-xs ${msg.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{msg.text}</p>}
    </Card>
  );
}

const detailsText = (d) => {
  if (d === null || d === undefined) return '';
  return typeof d === 'string' ? d : JSON.stringify(d);
};

function AuditLogCard() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest('/audit?limit=500', 'GET');
      setRows(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const columns = [
    { key: 'at', header: 'When', accessor: (r) => r.at, render: (r) => <span className="whitespace-nowrap text-xs tabular-nums">{fmtDate(r.at)}</span> },
    { key: 'user', header: 'User', render: (r) => r.user || '—' },
    { key: 'action', header: 'Action', render: (r) => <span className="font-mono text-xs">{r.action}</span> },
    { key: 'entity', header: 'Entity', accessor: (r) => `${r.entity || ''} ${r.entity_id ?? ''}`, render: (r) => <span className="text-xs">{r.entity || '—'}{r.entity_id ? ` #${r.entity_id}` : ''}</span> },
    { key: 'details', header: 'Details', accessor: (r) => detailsText(r.details), render: (r) => <span className="line-clamp-2 max-w-[360px] break-all font-mono text-[11px] text-[var(--text-2)]" title={detailsText(r.details)}>{detailsText(r.details) || '—'}</span> }
  ];

  return (
    <Card
      title="Audit log"
      padded={false}
      actions={<Button size="sm" variant="ghost" icon={RefreshCw} iconOnly aria-label="Refresh audit log" onClick={load} />}
    >
      <p className="flex items-center gap-2 px-5 pt-4 text-sm text-[var(--text-3)]">
        <ScrollText className="h-4 w-4" /> Latest 500 recorded changes (salary, attendance corrections, payroll). Visible to administrators only.
      </p>
      {error && <p role="alert" className="px-5 pt-2 text-sm text-[var(--danger)]">{error}</p>}
      <DataTable className="!rounded-none !border-0 !shadow-none" columns={columns} rows={rows} rowKey="id" loading={loading} searchable searchPlaceholder="Search audit log" pageSize={10} dense exportName="audit-log"
        emptyTitle="No audit entries" emptyDescription="Changes will be listed here as they happen." />
    </Card>
  );
}

function DataFolderCard({ isAdmin }) {
  const [info, setInfo] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const desktop = typeof window !== 'undefined' ? window.nexstaffDesktop : null;

  useEffect(() => {
    apiRequest('/system/data-location', 'GET').then(setInfo).catch((e) => setMsg({ ok: false, text: e.message }));
  }, []);

  const change = async () => {
    setMsg(null);
    const folder = await desktop.pickFolder();
    if (!folder) return;
    setBusy(true);
    try {
      const res = await apiRequest('/system/data-location', 'POST', { dataDir: folder });
      setMsg({ ok: true, text: `Data copied to ${res.dataDir}. The old copy was left in ${res.previousDir} (you can delete it once you are happy). Restarting NexStaff...` });
      setTimeout(() => desktop.relaunch(), 2500);
    } catch (err) {
      setMsg({ ok: false, text: err.message });
      setBusy(false);
    }
  };

  return (
    <Card title="Data folder">
      <p className="mb-2 text-sm text-[var(--text-3)]">Your database and backups are stored here. Keep this folder safe and copy it to a pen drive or another PC regularly.</p>
      <div className="break-all rounded-md border border-[var(--border)] bg-[var(--surface-2,var(--surface))] px-3 py-2 font-mono text-sm" data-testid="data-dir">{info?.dataDir || '...'}</div>
      {desktop?.openPath && info && (
        <div className="flex flex-wrap gap-2 pt-3">
          <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => desktop.openPath(info.dataDir)}>Open folder</Button>
          {isAdmin && <Button size="sm" variant="secondary" loading={busy} onClick={change}>Change location...</Button>}
        </div>
      )}
      {msg && <p role="status" className={`pt-3 text-sm ${msg.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{msg.text}</p>}
    </Card>
  );
}

function FirewallCard() {
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const desktop = typeof window !== 'undefined' ? window.nexstaffDesktop : null;
  if (!desktop?.fixFirewall) return null;
  const fix = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await desktop.fixFirewall();
      setMsg(r?.ok ? { ok: true, text: 'Done. Attendance machines can now connect on port 8888.' } : { ok: false, text: r?.error || 'Could not change the firewall.' });
    } catch (err) { setMsg({ ok: false, text: err.message }); }
    setBusy(false);
  };
  return (
    <Card title="Windows Firewall">
      <p className="mb-2 text-sm text-[var(--text-3)]">If attendance machines cannot connect, allow NexStaff (port 8888) through Windows Firewall. Windows will ask for permission.</p>
      <Button size="sm" variant="secondary" loading={busy} onClick={fix}>Fix firewall</Button>
      {msg && <p role="status" className={`pt-3 text-sm ${msg.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{msg.text}</p>}
    </Card>
  );
}

function UpdatesBlock({ currentVersion }) {
  const [st, setSt] = useState(null);
  const [unsigned, setUnsigned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const desktop = typeof window !== 'undefined' ? window.nexstaffDesktop : null;
  const load = useCallback(() => apiRequest('/admin/update/status').then(setSt).catch(() => setSt(null)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!st?.inProgress) return undefined;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [st?.inProgress, load]);
  const fromFile = async () => {
    setMsg(null);
    const file = await desktop.pickUpdateFile();
    if (!file) return;
    setBusy(true);
    try {
      let r;
      try { r = await apiRequest('/admin/update/from-file', 'POST', { path: file, allowUnsigned: unsigned }); }
      catch (e) {
        if (!/already installed/.test(e.message || '') || !window.confirm(e.message)) throw e;
        r = await apiRequest('/admin/update/from-file', 'POST', { path: file, allowUnsigned: unsigned, reinstall: true });
      }
      if (await desktop.confirmUpdate(r.version)) {
        await apiRequest('/admin/update/apply', 'POST', {});
        setMsg({ ok: true, text: `Updating to ${r.version} - NexStaff will restart in a moment.` });
      }
    } catch (e) { setMsg({ ok: false, text: e.message || 'Update failed.' }); }
    setBusy(false);
    load();
  };
  const last = st?.lastPush;
  const failedReason = last && String(last.state).startsWith('failed') ? String(last.state).replace(/^failed:\s*/, '') : null;
  const retry = async () => {
    setMsg(null); setBusy(true);
    try { await apiRequest('/admin/update/retry', 'POST', {}); setMsg({ ok: true, text: `Updating to ${last.version} - Windows may ask for permission.` }); }
    catch (e) { setMsg({ ok: false, text: e.message || 'Update failed.' }); }
    setBusy(false); load();
  };
  return (
    <div className="pt-3">
      <div className="mb-2 text-sm font-semibold text-[var(--text)]">Updates</div>
      {st?.inProgress && <p role="status" className="mb-2 text-sm text-[var(--warning)]">Updating to {last?.version} - NexStaff will restart in a moment.</p>}
      <Row label="Installed version"><span className="font-mono">{st?.currentVersion || currentVersion || '-'}</span></Row>
      <Row label="Last update received">{last ? `${last.version} - ${formatDateTime(last.completedAt || last.at)} - ${last.state === 'done' ? 'installed' : last.state}` : 'None'}</Row>
      {failedReason && (
        <div className="py-2">
          <p role="alert" className="text-sm text-[var(--danger)]">The last update to {last.version} did not install: {failedReason}.</p>
          <Button size="sm" variant="secondary" loading={busy} onClick={retry}>Try again</Button>
        </div>
      )}
      {desktop?.pickUpdateFile && (
        <div className="pt-2">
          <Button size="sm" variant="secondary" loading={busy} onClick={fromFile}>Update from file...</Button>
          <label className="mt-2 flex items-center gap-2 text-xs text-[var(--text-3)]">
            <input type="checkbox" checked={unsigned} onChange={(e) => setUnsigned(e.target.checked)} />
            This file came directly from the developer (unsigned)
          </label>
        </div>
      )}
      {msg && <p role="status" className={`pt-2 text-sm ${msg.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{msg.text}</p>}
    </div>
  );
}

function AboutCard() {
  const [info, setInfo] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { apiRequest('/system/version').then(setInfo).catch(() => setFailed(true)); }, []);
  if (!info) {
    return (
      <Card title="About NexStaff">
        <p className="text-sm text-[var(--text-3)]">{failed ? 'Version information is not available right now.' : 'Loading version information...'}</p>
      </Card>
    );
  }
  const built = info.buildDate ? formatDateTime(info.buildDate) : 'not recorded';
  const isBullet = (l) => /^\s*-\s/.test(l);
  return (
    <Card title="About NexStaff">
      <Row label="Application">NexStaff - Smart Payroll</Row>
      <Row label="Version"><span className="font-mono">{info.version || '-'}</span></Row>
      <Row label="Build date">{built}</Row>
      <UpdatesBlock currentVersion={info.version} />
      <div className="pt-3">
        <div className="mb-2 text-sm font-semibold text-[var(--text)]">What's new</div>
        <div className="max-h-72 space-y-4 overflow-y-auto text-sm text-[var(--text-2)]">
          {(info.changelog || []).map((s) => (
            <div key={s.version}>
              <div className="font-semibold text-[var(--text)]">{s.version}{s.date ? ` (${formatDate(s.date, { fallback: s.date })})` : ''}</div>
              {s.lines.filter((l) => l.trim()).map((l, i) => (
                isBullet(l) ? <div key={i} className="flex gap-2"><span>-</span><span>{l.replace(/^\s*-\s/, '')}</span></div> : <div key={i} className="italic">{l}</div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/** Desk-guard settings stored in configuration (merge-save: only the changed key is sent). */
function useDeskSettings() {
  const [cfg, setCfg] = useState(null);
  useEffect(() => { apiRequest('/configurations', 'GET').then(setCfg).catch(() => {}); }, []);
  const save = async (patch) => {
    try { setCfg(await apiRequest('/configurations', 'PUT', patch)); } catch (e) { toast(e.message, 'error'); }
  };
  return [cfg, save];
}

function BackupYearsField({ isAdmin }) {
  const [cfg, save] = useDeskSettings();
  const [years, setYears] = useState('');
  useEffect(() => { if (cfg) setYears(String(cfg.backup_monthly_years ?? 4)); }, [cfg]);
  if (!cfg) return null;
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-3 text-sm">
        <span>Keep monthly backups for</span>
        <Input type="number" min="1" max="10" step="1" className="w-20" aria-label="Keep monthly backups for years" value={years} disabled={!isAdmin}
          onChange={(e) => setYears(e.target.value)}
          onBlur={() => { const n = Math.max(1, Math.min(10, Math.floor(Number(years) || 4))); setYears(String(n)); if (n !== cfg.backup_monthly_years) save({ backup_monthly_years: n }); }} />
        <span>years</span>
      </label>
      <p className="text-xs text-[var(--text-3)]">Each monthly backup is about 4–5 MB. Daily (30) and weekly (12) backups are unchanged.</p>
    </div>
  );
}

function SecurityCard({ isAdmin }) {
  const [cfg, save] = useDeskSettings();
  const [minutes, setMinutes] = useState('');
  useEffect(() => { if (cfg) setMinutes(String(cfg.auto_lock_minutes ?? 10)); }, [cfg]);
  if (!cfg) return null;
  return (
    <Card title="Security">
      <label className="flex items-center gap-3 text-sm">
        <span>Lock after</span>
        <Input type="number" min="0" max="1440" className="w-24" aria-label="Auto-lock minutes" value={minutes} disabled={!isAdmin}
          onChange={(e) => setMinutes(e.target.value)}
          onBlur={() => { const n = Math.max(0, Math.min(1440, Math.floor(Number(minutes) || 0))); setMinutes(String(n)); if (n !== cfg.auto_lock_minutes) save({ auto_lock_minutes: n }); }} />
        <span>minutes of inactivity (0 = never). Locking asks for the password again; it does not sign out other desks.</span>
      </label>
    </Card>
  );
}

function DeskAccessToggles({ isAdmin }) {
  const [cfg, save] = useDeskSettings();
  const { hasFeature } = useLicense();
  const multiDesk = hasFeature('multi_desk'), remote = hasFeature('remote_access');
  if (!cfg || (!multiDesk && !remote)) return null; // neither switch is in the plan: no empty block
  return (
    <div className="space-y-2">
      {multiDesk && <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-1" disabled={!isAdmin} checked={Boolean(cfg.allow_other_windows_accounts)} onChange={(e) => save({ allow_other_windows_accounts: e.target.checked })} />
        <span>Allow other Windows accounts to open NexStaff</span>
      </label>}
      {remote && <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-1" disabled={!isAdmin} checked={Boolean(cfg.allow_browser_access)} onChange={(e) => save({ allow_browser_access: e.target.checked })} />
        <span>Allow browser access (sign in from a web browser instead of the desktop app)</span>
      </label>}
    </div>
  );
}

function BackgroundCard() {
  const desktop = typeof window !== 'undefined' ? window.nexstaffDesktop : null;
  const [on, setOn] = useState(null);
  useEffect(() => { desktop?.getRunInBackground?.().then(setOn).catch(() => {}); }, [desktop]);
  if (!desktop?.setRunInBackground || on === null) return null;
  const toggle = async (e) => setOn(await desktop.setRunInBackground(e.target.checked));
  return (
    <Card title="Always-on background mode">
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-1" checked={Boolean(on)} onChange={toggle} />
        <span>Start NexStaff when Windows starts and keep running in the system tray. Attendance is received and backups run even when the window is closed.</span>
      </label>
    </Card>
  );
}

function BackupStatusLine({ status }) {
  if (!status) return null;
  const when = status.lastOkAt ? fmtDate(status.lastOkAt) : null;
  const ok = status.state === 'ok';
  return (
    <div role="status" className={`rounded-lg border px-3 py-2 text-sm ${ok ? 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]' : 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
      <span className="inline-flex items-center gap-2">
        {ok ? <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />}
        {ok ? `Last daily backup: ${when}` : `${status.state === 'failed' ? 'Last daily backup failed' : status.message}${when ? ` (last good: ${when})` : ''}`}
      </span>
    </div>
  );
}

/** What the attendance machine has been sending, in plain words (raw line on hover). Collapsed until opened. */
function MachineLogCard() {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    return apiRequest('/devices/adms-log?lines=600')
      .then((r) => { setRows(machineLogRows(r?.lines, 100)); setError(''); })
      .catch((e) => setError(e?.message || 'Could not load the machine log.'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { if (open) load(); }, [open, load]);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="flex items-center gap-2 text-left text-sm font-semibold text-[var(--text)]" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span aria-hidden="true">{open ? '▾' : '▸'}</span> Machine log
        </button>
        {open && <Button size="sm" variant="ghost" icon={RefreshCw} loading={loading} onClick={load}>Refresh</Button>}
      </div>
      {open && (
        <div className="mt-3">
          {error && <p className="mb-2 text-xs text-[var(--danger)]">{error}</p>}
          {rows.length === 0 && !error ? (
            <p className="text-sm text-[var(--text-3)]">Nothing from the machine yet.</p>
          ) : (
            <ul className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto overflow-x-hidden rounded-lg border border-[var(--border)]">
              {rows.map((r, i) => (
                <li key={`${r.time}-${i}`} title={r.raw} className="flex flex-wrap items-baseline gap-x-3 px-3 py-1.5 text-[13px]">
                  <span className="shrink-0 tabular-nums text-[var(--text-3)]">{formatDateTime(r.time)}</span>
                  <span className="min-w-0 break-words text-[var(--text)]">{r.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

export function SettingsView() {
  const { user } = useApp();
  const [backupMessage, setBackupMessage] = useState(null);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [backups, setBackups] = useState([]);
  const [backupStatus, setBackupStatus] = useState(null);
  const { refreshAllData } = useApp() || {};
  const [loadingBackups, setLoadingBackups] = useState(true);
  const [restoreTarget, setRestoreTarget] = useState(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restorePassword, setRestorePassword] = useState('');
  const [enc, setEnc] = useState(null);
  const [encForm, setEncForm] = useState({ oldPassword: '', password: '', confirm: '' });
  const [encBusy, setEncBusy] = useState(false);
  const [encMessage, setEncMessage] = useState(null);
  const [conn, setConn] = useState(null);
  const port = getServerPort();
  const [lanIps, setLanIps] = useState([]);

  const loadBackups = useCallback(async () => {
    setLoadingBackups(true);
    try {
      const data = await apiRequest('/backups', 'GET');
      setBackups(Array.isArray(data) ? data : []);
    } catch (err) {
      setBackupMessage({ success: false, text: `Could not list backups: ${err.message}` });
    } finally {
      setLoadingBackups(false);
    }
  }, []);

  const loadEnc = useCallback(() => apiRequest('/backups/encryption', 'GET').then(setEnc).catch(() => {}), []);
  useEffect(() => { loadEnc(); }, [loadEnc]);
  const submitEnc = async (kind) => {
    setEncBusy(true); setEncMessage(null);
    try {
      const body = kind === 'change'
        ? { oldPassword: encForm.oldPassword, newPassword: encForm.password, confirm: encForm.confirm }
        : { password: encForm.password, confirm: encForm.confirm };
      setEnc(await apiRequest(`/backups/encryption/${kind}`, 'POST', body));
      setEncForm({ oldPassword: '', password: '', confirm: '' });
      setEncMessage({ success: true, text: kind === 'change' ? 'Password changed. New backups use the new password; older backups still need the password they were made with.' : 'Backup encryption is on. New backups are encrypted.' });
    } catch (err) {
      setEncMessage({ success: false, text: err.message });
    } finally { setEncBusy(false); }
  };
  const loadStatus = useCallback(() => apiRequest('/backups/status', 'GET').then(setBackupStatus).catch(() => {}), []);
  useEffect(() => { loadStatus(); }, [loadStatus]);

  const checkConn = useCallback(async () => {
    setConn(null);
    setConn(await testServerConnection());
  }, []);

  useEffect(() => { loadBackups(); checkConn(); }, [loadBackups, checkConn]);

  useEffect(() => {
    apiRequest('/devices/adms-config', 'GET')
      .then((c) => setLanIps(Array.isArray(c?.serverAddresses) ? c.serverAddresses : []))
      .catch(() => {});
  }, []);

  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [backupPct, setBackupPct] = useState(0);

  const handleCreateBackup = async () => {
    if (isBackingUp) return;
    setIsBackingUp(true);
    setBackupPct(0);
    setBackupMessage(null);
    toast('Backup started. You can keep working.', 'info', 3000);
    try {
      const job = await runBackupJob((j) => { if (mounted.current) setBackupPct(j.status === 'running' ? j.percent || 0 : 0); });
      const status = await apiRequest('/backups/status', 'GET').catch(() => null);
      const failed = (job && job.status === 'failed') || status?.state === 'failed';
      if (failed) {
        const text = `Backup failed: ${job?.error || status?.message || 'unknown error'}`;
        toast(text, 'error', 0);
        if (mounted.current) setBackupMessage({ success: false, text });
      } else {
        toast(status?.lastFile ? `Backup complete: ${status.lastFile}` : 'Backup complete', 'success');
        if (mounted.current) setBackupMessage({ success: true, text: status?.lastFile ? `Backup complete: ${status.lastFile}` : 'Backup complete' });
      }
      if (status && mounted.current) setBackupStatus(status);
      if (mounted.current) loadBackups();
    } catch (err) {
      toast(`Backup failed: ${err.message}`, 'error', 0);
      if (mounted.current) setBackupMessage({ success: false, text: `Backup failed: ${err.message}` });
    } finally {
      if (mounted.current) setIsBackingUp(false);
    }
  };

  const handleRestoreBackup = async () => {
    if (!restoreTarget) return;
    setIsRestoring(true);
    setBackupMessage(null);
    try {
      await apiRequest('/restore', 'POST', { fileName: restoreTarget, password: restorePassword || undefined });
      setBackupMessage({ success: true, text: 'Database restored successfully! Reloading data...' });
      setRestoreTarget(null);
      try { sessionStorage.setItem('nexstaff.notice', 'restored'); } catch { /* storage unavailable */ }
      setTimeout(() => { window.location.reload(); }, 800);
    } catch (err) {
      setBackupMessage({ success: false, text: `Restore failed: ${err.message}` });
      if (!/password/i.test(err.message)) setRestoreTarget(null);
      setIsRestoring(false);
    }
  };

  const columns = [
    { key: 'type', header: 'Type', render: (r) => <Badge tone="neutral" size="sm">{r.type}{r.encrypted ? ' (encrypted)' : ''}</Badge> },
    { key: 'label', header: 'Backup', render: (r) => <span title={r.fileName}>{r.label}</span> },
    { key: 'createdAt', header: 'Created', accessor: (r) => r.createdAt, render: (r) => fmtDate(r.createdAt) },
    { key: 'sizeBytes', header: 'Size', numeric: true, render: (r) => fmtSize(r.sizeBytes) },
    {
      key: 'act', header: '', align: 'right', csv: () => '',
      render: (r) => <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => { setRestorePassword(''); setRestoreTarget(r.fileName); }}>Restore</Button>
    }
  ];

  return (
    <div className="space-y-6 pb-10">
      {isRestoring && (
        <div role="alert" aria-busy="true" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60">
          <div className="rounded-lg bg-[var(--surface)] px-6 py-5 text-center shadow-xl">
            <RefreshCw className="mx-auto mb-2 h-6 w-6 animate-spin" />
            <p className="font-semibold">Restoring…</p>
            <p className="text-sm text-[var(--text-3)]">Please do not close the app.</p>
          </div>
        </div>
      )}
      <PageHeader title="Settings" subtitle="Account, server status, database backups and application info" />

      <LicenseCard isAdmin={ADMIN_ROLES.includes(user?.role)} />

      <TimeFormatCard isAdmin={ADMIN_ROLES.includes(user?.role)} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Account">
          <div className="mb-3 flex items-center gap-3">
            <Avatar name={user?.username || '?'} size={40} />
            <div>
              <div className="font-semibold text-[var(--text)]">{user?.username || '-'}</div>
              <Badge tone="primary" size="sm">{user?.role || '-'}</Badge>
            </div>
          </div>
          <Row label="Username"><span className="font-mono">{user?.username || '-'}</span></Row>
          <Row label="Access level">{user?.role || '-'}</Row>
        </Card>

        <Card
          title="Server status"
          actions={<Button size="sm" variant="ghost" icon={RefreshCw} onClick={checkConn}>Test</Button>}
        >
          <Row label="Port"><span className="inline-flex items-center gap-2"><Server className="h-4 w-4 text-[var(--text-3)]" /><span className="font-mono">{port}</span></span></Row>
          <Row label="Status">
            {conn === null ? <Badge tone="neutral" size="sm">Checking...</Badge>
              : conn.success ? <Badge tone="success" size="sm" dot>Online</Badge>
                : <Badge tone="danger" size="sm" dot>{conn.error || 'Offline'}</Badge>}
          </Row>
          <Row label="Database engine">SQLite</Row>
          <div className="pt-3">
            <ServerAddressBlock addresses={lanIps} port={port} hint={`Use this only to set up the attendance machine (port ${port})`} />
          </div>
        </Card>
      </div>

      <DataFolderCard isAdmin={ADMIN_ROLES.includes(user?.role)} />
      <FirewallCard />
      <BackgroundCard />
      <SecurityCard isAdmin={ADMIN_ROLES.includes(user?.role)} />
      <AboutCard />

      <Card
        title="Backups"
        padded={false}
        actions={
          <>
            <Button size="sm" variant="ghost" icon={RefreshCw} onClick={loadBackups} iconOnly aria-label="Refresh backups" />
            <Button size="sm" icon={Download} loading={isBackingUp} onClick={handleCreateBackup}>
              {isBackingUp ? (backupPct > 0 ? `Backing up... ${backupPct}%` : 'Backing up...') : 'Back up now'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 p-5">
          <p className="flex items-center gap-2 text-sm text-[var(--text-3)]">
            <Database className="h-4 w-4" /> Backups are compressed and kept (monthly ones for the number of years set below). {backups.length > 0 && `${backups.length} files, ${fmtSize(backups.reduce((a, b) => a + (b.sizeBytes || 0), 0))} in total. `}Restoring overwrites the live database.
          </p>
          <BackupStatusLine status={backupStatus} />
          <BackupYearsField isAdmin={ADMIN_ROLES.includes(user?.role)} />
          {backupStatus?.restoreTest && (
            <p className="text-sm text-[var(--text-2)]">
              Last restore test: {fmtDate(backupStatus.restoreTest.at)}{' '}
              <Badge tone={backupStatus.restoreTest.ok ? 'success' : 'danger'} size="sm" dot>{backupStatus.restoreTest.ok ? 'Passed' : 'Failed'}</Badge>
              {!backupStatus.restoreTest.ok && <span className="text-[var(--danger)]"> {backupStatus.restoreTest.message}</span>}
            </p>
          )}
          {ADMIN_ROLES.includes(user?.role) && enc && (
            <div className="space-y-2 rounded-lg border border-[var(--border)] p-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                Encrypt backups <Badge tone={enc.enabled ? 'success' : 'neutral'} size="sm">{enc.enabled ? 'On' : 'Off'}</Badge>
              </div>
              <div className="flex gap-2 rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] p-2 text-sm text-[var(--warning)]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>If you forget this password, encrypted backups cannot be restored. Write it down and keep it safe. Backups made before a password change still need the old password.</span>
              </div>
              {enc.enabled && !enc.keyAvailable && <p className="text-sm text-[var(--danger)]">The backup key is not loaded on this server. Enter the password below and press Unlock, otherwise nightly backups will fail.</p>}
              {enc.enabled && enc.since && <p className="text-xs text-[var(--text-3)]">Current password set {fmtDate(enc.since)}.</p>}
              <div className="grid gap-2 sm:grid-cols-3">
                {enc.enabled && <Input type="password" autoComplete="off" placeholder="Current password" value={encForm.oldPassword} onChange={(e) => setEncForm({ ...encForm, oldPassword: e.target.value })} aria-label="Current password" />}
                <Input type="password" autoComplete="new-password" placeholder={enc.enabled ? 'New password (min 8)' : 'Password (min 8 characters)'} value={encForm.password} onChange={(e) => setEncForm({ ...encForm, password: e.target.value })} aria-label="New backup password" />
                <Input type="password" autoComplete="new-password" placeholder="Confirm password" value={encForm.confirm} onChange={(e) => setEncForm({ ...encForm, confirm: e.target.value })} aria-label="Confirm backup password" />
              </div>
              <div className="flex flex-wrap gap-2">
                {!enc.enabled && <Button size="sm" loading={encBusy} onClick={() => submitEnc('enable')}>Turn on encryption</Button>}
                {enc.enabled && <Button size="sm" loading={encBusy} onClick={() => submitEnc('change')}>Change password</Button>}
                {enc.enabled && !enc.keyAvailable && (
                  <Button size="sm" variant="secondary" loading={encBusy} onClick={async () => {
                    setEncBusy(true); setEncMessage(null);
                    try { setEnc(await apiRequest('/backups/encryption/unlock', 'POST', { password: encForm.oldPassword || encForm.password })); setEncMessage({ success: true, text: 'Key loaded.' }); } catch (err) { setEncMessage({ success: false, text: err.message }); } finally { setEncBusy(false); }
                  }}>Unlock</Button>
                )}
              </div>
              {encMessage && <p className={`text-sm ${encMessage.success ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{encMessage.text}</p>}
            </div>
          )}
          {backupMessage && (
            <div className={`rounded-lg border px-3 py-2 text-sm ${backupMessage.success ? 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]' : 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]'}`}>
              {backupMessage.text}
            </div>
          )}
        </div>
        <DataTable
          className="!rounded-none !border-0 !shadow-none"
          columns={columns}
          rows={backups}
          rowKey="fileName"
          loading={loadingBackups}
          pageSize={8}
          emptyTitle="No backups yet"
          emptyDescription="Create your first backup to see it here."
        />
      </Card>

      {ADMIN_ROLES.includes(user?.role) && <AuditLogCard />}

      <section aria-label="Advanced" className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--text-3)]">Advanced</h2>
          <p className="text-sm text-[var(--text-3)]">Manual import (USB / file). Only needed if the machine couldn't connect for a while.</p>
          <AttendanceImportCard onImported={() => refreshAllData && refreshAllData()} />
          <DeskAccessToggles isAdmin={ADMIN_ROLES.includes(user?.role)} />
          <MachineLogCard />
      </section>

      <Modal
        isOpen={!!restoreTarget}
        onClose={() => setRestoreTarget(null)}
        title="Restore database snapshot"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRestoreTarget(null)}>Cancel</Button>
            <Button variant="danger" icon={RotateCcw} loading={isRestoring} onClick={handleRestoreBackup}>
              {isRestoring ? 'Restoring...' : 'Confirm & restore'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <p>Restore from <span className="font-mono font-semibold">{restoreTarget}</span>?</p>
          {/\.enc$/.test(restoreTarget || '') && (
            <label className="block">
              <span className="mb-1 block font-medium">This backup is encrypted. Password it was made with</span>
              <Input type="password" autoComplete="off" value={restorePassword} onChange={(e) => setRestorePassword(e.target.value)} aria-label="Backup password" />
            </label>
          )}
          <div className="flex gap-2 rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-[var(--warning)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Restoring will overwrite the current live database using the SQLite Backup API.</span>
          </div>
        </div>
      </Modal>
    </div>
  );
}
