import React, { useEffect, useState } from 'react';
import { apiRequest } from './config/api';
import { AppProvider, useApp } from './AppContext';
import { Sidebar, Header, MobileNav, VIEW_FEATURE } from './components/Layout';
import { JobsBar } from './components/JobsBar';
import { ToastHost, toast } from './components/Common';
import { Dashboard } from '../features/dashboard/frontend/Dashboard';
import { useScrollReset } from './hooks/useScrollReset';
import { useLayoutMode } from './hooks/useLayoutMode';
import { EmployeesView } from '../features/employees/frontend/EmployeesView';
import { EmployeeProfileView } from '../features/employees/frontend/EmployeeProfileView';
import { AttendanceView } from '../features/attendance/frontend/AttendanceView';
import { PayrollView } from '../features/payroll/frontend/PayrollView';
import { LoansView } from '../features/loans/frontend/LoansView';
import { ConfigurationView } from '../features/configuration/frontend/ConfigurationView';
import { AuthGate } from '../features/auth/frontend/LoginView';
import { SettingsView } from '../features/settings/frontend/SettingsView';
import { LockScreen } from './components/LockScreen';
import { useLicense } from './hooks/useLicense';

// One-time "Updated to X" notice after an upgrade
function UpdatedToast() {
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    apiRequest('/system/version').then((v) => { if (v?.upgradeNotice) setNotice(v.upgradeNotice); }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => { setNotice(null); apiRequest('/system/version/notice-seen', 'POST').catch(() => {}); }, 12000);
    return () => clearTimeout(t);
  }, [notice]);
  if (!notice) return null;
  const close = () => { setNotice(null); apiRequest('/system/version/notice-seen', 'POST').catch(() => {}); };
  return (
    <div role="status" className="animate-fade-in fixed left-4 right-4 top-[calc(72px+env(safe-area-inset-top))] z-50 sm:left-auto sm:right-6 flex items-center gap-3 rounded-lg border border-[var(--success)] bg-[var(--success-soft)] px-4 py-3 text-sm font-medium text-[var(--success)] shadow-[var(--shadow-pop)]">
      <span>Updated to {notice.to}{notice.from ? ` (from ${notice.from})` : ''}</span>
      <button type="button" onClick={close} className="rounded text-xs font-semibold underline">Dismiss</button>
    </div>
  );
}

function AppContent() {
  const { activeView, selectedEmployeeId, setActiveView } = useApp();
  // Payroll manages its own key (list vs review); other views reset to top / restore the list position
  useScrollReset(activeView === 'payroll' ? null : activeView === 'employee-profile' ? `employee-profile:${selectedEmployeeId}` : activeView);

  useEffect(() => {
    try { sessionStorage.removeItem('nexstaff.notice'); } catch { /* storage unavailable */ }
  }, []);

  // A page the plan does not include (direct navigation, a stale link, a licence change while it is open) goes back to the dashboard
  const { hasFeature } = useLicense();
  const needed = VIEW_FEATURE[activeView];
  const denied = Boolean(needed) && !hasFeature(needed);
  useEffect(() => {
    if (!denied) return;
    setActiveView('dashboard');
    toast('Not included in your plan', 'info');
  }, [denied, setActiveView]);

  useEffect(() => {
    document.title = "NexStaff — Smart Payroll";
  }, []);

  const renderView = () => {
    if (denied) return <Dashboard />;
    switch (activeView) {
      case 'dashboard':
        return <Dashboard />;
      case 'employees':
        return <EmployeesView />;
      case 'employee-profile':
        return <EmployeeProfileView employeeId={selectedEmployeeId} onBack={() => setActiveView('employees')} />;
      case 'attendance':
        return <AttendanceView />;
      case 'payroll':
        return <PayrollView />;
      case 'loans':
        return <LoansView />;
      case 'configuration':
        return <ConfigurationView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <Dashboard />;
    }
  };

  return (
    <div className="flex h-screen h-dvh bg-[#f0f2f5] font-sans antialiased overflow-hidden text-gray-800">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <Header />
        <UpdatedToast />
        <ToastHost />
        <JobsBar />
        <main className="app-main flex-1 overflow-y-auto p-8 [scrollbar-gutter:stable]">
          <div className="mx-auto w-full max-w-[1680px]">{renderView()}</div>
        </main>
        <MobileNav />
      </div>
    </div>
  );
}

// Locked license: after sign-in the app shows only the lock screen (activate a new license / export your data)
function LicenseGate() {
  const { license, locked } = useLicense();
  if (locked && license) return <LockScreen license={license} />;
  return <AppContent />;
}

export default function App() {
  useLayoutMode(); // sets html[data-layout] so the login screen is responsive too
  return (
    <AppProvider>
      <AuthGate>
        <LicenseGate />
      </AuthGate>
    </AppProvider>
  );
}
