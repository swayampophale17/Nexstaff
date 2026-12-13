import React, { useRef, useState } from 'react';
import { Copy, Download, FileUp, KeyRound, LockKeyhole, LogOut, Phone } from 'lucide-react';
import { Button, toast } from './Common';
import { apiRequest, getApiBaseUrl, getAuthToken, getClientBinding } from '../config/api';
import { setLicenseStatus } from '../hooks/useLicense';
import { useApp } from '../AppContext';

const ADMIN_ROLES = ['Administrator', 'Super Administrator'];

async function downloadFile(path, fallbackName) {
  const headers = { Authorization: `Bearer ${getAuthToken()}` };
  const binding = getClientBinding();
  if (binding) headers['X-Client-Binding'] = binding;
  const res = await fetch(`${getApiBaseUrl()}${path}`, { headers });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || `Download failed (HTTP ${res.status}).`);
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const name = /filename="?([^";]+)"?/i.exec(cd)?.[1] || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** The only screen shown (after sign-in) while the app is locked: activate a new license, or take your data with you. */
export function LockScreen({ license: lic }) {
  const { user, logout } = useApp();
  const isAdmin = ADMIN_ROLES.includes(user?.role);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const fileRef = useRef(null);

  const copy = async () => {
    try { await navigator.clipboard.writeText(lic.machineCode); toast('Machine code copied', 'success'); }
    catch { toast('Select the code and press Ctrl+C', 'info'); }
  };
  const activate = async (t) => {
    setBusy('import'); setMsg(null);
    try {
      const st = await apiRequest('/license/import', 'POST', { text: t });
      setText('');
      setLicenseStatus(st); // unlocks at once: the app replaces this screen
    } catch (e) { setMsg({ ok: false, text: e.message || 'Could not import the license.' }); }
    setBusy('');
  };
  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 20000) { setMsg({ ok: false, text: 'That file is too large to be a license.' }); return; }
    activate(await f.text());
  };
  const exportOne = async (key, path, name) => {
    setBusy(key); setMsg(null);
    try { await downloadFile(path, name); setMsg({ ok: true, text: 'Downloaded. Check your Downloads folder.' }); }
    catch (e) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-page)] p-4" data-testid="lock-screen">
      <div className="w-full max-w-xl space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow-pop)] sm:p-8">
        <div className="flex items-start gap-3">
          <LockKeyhole className="mt-1 h-7 w-7 shrink-0 text-[var(--danger)]" />
          <div>
            <h1 className="text-xl font-bold text-[var(--text)]">NexStaff is locked</h1>
            <p role="alert" className="mt-1 text-sm font-medium text-[var(--danger)]" data-testid="lock-message">{lic.message}</p>
            <p className="mt-1 text-sm text-[var(--text-3)]">Your attendance machine keeps saving punches, and automatic backups keep running. Nothing is lost.</p>
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] p-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[var(--text-3)]">Machine code</span>
            <span className="inline-flex items-center gap-2">
              <span className="select-all font-mono font-semibold tracking-wider" data-testid="machine-code">{lic.machineCode}</span>
              <Button size="sm" variant="ghost" icon={Copy} iconOnly aria-label="Copy machine code" onClick={copy} />
            </span>
          </div>
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-[var(--text-3)]">Contact</span>
            <span className="inline-flex items-center gap-2 font-semibold"><Phone className="h-4 w-4" />{lic.contact}</span>
          </div>
        </div>

        {isAdmin ? (
          <>
            <div className="space-y-2">
              <div className="text-sm font-semibold text-[var(--text)]">Enter / import new license</div>
              <input ref={fileRef} type="file" accept=".nexlic,.json,.txt" className="hidden" onChange={onFile} aria-label="License file" />
              <Button size="sm" icon={FileUp} loading={busy === 'import'} onClick={() => fileRef.current?.click()}>Choose license file...</Button>
              <textarea
                value={text} onChange={(e) => setText(e.target.value)} rows={3}
                placeholder="...or paste the license text here" aria-label="License text"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 font-mono text-xs text-[var(--text)]"
              />
              <Button size="sm" variant="secondary" icon={KeyRound} loading={busy === 'import'} disabled={!text.trim()} onClick={() => activate(text)}>Activate pasted license</Button>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-semibold text-[var(--text)]">Export / back up my data</div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" icon={Download} loading={busy === 'backup'} onClick={() => exportOne('backup', '/license/export/backup', 'nexstaff-backup.sqlite.gz')}>Full backup file</Button>
                <Button size="sm" variant="secondary" icon={Download} loading={busy === 'employees'} onClick={() => exportOne('employees', '/license/export/data?kind=employees', 'employees.csv')}>Employees (Excel/CSV)</Button>
                <Button size="sm" variant="secondary" icon={Download} loading={busy === 'attendance'} onClick={() => exportOne('attendance', '/license/export/data?kind=attendance', 'attendance.csv')}>Daily attendance (Excel/CSV)</Button>
                <Button size="sm" variant="secondary" icon={Download} loading={busy === 'punches'} onClick={() => exportOne('punches', '/license/export/data?kind=punches', 'punches.csv')}>Punches (Excel/CSV)</Button>
              </div>
            </div>
          </>
        ) : <p className="text-sm text-[var(--text-3)]">Ask an administrator to sign in and enter the new license.</p>}

        {msg && <p role="status" className={`text-sm ${msg.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{msg.text}</p>}
        <div className="border-t border-[var(--border)] pt-3">
          <Button size="sm" variant="ghost" icon={LogOut} onClick={logout}>Sign out</Button>
        </div>
      </div>
    </div>
  );
}
