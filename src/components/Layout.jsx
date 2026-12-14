import React, { useState, useEffect, useCallback } from 'react';
import { useApp } from '../AppContext';
import {
  LayoutDashboard,
  Users,
  CalendarCheck,
  Banknote,
  Landmark,
  SlidersHorizontal,
  Settings,
  Database,
  CheckCircle2,
  AlertCircle,
  Key,
  LogOut,
  ChevronDown,
  CalendarDays,
  PanelLeftClose,
  PanelLeftOpen,
  Clock as ClockIcon,
  Menu
} from 'lucide-react';
import { Modal, Button, Input, Avatar, ThemeToggle, toast } from './Common';
import { apiRequest } from '../config/api';
import { formatTime } from '../utils/formatters';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useLayoutMode } from '../hooks/useLayoutMode';
import { LicenseBanner } from './LicenseBanner';
import { useLicense } from '../hooks/useLicense';

function useUpdateFailureToast() {
  useEffect(() => {
    apiRequest('/admin/update/status').then((st) => {
      const l = st?.lastPush;
      if (l && String(l.state).startsWith('failed') && !sessionStorage.getItem('nx-upd-toast-' + l.at)) {
        sessionStorage.setItem('nx-upd-toast-' + l.at, '1');
        toast(`The update to ${l.version} did not install. Open Settings > About to try again.`, 'error', 0);
      }
    }).catch(() => {});
  }, []);
}

const NAV_SECTIONS = [
  { title: 'Overview', items: [{ id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }] },
  { title: 'People', items: [{ id: 'employees', label: 'Employees', icon: Users }] },
  { title: 'Time', items: [{ id: 'attendance', label: 'Attendance', icon: CalendarCheck }] },
  {
    title: 'Payroll',
    items: [
      { id: 'payroll', label: 'Payroll', icon: Banknote, feature: 'payroll' },
      { id: 'loans', label: 'Loans', icon: Landmark, feature: 'loans' }
    ]
  },
  {
    title: 'System',
    items: [
      { id: 'configuration', label: 'Configuration', icon: SlidersHorizontal },
      { id: 'settings', label: 'Settings', icon: Settings }
    ]
  }
];

const VIEW_META = {};
NAV_SECTIONS.forEach((s) => s.items.forEach((i) => { VIEW_META[i.id] = { section: s.title, label: i.label, nav: i.id }; }));
VIEW_META['employee-profile'] = { section: 'People', label: 'Employee Profile', nav: 'employees' };

const SIDEBAR_KEY = 'nexstaff.sidebar';
const RAIL_QUERY = '(max-width: 1279px)';

function readSidebarPref() {
  try {
    const v = localStorage.getItem(SIDEBAR_KEY);
    return v === 'collapsed' || v === 'expanded' ? v : null;
  } catch {
    return null;
  }
}

// Single-line clock: HH:MM always; seconds and date only on wide screens
function LiveSystemClock() {
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const hm = formatTime(now);
  const withSec = formatTime(now, { seconds: true });
  const dateStr = now.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' });

  return (
    <div className="hidden items-center gap-2 whitespace-nowrap text-[13px] text-[var(--text-2)] md:flex" aria-label="Current time">
      <ClockIcon className="h-4 w-4 text-[var(--text-3)]" aria-hidden="true" />
      <span className="font-medium tabular-nums text-[var(--text)]">
        <span className="min-[1280px]:hidden">{hm}</span>
        <span className="hidden min-[1280px]:inline">{withSec}</span>
      </span>
      <span className="hidden tabular-nums min-[1280px]:inline">{dateStr}</span>
    </div>
  );
}

// 24 past months, current month, 3 future months (plus the selected month, so it never disappears from the list)
const MONTHS_BACK = 24;
const MONTHS_AHEAD = 3;
function getAvailableMonthOptions(selected, short = false) {
  const options = [];
  const today = new Date();
  for (let i = -MONTHS_BACK; i <= MONTHS_AHEAD; i++) {
    const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = d.toLocaleString('en-IN', { month: short ? 'short' : 'long', year: 'numeric' });
    options.push({ value, label: i === 0 && !short ? `${label} (Current)` : label });
  }
  if (/^\d{4}-\d{2}$/.test(selected || '') && !options.some((o) => o.value === selected)) {
    const [y, m] = selected.split('-').map(Number);
    const opt = { value: selected, label: new Date(y, m - 1, 1).toLocaleString('en-IN', { month: short ? 'short' : 'long', year: 'numeric' }) };
    if (selected < options[0].value) options.unshift(opt); else options.push(opt);
  }
  return options;
}

