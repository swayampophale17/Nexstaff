import React, { useState, useEffect } from 'react';
import { ShieldCheck, Key, AlertCircle, CheckCircle2, RefreshCw, Users, CalendarCheck, Banknote, Copy, FileUp, KeyRound, Circle } from 'lucide-react';
import { Button, Input, ThemeToggle } from '../../../src/components/Common';
import { useApp } from '../../../src/AppContext';
import { apiRequest, testServerConnection } from '../../../src/config/api';

const MIN_PASSWORD_LENGTH = 8;

function ErrorBanner({ message }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-3 text-[13px] font-medium text-[var(--danger)]">
      <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
      <span>{message}</span>
    </div>
  );
}

// One-time notice left by another screen (e.g. after a database restore), shown on the sign-in page
const NOTICE_KEY = 'nexstaff.notice';
function readLoginNotice() {
  try {
    const v = sessionStorage.getItem(NOTICE_KEY);
    if (v) sessionStorage.removeItem(NOTICE_KEY);
    return v === 'restored' ? 'Database restored, please sign in again.' : '';
  } catch {
    return '';
  }
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

function BrandMark({ size = 40 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" role="img" aria-label="NexStaff logo" className="flex-shrink-0">
      <rect x="16" y="16" width="480" height="480" rx="112" fill="#fff" fillOpacity="0.16" />
      <polygon fill="#fff" points="120,392 120,120 188,120 312,292 312,120 380,120 380,392 312,392 188,220 188,392" />
      <circle cx="388" cy="388" r="72" fill="#00d2a0" />
      <polyline fill="none" stroke="#fff" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round" points="354,390 378,414 424,360" />
    </svg>
  );
}

const HIGHLIGHTS = [
  { icon: Users, text: 'Employee records and profiles in one place' },
  { icon: CalendarCheck, text: 'Attendance that flows straight into payroll' },
  { icon: Banknote, text: 'Accurate salary, loans and statutory deductions' }
];

function AuthShell({ title, subtitle, children }) {
  return (
    <div className="flex min-h-screen bg-[var(--bg-page)] text-[var(--text)]">
      <aside className="auth-brand relative hidden w-[44%] max-w-[560px] flex-col justify-between p-12 lg:flex">
        <div className="flex items-center gap-3">
          <BrandMark />
          <div className="leading-tight">
            <div className="text-xl font-semibold tracking-tight">NexStaff</div>
            <div className="text-[13px] text-[#ffffffcc]">Smart Payroll</div>
          </div>
        </div>
        <div>
          <h2 className="text-[28px] font-semibold leading-tight tracking-tight">Attendance and payroll,<br />without the spreadsheets.</h2>
          <ul className="mt-8 space-y-4">
            {HIGHLIGHTS.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-sm text-[#ffffffe6]">
                <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-[#ffffff26]"><Icon className="h-4 w-4" /></span>
                {text}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-[#ffffffb3]">NexStaff Smart Payroll. Your data stays on your own server.</p>
      </aside>

      <main className="relative flex flex-1 items-center justify-center p-6">
        <div className="absolute right-4 top-4"><ThemeToggle /></div>
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--primary)] text-[var(--on-primary)]"><ShieldCheck className="h-5 w-5" /></span>
            <span className="text-lg font-semibold tracking-tight">NexStaff</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mb-6 mt-1 text-sm text-[var(--text-2)]">{subtitle}</p>
          {children}
          <AppVersionFooter />
        </div>
      </main>
    </div>
  );
}

function AppVersionFooter() {
  const [version, setVersion] = useState(null);
  useEffect(() => { testServerConnection().then((r) => setVersion(r?.version || null)).catch(() => {}); }, []);
  return <p className="mt-8 text-center text-xs text-[var(--text-3)]">NexStaff{version ? ` ${version}` : ''}</p>;
}

// ---- Before sign-in: activation (machine code + license import), then the first-run "Create admin account" ----

function MachineCodeBox({ code }) {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied('Copied'); }
    catch { setCopied('Select the code and press Ctrl+C'); }
    setTimeout(() => setCopied(''), 3000);
  };
  return (
    <>
    <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
      <span className="select-all font-mono text-base font-semibold tracking-wider text-[var(--text)]" data-testid="machine-code">{code || '...'}</span>
      <Button size="sm" variant="secondary" icon={Copy} onClick={copy} aria-label="Copy machine code">{copied === 'Copied' ? 'Copied' : 'Copy'}</Button>
    </div>
    {copied && copied !== 'Copied' && <p className="mt-1 text-xs text-[var(--text-3)]">{copied}</p>}
    </>
  );
}

/** Machine code + license import (file dialog on the desktop app, or paste). Used by the activation screen and the login page's License link. */
function ActivatePanel({ info, onDone }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const desktop = typeof window !== 'undefined' ? window.nexstaffDesktop : null;
  const submit = async (t) => {
    setBusy(true); setError('');
    try { await apiRequest('/license/activate', 'POST', { text: t }); setText(''); await onDone(); }
    catch (e) { setError(e.message || 'Could not import the license.'); }
    setBusy(false);
  };
  const pickFile = async () => {
    setError('');
    const r = await desktop.pickLicenseFile();
    if (!r) return;
    if (r.error) { setError(r.error); return; }
    submit(r.text);
  };
  return (
    <div className="space-y-4">
      <div>
        <div className="field-label">Machine code</div>
        <MachineCodeBox code={info?.machineCode} />
        <p className="mt-2 text-[13px] text-[var(--text-2)]">Send this code to {info?.contact || 'your NexStaff dealer'}. You will get a license file (.nexlic) for this PC.</p>
      </div>
      {info?.locked && info?.message && info?.state !== 'not-activated' && <ErrorBanner message={info.message} />}
      <ErrorBanner message={error} />
      <div className="space-y-2">
        <div className="field-label">Activate: import license file / paste license</div>
        {desktop?.pickLicenseFile && <Button size="sm" icon={FileUp} loading={busy} onClick={pickFile}>Import license file...</Button>}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          placeholder="...or paste the license text here"
          aria-label="License text"
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 font-mono text-xs text-[var(--text)]"
        />
        <Button size="lg" className="w-full" icon={KeyRound} loading={busy} disabled={!text.trim()} onClick={() => submit(text)}>Activate</Button>
      </div>
    </div>
  );
}

const passwordChecks = (pw, pw2) => [
  { ok: pw.length >= 6, text: 'At least 6 characters' },
  { ok: pw.length > 0 && pw === pw2, text: 'Both passwords match' }
];

function CreateAdminScreen({ onCreated }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const checks = passwordChecks(password, confirm);
  const valid = username.trim() && checks.every((c) => c.ok);
  const submit = async (e) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true); setError('');
    try { const r = await apiRequest('/auth/setup-admin', 'POST', { username: username.trim(), password }); await onCreated(r.username); }
    catch (err) { setError(err.message || 'Could not create the account.'); setBusy(false); }
  };
  return (
    <AuthShell title="Create admin account" subtitle="NexStaff is activated. Create the administrator account you will sign in with.">
      <form onSubmit={submit} className="space-y-4">
        <ErrorBanner message={error} />
        <Field label="Username">
          <Input type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required />
        </Field>
        <Field label="Password">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
        </Field>
        <Field label="Confirm password">
          <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
        </Field>
        <ul className="space-y-1 text-[13px]" aria-label="Password checks">
          {checks.map((c) => (
            <li key={c.text} className={`flex items-center gap-2 ${c.ok ? 'text-[var(--success)]' : 'text-[var(--text-3)]'}`}>
              {c.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}{c.text}
            </li>
          ))}
        </ul>
        <p className="rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-[13px] text-[var(--text)]">Write this password down and keep it safe. There is no default password and no way to recover it from the app.</p>
        <Button type="submit" size="lg" className="w-full" icon={Key} loading={busy} disabled={!valid}>Create account</Button>
      </form>
    </AuthShell>
  );
}

