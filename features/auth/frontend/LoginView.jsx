import React, { useState, useEffect } from 'react';
import { ShieldCheck, Key, AlertCircle, CheckCircle2, RefreshCw, Users, CalendarCheck, Banknote } from 'lucide-react';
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

function LoginRoute() {
  return <LoginForm />;
}

function LoginForm() {
  const { login, lockedUsername } = useApp();
  const locked = Boolean(lockedUsername);
  const [username, setUsername] = useState(lockedUsername || '');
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