const TAB_ITEMS = ['dashboard', 'attendance', 'employees', 'payroll'];
const MORE_ITEMS = ['loans', 'configuration', 'settings'];
/** Page id -> feature id it needs (pages without an entry are core and always available). */
export const VIEW_FEATURE = { payroll: 'payroll', loans: 'loans' };

/** Sections with the items the plan includes; a section left with no items disappears. */
export const visibleSections = (hasFeature) => NAV_SECTIONS
  .map((s) => ({ ...s, items: s.items.filter((i) => !i.feature || hasFeature(i.feature)) }))
  .filter((s) => s.items.length > 0);

const ALL_ITEMS = NAV_SECTIONS.flatMap((s) => s.items);
const navItem = (id) => ALL_ITEMS.find((i) => i.id === id);

// Phone / tablet navigation (below lg): bottom tab bar with a "More" sheet for the remaining pages.
export function MobileNav() {
  const layout = useLayoutMode();
  const { activeView, setActiveView } = useApp();
  const { hasFeature } = useLicense();
  const [moreOpen, setMoreOpen] = useState(false);
  const tabItems = TAB_ITEMS.filter((id) => !VIEW_FEATURE[id] || hasFeature(VIEW_FEATURE[id]));
  const moreItems = MORE_ITEMS.filter((id) => !VIEW_FEATURE[id] || hasFeature(VIEW_FEATURE[id]));
  const activeNav = VIEW_META[activeView]?.nav || activeView;
  const moreActive = MORE_ITEMS.includes(activeNav);
  const go = (id) => { setMoreOpen(false); setActiveView(id); };
  if (layout !== 'mobile') return null;

  return (
    <>
      <nav className="bottom-nav print:hidden" aria-label="Primary">
        {tabItems.map((id) => {
          const item = navItem(id);
          const Icon = item.icon;
          const isActive = activeNav === id;
          return (
            <button key={id} type="button" onClick={() => go(id)} aria-current={isActive ? 'page' : undefined} className={`bottom-tab ${isActive ? 'is-active' : ''}`}>
              <Icon aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
        <button type="button" onClick={() => setMoreOpen(true)} aria-haspopup="dialog" aria-expanded={moreOpen} className={`bottom-tab ${moreActive ? 'is-active' : ''}`}>
          <Menu aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>
      <Modal isOpen={moreOpen} onClose={() => setMoreOpen(false)} title="More" size="sm">
        <div className="space-y-1">
          {moreItems.map((id) => {
            const item = navItem(id);
            const Icon = item.icon;
            return (
              <button key={id} type="button" onClick={() => go(id)} className={`nav-item !h-12 !text-base ${activeNav === id ? 'is-active' : ''}`}>
                <Icon aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </Modal>
    </>
  );
}

function Logo({ size = 36, gradId = 'nx-logo-bg' }) {
  return (
    <svg width={size} height={size} className="flex-shrink-0" viewBox="0 0 512 512" role="img" aria-label="NexStaff logo">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b7cf6" />
          <stop offset="1" stopColor="#4c3fd0" />
        </linearGradient>
      </defs>
      <rect x="16" y="16" width="480" height="480" rx="112" fill={`url(#${gradId})`} />
      <polygon fill="#fff" points="120,392 120,120 188,120 312,292 312,120 380,120 380,392 312,392 188,220 188,392" />
      <circle cx="388" cy="388" r="92" fill="#4c3fd0" />
      <circle cx="388" cy="388" r="72" fill="#00d2a0" />
      <polyline fill="none" stroke="#fff" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round" points="354,390 378,414 424,360" />
    </svg>
  );
}

export function Sidebar() {
  const layout = useLayoutMode();
  const { activeView, setActiveView } = useApp();
  const { hasFeature } = useLicense();
  const [narrow, setNarrow] = useState(() => (typeof window !== 'undefined' ? window.matchMedia(RAIL_QUERY).matches : false));
  const [pref, setPref] = useState(readSidebarPref);
  const [tip, setTip] = useState(null); // { label, top, left } tooltip for the icon-only rail
  const showTip = (label) => (e) => {
    if (!collapsed) return;
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2, left: r.right + 10 });
  };
  const hideTip = () => setTip(null);

  useEffect(() => {
    const mq = window.matchMedia(RAIL_QUERY);
    const onChange = (e) => setNarrow(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const collapsed = pref ? pref === 'collapsed' : narrow;
  if (layout === 'mobile') return null;

  const toggle = () => {
    const next = collapsed ? 'expanded' : 'collapsed';
    setPref(next);
    try {
      localStorage.setItem(SIDEBAR_KEY, next);
    } catch {
      /* storage unavailable */
    }
  };

  const activeNav = VIEW_META[activeView]?.nav || activeView;

  return (
    <aside className={`sidebar select-none print:hidden ${collapsed ? 'is-rail' : ''}`} aria-label="Primary">
      <div className={`flex h-[60px] flex-none items-center border-b border-[var(--border)] ${collapsed ? 'justify-center' : 'gap-3 px-4'}`}>
        <Logo />
        <div className="brand-text min-w-0">
          <div className="text-base font-semibold leading-tight tracking-tight text-[var(--text)]">NexStaff</div>
          <div className="text-xs font-medium leading-tight text-[var(--primary-text)]">Smart Payroll</div>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-3">
        {visibleSections(hasFeature).map((section) => (
          <div key={section.title}>
            <div className="nav-section">{section.title}</div>
            <div className="space-y-0.5">
              {section.items.map((item) => {
                const Icon = item.icon;
                const isActive = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveView(item.id)}
                    onMouseEnter={showTip(item.label)}
                    onMouseLeave={hideTip}
                    onFocus={showTip(item.label)}
                    onBlur={hideTip}
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    className={`nav-item ${isActive ? 'is-active' : ''}`}
                  >
                    <Icon aria-hidden="true" />
                    <span className="nav-label truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="flex-none space-y-2 border-t border-[var(--border)] p-3">
        <div className={`flex items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 ${collapsed ? 'justify-center px-0' : ''}`} title="System online - SQLite database connected">
          <span className="h-2 w-2 flex-none rounded-full bg-emerald-500" aria-hidden="true" />
          <div className="sidebar-status-text min-w-0">
            <div className="text-[13px] font-medium leading-tight text-[var(--text)]">System online</div>
            <div className="truncate text-xs text-[var(--text-3)]">SQLite connected</div>
          </div>
        </div>
        <button
          type="button"
          onClick={toggle}
          onMouseEnter={showTip(collapsed ? 'Expand sidebar' : 'Collapse sidebar')}
          onMouseLeave={hideTip}
          onFocus={showTip(collapsed ? 'Expand sidebar' : 'Collapse sidebar')}
          onBlur={hideTip}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="nav-item"
        >
          {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
          <span className="nav-label">Collapse</span>
        </button>
      </div>
      {collapsed && tip && (
        <div
          role="tooltip"
          style={{ position: 'fixed', top: tip.top, left: tip.left, transform: 'translateY(-50%)', zIndex: 100 }}
          className="pointer-events-none whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--text)] shadow-[var(--shadow-pop)]"
        >
          {tip.label}
        </div>
      )}
    </aside>
  );
}

export function Header() {
  useUpdateFailureToast();
  const { activeView, selectedMonth, setSelectedMonth, setActiveView, user, logout } = useApp();

  const [isAdminMenuOpen, setIsAdminMenuOpen] = useState(false);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');

  const meta = VIEW_META[activeView] || VIEW_META.dashboard;
  const phone = useMediaQuery('(max-width: 639px)');

  useEffect(() => {
    if (!isAdminMenuOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setIsAdminMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isAdminMenuOpen]);

  const closePasswordModal = useCallback(() => setIsPasswordModalOpen(false), []);

  // Real logout: revokes the server session and returns to the login screen
  const handleLogout = async () => {
    setIsAdminMenuOpen(false);
    await logout();
  };

  // Authoritative Change Password Handler via Backend /api/auth/change-password
  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess('');

    if (!currentPassword) {
      setPasswordError('Current password is required.');
      return;
    }
    if (!newPassword || newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }

    setIsChangingPassword(true);
    try {
      await apiRequest('/auth/change-password', 'POST', { currentPassword, newPassword });

      setPasswordSuccess('Password updated successfully!');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');

      setTimeout(() => {
        setIsPasswordModalOpen(false);
        setPasswordSuccess('');
      }, 1500);
    } catch (err) {
      setPasswordError(err.message || 'Failed to update password.');
    } finally {
      setIsChangingPassword(false);
    }
  };

  const goTo = (view) => {
    setActiveView(view);
    setIsAdminMenuOpen(false);
  };

  return (
    <>
      <header className="app-header relative z-30 flex flex-none items-center justify-between gap-2 px-4 sm:gap-4 sm:px-6 print:hidden">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="lg:hidden"><Logo size={28} gradId="nx-logo-bg-hdr" /></span>
          <span className="hidden text-[var(--text-3)] sm:inline">{meta.section}</span>
          <span className="hidden text-[var(--text-3)] sm:inline" aria-hidden="true">/</span>
          <h2 className="hidden truncate text-base sm:block font-semibold text-[var(--text)]">{meta.label}</h2>
        </div>

        <div className="flex flex-none items-center gap-2 sm:gap-3">
          <LiveSystemClock />
          <div className="hidden h-5 w-px bg-[var(--border)] md:block" aria-hidden="true" />

          {/* Month picker */}
          <label className="relative flex items-center">
            <span className="sr-only">Month</span>
            <CalendarDays className="pointer-events-none absolute left-2.5 h-4 w-4 text-[var(--text-3)]" aria-hidden="true" />
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="control month-select h-9 w-auto cursor-pointer pl-8 pr-2 text-[13px] font-medium"
            >
              {getAvailableMonthOptions(selectedMonth, phone).map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          <ThemeToggle />

          {/* User menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsAdminMenuOpen(!isAdminMenuOpen)}
              aria-label="Account menu"
              title="Account menu"
              aria-haspopup="menu"
              aria-expanded={isAdminMenuOpen}
              className="flex items-center gap-2 rounded-lg p-1 pr-2 transition-colors hover:bg-[var(--surface-2)]"
            >
              <Avatar name={user?.username || 'User'} size={32} />
              <div className="hidden text-left leading-tight lg:block">
                <div className="text-[13px] font-semibold text-[var(--text)]">{user?.username || 'User'}</div>
                <div className="text-xs text-[var(--text-3)]">{user?.role || ''}</div>
              </div>
              <ChevronDown className="hidden h-4 w-4 text-[var(--text-3)] lg:block" aria-hidden="true" />
            </button>

            {isAdminMenuOpen && <div className="fixed inset-0 z-40 cursor-default" onClick={() => setIsAdminMenuOpen(false)} />}

            {isAdminMenuOpen && (
              <div role="menu" className="menu-pop animate-fade-in absolute right-0 z-50 mt-2 w-64 p-2">
                <div className="flex items-center gap-3 border-b border-[var(--border)] px-2 pb-3 pt-1">
                  <Avatar name={user?.username || 'User'} size={40} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[var(--text)]">{user?.username}</div>
                    <span className="badge badge-sm badge-success mt-1">{user?.role}</span>
                  </div>
                </div>
                <div className="space-y-0.5 pt-2">
                  <button type="button" role="menuitem" className="menu-item" onClick={() => goTo('configuration')}>
                    <SlidersHorizontal aria-hidden="true" />
                    <span>Company Configuration</span>
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => goTo('settings')}>
                    <Database aria-hidden="true" />
                    <span>Database Settings</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setIsPasswordModalOpen(true);
                      setPasswordError('');
                      setPasswordSuccess('');
                      setIsAdminMenuOpen(false);
                    }}
                  >
                    <Key aria-hidden="true" />
                    <span>Change Password</span>
                  </button>
                  <div className="my-1 h-px bg-[var(--border)]" />
                  <button type="button" role="menuitem" className="menu-item is-danger" onClick={handleLogout}>
                    <LogOut aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>
      <LicenseBanner />

      <Modal
        isOpen={isPasswordModalOpen}
        onClose={closePasswordModal}
        title="Change Password"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={closePasswordModal}>Cancel</Button>
            <Button type="submit" form="change-password-form" loading={isChangingPassword}>
              {isChangingPassword ? 'Updating...' : 'Update Password'}
            </Button>
          </>
        }
      >
        <form id="change-password-form" onSubmit={handlePasswordChange} className="space-y-4">
          {passwordError && (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-3 text-[13px] font-medium text-[var(--danger)]">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span>{passwordError}</span>
            </div>
          )}
          {passwordSuccess && (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--success)]/30 bg-[var(--success-soft)] p-3 text-[13px] font-medium text-[var(--success)]">
              <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
              <span>{passwordSuccess}</span>
            </div>
          )}
          <div>
            <label className="field-label" htmlFor="cp-current">Current password</label>
            <Input id="cp-current" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Enter current password" autoComplete="current-password" required />
          </div>
          <div>
            <label className="field-label" htmlFor="cp-new">New password</label>
            <Input id="cp-new" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="At least 8 characters" autoComplete="new-password" required />
          </div>
          <div>
            <label className="field-label" htmlFor="cp-confirm">Confirm new password</label>
            <Input id="cp-confirm" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Re-enter new password" autoComplete="new-password" required />
          </div>
        </form>
      </Modal>
    </>
  );
}