function LoginRoute() {
  const [info, setInfo] = useState(null); // /license/public
  const [offline, setOffline] = useState(false);
  const [created, setCreated] = useState('');
  const load = React.useCallback(async () => {
    try { setInfo(await apiRequest('/license/public', 'GET')); setOffline(false); }
    catch { setOffline(true); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    // After a restart or a licence change elsewhere, keep the screen honest
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  if (!info) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-page)] text-sm font-medium text-[var(--text-2)]">
        {offline ? 'Cannot reach the NexStaff server. Please restart the app.' : (<><RefreshCw className="mr-2 h-4 w-4 animate-spin text-[var(--primary)]" />Starting...</>)}
      </div>
    );
  }
  if (info.needsActivation) {
    return (
      <AuthShell title="Activate NexStaff" subtitle="This PC needs a license before anyone can sign in.">
        <ActivatePanel info={info} onDone={load} />
      </AuthShell>
    );
  }
  if (info.needsAdminSetup) return <CreateAdminScreen onCreated={async (u) => { setCreated(u); await load(); }} />;
  return <LoginForm info={info} onLicenseChanged={load} createdUsername={created} />;
}

function LoginForm({ info, onLicenseChanged, createdUsername }) {
  const { login, lockedUsername } = useApp();
  const [showLicense, setShowLicense] = useState(false);
  const locked = Boolean(lockedUsername);
  const [username, setUsername] = useState(lockedUsername || createdUsername || '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notice] = useState(readLoginNotice);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('Username and password are required.');
      return;
    }
    setIsSubmitting(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      const offline = err instanceof TypeError;
      setError(offline ? 'Cannot reach the NexStaff server. Please restart the app.' : (err.message || 'Login failed.'));
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell title={locked ? 'Locked' : 'Sign in'} subtitle={locked ? 'Locked — enter password to continue' : 'Enter your administrator credentials to continue.'}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {notice && !error && (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-[var(--success)]/30 bg-[var(--success-soft)] p-3 text-[13px] font-medium text-[var(--success)]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        <ErrorBanner message={error} />
        <Field label="Username">
          <Input type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus={!locked} required />
        </Field>
        <Field label="Password">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus={locked} required />
        </Field>
        <Button type="submit" size="lg" className="w-full" icon={Key} loading={isSubmitting}>
          {isSubmitting ? 'Verifying...' : 'Sign in'}
        </Button>
      </form>
      <div className="mt-6 border-t border-[var(--border)] pt-3 text-center">
        <button type="button" className="text-xs font-medium text-[var(--text-3)] underline hover:text-[var(--text)]" onClick={() => setShowLicense((v) => !v)} aria-expanded={showLicense}>License / machine code</button>
        {showLicense && <div className="mt-3 text-left"><ActivatePanel info={info} onDone={async () => { await onLicenseChanged(); setShowLicense(false); }} /></div>}
      </div>
    </AuthShell>
  );
}

// Forced change-password screen shown while must_change_password = 1
function ForcedPasswordChange() {
  const { user, logout, markPasswordChanged } = useApp();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    setIsSubmitting(true);
    try {
      await apiRequest('/auth/change-password', 'POST', { currentPassword, newPassword });
      markPasswordChanged();
    } catch (err) {
      setError(err.message || 'Failed to update password.');
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell
      title="Change Your Password"
      subtitle={`Signed in as ${user?.username}. You must set a new password before continuing.`}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <ErrorBanner message={error} />
        <Field label="Current password">
          <Input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" autoFocus required />
        </Field>
        <Field label="New password">
          <Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} autoComplete="new-password" required />
        </Field>
        <Field label="Confirm new password">
          <Input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" required />
        </Field>
        <div className="space-y-2 pt-1">
          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
            {isSubmitting ? 'Updating...' : 'Update password'}
          </Button>
          <Button variant="ghost" className="w-full" onClick={logout}>Sign out</Button>
        </div>
      </form>
    </AuthShell>
  );
}

/**
 * Gate component: renders children only for an authenticated user whose password is not flagged for change.
 */
export function AuthGate({ children }) {
  const { authStatus, user } = useApp();

  if (authStatus === 'checking') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-page)] text-sm font-medium text-[var(--text-2)]">
        <RefreshCw className="mr-2 h-4 w-4 animate-spin text-[var(--primary)]" />
        Verifying session...
      </div>
    );
  }
  if (authStatus !== 'authenticated' || !user) return <LoginRoute />;
  if (user.mustChangePassword) return <ForcedPasswordChange />;
  return children;
}
