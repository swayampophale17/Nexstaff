import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useLicense, hasFeatureNow } from './hooks/useLicense';
import { apiRequest, getApiBaseUrl, getAuthToken, getCurrentBootId, getStoredBootId, sseQuery, setAuthToken, clearAuthToken } from './config/api';
import { decideStartupMode } from './utils/startupAuth';
import { setTimeFormat } from './utils/formatters';
import { parseAttendancePdf } from '../features/attendance/frontend/attendanceCore';
import { createSingleFlight, createDebounce } from './utils/refreshGuard';
import { publishAttendance } from './hooks/attendanceHub';
import { patchAttendanceRecords, patchTodaySummary, isDayEvent } from './utils/attendanceLive';
import { finiteOr, nextEmployeeCode, monthToStartDate } from './utils/appHelpers';

const AppContext = createContext();

const defaultConfig = {
  companyName: 'NexStaff — Smart Payroll',
  paidLeavePerMonth: 2,
  halfDayLeaveEnabled: true,
  paidLeaveCarryForward: false,
  halfDayUsesPaidLeave: true,
  dailySalaryMethod: 'Calendar Days',
  customDenominator: 30,
  fullDayDeductionRate: 1.0,
  halfDayDeductionRate: 0.5,
  deductionMethod: 'Fixed Amount',
  fullDayDeductionAmount: 500,
  halfDayDeductionAmount: 250,
  // Statutory Taxes (Disabled)
  pfEnabled: false,
  pfRateEmployee: 12.0,
  pfRateEmployer: 12.0,
  pfWageCeiling: 1500000,
  esicEnabled: false,
  esicRateEmployee: 0.75,
  esicRateEmployer: 3.25,
  esicWageLimit: 2100000,
  ptEnabled: false,
  ptSlabConfig: 'Standard',
  lwfEnabled: false,
  lwfAmountEmployee: 2000,
  lwfAmountEmployer: 4000,
  tdsEnabled: false,
  timeFormat: '12h',
  workingSchedule: {
    Monday: { enabled: true, mode: 'Full Day' },
    Tuesday: { enabled: true, mode: 'Full Day' },
    Wednesday: { enabled: true, mode: 'Full Day' },
    Thursday: { enabled: true, mode: 'Full Day' },
    Friday: { enabled: true, mode: 'Full Day' },
    Saturday: { enabled: true, mode: 'Full Day' },
    Sunday: { enabled: false, mode: 'Off' }
  }
};

// Maps the snake_case configuration row from the API to the camelCase UI config.
// Saved zeros are preserved (only missing / non-numeric values fall back to defaults).
function mapConfigFromApi(d) {
  const flag = (v, dflt) => (v === undefined || v === null ? dflt : v !== 0 && v !== false);
  const denominator = finiteOr(d.custom_denominator, 30);
  let schedule = defaultConfig.workingSchedule;
  try {
    schedule = typeof d.working_schedule === 'string'
      ? JSON.parse(d.working_schedule)
      : (d.working_schedule || defaultConfig.workingSchedule);
  } catch (e) {
    schedule = defaultConfig.workingSchedule;
  }
  return {
    companyName: d.company_name || defaultConfig.companyName,
    paidLeavePerMonth: finiteOr(d.paid_leave_per_month, defaultConfig.paidLeavePerMonth),
    halfDayLeaveEnabled: Boolean(d.half_day_leave_enabled),
    paidLeaveCarryForward: Boolean(d.paid_leave_carry_forward),
    halfDayUsesPaidLeave: d.half_day_uses_paid_leave === undefined || d.half_day_uses_paid_leave === null ? true : Boolean(d.half_day_uses_paid_leave),
    dailySalaryMethod: d.daily_salary_method || 'Fixed 30 Days',
    customDenominator: denominator > 0 ? denominator : 30,
    fullDayDeductionRate: finiteOr(d.full_day_deduction_rate, defaultConfig.fullDayDeductionRate),
    halfDayDeductionRate: finiteOr(d.half_day_deduction_rate, defaultConfig.halfDayDeductionRate),
    deductionMethod: d.deduction_method || 'Fixed Amount',
    fullDayDeductionAmount: finiteOr(d.full_day_deduction_amount, defaultConfig.fullDayDeductionAmount),
    halfDayDeductionAmount: finiteOr(d.half_day_deduction_amount, defaultConfig.halfDayDeductionAmount),
    pfEnabled: flag(d.pf_enabled, true),
    pfRateEmployee: finiteOr(d.pf_rate_employee, defaultConfig.pfRateEmployee),
    pfRateEmployer: finiteOr(d.pf_rate_employer, defaultConfig.pfRateEmployer),
    pfWageCeiling: finiteOr(d.pf_wage_ceiling, defaultConfig.pfWageCeiling),
    esicEnabled: flag(d.esic_enabled, true),
    esicRateEmployee: finiteOr(d.esic_rate_employee, defaultConfig.esicRateEmployee),
    esicRateEmployer: finiteOr(d.esic_rate_employer, defaultConfig.esicRateEmployer),
    esicWageLimit: finiteOr(d.esic_wage_limit, defaultConfig.esicWageLimit),
    ptEnabled: flag(d.pt_enabled, true),
    ptSlabConfig: d.pt_slab_config || 'Standard',
    lwfEnabled: Boolean(d.lwf_enabled),
    lwfAmountEmployee: finiteOr(d.lwf_amount_employee, defaultConfig.lwfAmountEmployee),
    lwfAmountEmployer: finiteOr(d.lwf_amount_employer, defaultConfig.lwfAmountEmployer),
    tdsEnabled: flag(d.tds_enabled, true),
    autoLockMinutes: finiteOr(d.auto_lock_minutes, 10),
    timeFormat: setTimeFormat(d.time_format), // shared formatters read the setting; 12h unless the DB says 24h
    workingSchedule: schedule
  };
}

const skipNotInPlan = (e) => { if (e?.code === 'feature_not_in_plan') return null; throw e; };

export function AppProvider({ children }) {
  const [activeView, setActiveView] = useState('dashboard');

  // Authentication state: 'checking' (validating stored token) | 'unauthenticated' | 'authenticated'
  const [authStatus, setAuthStatus] = useState(getAuthToken() ? 'checking' : 'unauthenticated');
  const [user, setUser] = useState(null);
  const [lockedUsername, setLockedUsername] = useState(''); // non-empty while the screen is locked (session ended locally, not signed out)
  const userRef = useRef(null);
  const now = new Date();
  const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [selectedMonth, setSelectedMonth] = useState(currentMonthStr);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState(null);
  const [payrollReviewOrigin, setPayrollReviewOrigin] = useState(null); // { employeeId, name, tab, month } when the review was opened from a profile
  const [profileRestore, setProfileRestore] = useState(null); // { employeeId, tab, month } for the profile to reopen on Back from that review
  const [payrollReviewCode, setPayrollReviewCode] = useState(null); // employee code to open in Payroll > Review (set by the profile)

  // Authoritative State from SQLite REST API
  const [config, setConfigState] = useState(defaultConfig);
  const [employees, setEmployees] = useState([]);
  const employeesRef = useRef([]);
  employeesRef.current = employees;
  const [loans, setLoans] = useState([]);
  const [loanRepayments, setLoanRepayments] = useState([]);
  const [devices, setDevices] = useState([]);
  const [importHistory, setImportHistory] = useState([]);
  const [attendanceRecords, setAttendanceRecords] = useState([]);
  const [rawPunches, setRawPunches] = useState([]);
  // Today's roster computed by the server: Absent until the first punch (owners / inactive excluded)
  const [todaySummary, setTodaySummary] = useState(null);
  
  // Real-Time Physical ADMS Attendance Device State
  const [admsDeviceStatus, setAdmsDeviceStatus] = useState({
    deviceName: null,
    ipAddress: null,
    serialNumber: null,
    status: 'Connecting / Waiting',
    lastSeen: null,
    lastSeenFormatted: 'Never',
    lastRequestType: null,
    lastPunch: null,
    protocol: 'ADMS',
    serverPort: null
  });

  // Active Payroll State (Persisted in SQLite)
  const [currentPayroll, setCurrentPayroll] = useState(null);
  const [currentPayrollItems, setCurrentPayrollItems] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  // 1. Fetch All Authoritative Data from Backend API on Mount & Month Change
  const attendanceMonthRef = useRef(null);
  const isAppReadyRef = useRef(false);
  const doRefresh = useCallback(async () => {
    setIsLoading(true);
    try {
      // Attendance is loaded per month: the selected month, the month shown in the attendance view, and the current month (dashboard 'today')
      const nowD = new Date();
      const thisMonth = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}`;
      const attMonths = [...new Set([selectedMonth, attendanceMonthRef.current, thisMonth].filter(Boolean))];
      const [empData, configData, loansData, devData, admsData, attParts, payrollRes, todayData] = await Promise.all([
        apiRequest('/employees?include_inactive=true', 'GET'),
        apiRequest('/configurations', 'GET'),
        hasFeatureNow('loans') ? apiRequest('/loans', 'GET').catch(skipNotInPlan) : null,
        apiRequest('/devices', 'GET'),
        apiRequest('/devices/adms-status', 'GET').catch(() => null),
        Promise.all(attMonths.map(m => apiRequest(`/attendance?month=${m}`, 'GET'))),
        hasFeatureNow('payroll') ? apiRequest(`/payroll?month=${selectedMonth}`, 'GET').catch(skipNotInPlan) : null,
        apiRequest('/attendance/today', 'GET').catch(() => null)
      ]);
      if (todayData && todayData.date) setTodaySummary(todayData);
      const attData = attParts.every(Array.isArray) ? attParts.flat() : null;

      // Employees
      if (Array.isArray(empData)) {
        setEmployees(empData.map(e => ({
          ...e,
          employeeId: e.employee_code,
          joiningDate: e.joining_date,
          currentSalary: e.current_salary,
          relievingDate: e.relieving_date || ''
        })));
      }

      // Configuration
      if (configData && configData.company_name) {
        setConfigState(mapConfigFromApi(configData));
      }

      // Loans
      if (loansData && Array.isArray(loansData.loans)) {
        setLoans(loansData.loans.map(l => ({
          ...l,
          employeeId: l.employee_id,
          loanNumber: l.loan_number,
          originalAmount: l.original_amount,
          monthlyDeduction: l.monthly_deduction,
          amountRepaid: l.amount_repaid
        })));
        setLoanRepayments(loansData.repayments || []);
      } else if (loansData === null) {
        setLoans([]); setLoanRepayments([]); // Loans not in the plan (data stays in the database)
      }

      // Devices
      if (Array.isArray(devData)) {
        setDevices(devData.map(d => ({
          ...d,
          deviceName: d.device_name,
          deviceType: d.device_type,
          ipAddress: d.ip_address,
          lastSync: d.last_sync
        })));
      }

      // Real-Time ADMS Device Status
      if (admsData && admsData.status) {
        setAdmsDeviceStatus(admsData);
      }

      // Attendance Records
      if (attData) {
        setAttendanceRecords(attData);
      }

      // Active Payroll for Selected Month
      if (payrollRes && payrollRes.header) {
        setCurrentPayroll(payrollRes.header);
        setCurrentPayrollItems(payrollRes.items || []);
      } else {
        setCurrentPayroll(null);
        setCurrentPayrollItems([]);
      }
    } catch (err) {
      console.warn('API Data Fetch Notice:', err.message);
    } finally {
      setIsLoading(false);
    }
  }, [selectedMonth]);

  // Single-flight: a refresh requested mid-flight runs once more afterwards, never in parallel.
  const doRefreshRef = useRef(doRefresh);
  doRefreshRef.current = doRefresh;
  const refreshAllData = useMemo(() => createSingleFlight(() => doRefreshRef.current()), []);
  // A changed licence (import, renewal) changes what is visible: reload the data without a restart
  const { features: licFeatures } = useLicense();
  const featKey = licFeatures ? licFeatures.join(',') : '';
  const lastFeatKey = useRef(featKey);
  useEffect(() => {
    if (lastFeatKey.current === featKey) return;
    lastFeatKey.current = featKey;
    if (isAppReadyRef.current) refreshAllData();
  }, [featKey, refreshAllData]);
  // Re-fetch when the selected month changes (doRefresh identity changes with it)
  const firstRefreshRef = useRef(true);
  useEffect(() => {
    if (firstRefreshRef.current) { firstRefreshRef.current = false; return; }
    if (isAppReadyRef.current) refreshAllData();
  }, [doRefresh, refreshAllData]);

  // A new calendar day starts "everyone absent" again: re-fetch when the local date changes (midnight, PC wake-up)
  useEffect(() => {
    const dateKey = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
    let last = dateKey();
    const t = setInterval(() => {
      const k = dateKey();
      if (k !== last) { last = k; if (isAppReadyRef.current) refreshAllData(); }
    }, 30000);
    return () => clearInterval(t);
  }, [refreshAllData]);

  // Startup: browser resumes its sessionStorage token (F5 keeps the login); Electron resumes only a reload of the
  // same launch (matching bootId), otherwise the password is asked on every start.
  useEffect(() => {
    if (!getAuthToken()) return;
    const mode = decideStartupMode({
      hasToken: true, storedBootId: getStoredBootId(), bootId: getCurrentBootId(), isElectron: !!window.nexstaff
    });
    let cancelled = false;
    const toLogin = () => { clearAuthToken(); setUser(null); setAuthStatus('unauthenticated'); };
    apiRequest('/auth/me', 'GET')
      .then((me) => {
        if (cancelled) return;
        if (mode === 'resume') {
          setUser(me);
          setAuthStatus('authenticated');
          return;
        }
        setLockedUsername((me && me.username) || '');
        apiRequest('/auth/logout', 'POST').catch(() => {}).finally(() => clearAuthToken());
        setUser(null);
        setAuthStatus('unauthenticated');
      })
      .catch(() => { if (!cancelled) toLogin(); });
    return () => { cancelled = true; };
  }, []);

  // Any 401 from the API (expired/revoked session) returns the app to the login screen
  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setAuthStatus('unauthenticated');
    };
    window.addEventListener('nexstaff:unauthorized', onUnauthorized);
    return () => window.removeEventListener('nexstaff:unauthorized', onUnauthorized);
  }, []);

  const login = async (username, password) => {
    const res = await apiRequest('/auth/login', 'POST', { username, password });
    setLockedUsername('');
    setAuthToken(res.token);
    setUser(res.user);
    setAuthStatus('authenticated');
    return res.user;
  };

  const dropSession = () => {
    clearAuthToken();
    setUser(null);
    setAuthStatus('unauthenticated');
    setActiveView('dashboard');
    // Drop cached business data so nothing lingers in memory after sign-out
    setEmployees([]);
    setLoans([]);
    setLoanRepayments([]);
    setDevices([]);
    setAttendanceRecords([]);
    setTodaySummary(null);
    setCurrentPayroll(null);
    setCurrentPayrollItems([]);
  };

  const logout = async () => {
    try {
      await apiRequest('/auth/logout', 'POST');
    } catch (e) {
      // Token may already be invalid; clear locally regardless
    }
    setLockedUsername('');
    dropSession();
  };

  // Lock: forget the token and cached data, show the sign-in screen with the username prefilled
  const lockScreen = useCallback(() => {
    if (!userRef.current) return;
    setLockedUsername(userRef.current.username || '');
    dropSession();
  }, []);

  userRef.current = user;
  const autoLockMinutes = config.autoLockMinutes;
  useEffect(() => {
    if (authStatus !== 'authenticated') return undefined;
    let last = Date.now();
    let lastTouch = 0;
    const onActivity = () => {
      last = Date.now();
      if (last - lastTouch > 20000) {
        lastTouch = last;
        apiRequest('/auth/touch', 'POST').catch(() => {});
      }
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    const timer = setInterval(() => {
      if (autoLockMinutes > 0 && Date.now() - last > autoLockMinutes * 60000) lockScreen();
    }, 5000);
    const offShown = window.nexstaff?.onWindowShown?.(lockScreen);
    return () => {
      events.forEach((e) => window.removeEventListener(e, onActivity));
      clearInterval(timer);
      if (offShown) offShown();
    };
  }, [authStatus, autoLockMinutes, lockScreen]);

  const markPasswordChanged = () => {
    setUser(prev => (prev ? { ...prev, mustChangePassword: false } : prev));
  };

  const isAppReady = authStatus === 'authenticated' && user && !user.mustChangePassword;
  isAppReadyRef.current = Boolean(isAppReady);

  // The attendance view reports which month it is showing so that month gets loaded too
  const setAttendanceMonth = useCallback((m) => {
    if (attendanceMonthRef.current === m) return;
    attendanceMonthRef.current = m;
    if (!isAppReadyRef.current) return;
    // Fetch ONLY that month and merge it in: no full refresh, so the views keep their state and scroll position
    apiRequest(`/attendance?month=${m}`, 'GET')
      .then((rows) => {
        if (!Array.isArray(rows) || attendanceMonthRef.current !== m) return;
        setAttendanceRecords((prev) => [...prev.filter((r) => !(typeof r.date === 'string' && r.date.startsWith(`${m}-`))), ...rows]);
      })
      .catch((e) => console.warn('Attendance month load notice:', e.message));
  }, []);

  useEffect(() => {
    if (!isAppReady) return;
    refreshAllData();

    // Only non-punch changes (employees, payroll, bulk imports...) use this; punches never trigger a refresh
    const scheduleRefresh = createDebounce(() => refreshAllData(), 150);
    let eventSource;
    let statusTimerRef = null;
    try {
      const baseUrl = getApiBaseUrl();
      const sseUrl = `${baseUrl}/events?${sseQuery()}`;

      eventSource = new EventSource(sseUrl);

      // A punch only patches what it touches: that employee-day in the cached rows, that employee in the
      // present/absent lists (and the counts), and any open calendar cell (via the hub). No refetch, no loader.
      eventSource.addEventListener('attendance_punch', (evt) => {
        try { publishAttendance({ type: 'punch', ...JSON.parse(evt.data) }); } catch (e) { /* ignore malformed frame */ }
      });

      eventSource.addEventListener('attendance:updated', (evt) => {
        let data = null;
        try { data = JSON.parse(evt.data); } catch (e) { return; }
        if (isDayEvent(data)) {
          setAttendanceRecords((prev) => patchAttendanceRecords(prev, data));
          setTodaySummary((prev) => patchTodaySummary(prev, data, employeesRef.current.find((x) => x.id === data.employee_id)));
          publishAttendance(data);
        } else if (data && data.live) {
          // import summary of a small live push: its days were already announced one by one
        } else {
          scheduleRefresh(); // bulk import / rules changed / new day: a real resync is needed
        }
      });

      eventSource.addEventListener('adms:status-updated', (evt) => {
        try {
          const data = JSON.parse(evt.data);
          if (data && data.status) {
            setAdmsDeviceStatus(data);
          }
        } catch (e) {}
      });

      eventSource.addEventListener('device:status-changed', (evt) => {
        try {
          const data = JSON.parse(evt.data);
          if (data && data.status) {
            setAdmsDeviceStatus(data);
          }
        } catch (e) {}
        scheduleRefresh();
      });

      eventSource.addEventListener('employees:updated', () => {
        scheduleRefresh();
      });

      // Machine sync command progress (queued / sent / done): the employee panel listens for this
      eventSource.addEventListener('adms:commands-updated', () => {
        window.dispatchEvent(new CustomEvent('nexstaff:adms-commands'));
      });

      eventSource.addEventListener('payroll:updated', () => {
        scheduleRefresh();
      });

      // Safety net next to SSE: poll the persisted device status every 15 s
      const statusTimer = setInterval(() => {
        apiRequest('/devices/adms-status', 'GET')
          .then((d) => { if (d && d.status) setAdmsDeviceStatus(d); })
          .catch(() => {});
      }, 15000);
      statusTimerRef = statusTimer;

      // EventSource reconnects by itself (the server asks for 1 s); after a gap, resync what is on screen
      let dropped = false;
      eventSource.onerror = () => { dropped = true; };
      eventSource.onopen = () => {
        if (!dropped) return;
        dropped = false;
        scheduleRefresh();
        publishAttendance({ type: 'resync' });
      };
    } catch (e) {
      console.warn('SSE subscription notice:', e.message);
    }

    return () => {
      if (eventSource) eventSource.close();
      if (statusTimerRef) clearInterval(statusTimerRef);
      scheduleRefresh.cancel();
    };
  }, [refreshAllData, isAppReady]);

  // Time format ('12h' | '24h') is stored in the configurations table so every PC shares it.
  const saveTimeFormat = async (value) => {
    const updated = await apiRequest('/configurations', 'PUT', { time_format: value === '24h' ? '24h' : '12h' });
    if (updated && updated.company_name) setConfigState(mapConfigFromApi(updated));
    return updated;
  };

  // Save Configuration to SQLite
  const setConfig = async (newConfig) => {
    try {
      const updated = await apiRequest('/configurations', 'PUT', {
        company_name: newConfig.companyName,
        paid_leave_per_month: newConfig.paidLeavePerMonth,
        half_day_leave_enabled: newConfig.halfDayLeaveEnabled ? 1 : 0,
        paid_leave_carry_forward: newConfig.paidLeaveCarryForward ? 1 : 0,
        half_day_uses_paid_leave: newConfig.halfDayUsesPaidLeave === false ? 0 : 1,
        daily_salary_method: newConfig.dailySalaryMethod,
        custom_denominator: newConfig.customDenominator,
        working_schedule: typeof newConfig.workingSchedule === 'object' ? JSON.stringify(newConfig.workingSchedule) : newConfig.workingSchedule,
        full_day_deduction_rate: newConfig.fullDayDeductionRate,
        half_day_deduction_rate: newConfig.halfDayDeductionRate,
        deduction_method: newConfig.deductionMethod,
        full_day_deduction_amount: newConfig.fullDayDeductionAmount,
        half_day_deduction_amount: newConfig.halfDayDeductionAmount,
        pf_enabled: newConfig.pfEnabled !== undefined ? (newConfig.pfEnabled ? 1 : 0) : 1,
        pf_rate_employee: newConfig.pfRateEmployee,
        pf_rate_employer: newConfig.pfRateEmployer,
        pf_wage_ceiling: newConfig.pfWageCeiling,
        esic_enabled: newConfig.esicEnabled !== undefined ? (newConfig.esicEnabled ? 1 : 0) : 1,
        esic_rate_employee: newConfig.esicRateEmployee,
        esic_rate_employer: newConfig.esicRateEmployer,
        esic_wage_limit: newConfig.esicWageLimit,
        pt_enabled: newConfig.ptEnabled !== undefined ? (newConfig.ptEnabled ? 1 : 0) : 1,
        pt_slab_config: newConfig.ptSlabConfig,
        lwf_enabled: newConfig.lwfEnabled !== undefined ? (newConfig.lwfEnabled ? 1 : 0) : 0,
        lwf_amount_employee: newConfig.lwfAmountEmployee,
        lwf_amount_employer: newConfig.lwfAmountEmployer,
        tds_enabled: newConfig.tdsEnabled !== undefined ? (newConfig.tdsEnabled ? 1 : 0) : 1
      });
      if (updated && updated.company_name) {
        setConfigState(mapConfigFromApi(updated));
      }
      return updated;
    } catch (err) {
      console.error('Failed to save configuration to backend SQLite:', err);
      throw err;
    }
  };

  // 2. Authoritative API Mutations
  const addEmployee = async (empData) => {
    const providedCode = String(empData.employeeId || empData.employee_code || '').trim();
    let code = providedCode;
    if (!code) {
      // Compute from ALL employees (including inactive) so codes never collide
      let all = employees;
      try {
        const fresh = await apiRequest('/employees?include_inactive=true', 'GET');
        if (Array.isArray(fresh)) all = fresh;
      } catch (e) {
        // fall back to the cached list
      }
      code = nextEmployeeCode(all);
    }
    const payload = {
      employee_code: code,
      name: empData.name,
      department: empData.department,
      designation: empData.designation,
      joining_date: empData.joiningDate || empData.joining_date || null,
      phone: empData.phone || '',
      current_salary: finiteOr(empData.currentSalary ?? empData.current_salary, 0),
      employee_type: empData.employee_type || empData.employeeType || 'Staff'
    };
    const relieving = empData.relievingDate !== undefined ? empData.relievingDate : empData.relieving_date;
    if (relieving) payload.relieving_date = relieving;
    const created = await apiRequest('/employees', 'POST', payload);
    await refreshAllData();
    return created;
  };

  const updateEmployee = async (id, updatedData) => {
    const payload = {
      name: updatedData.name,
      department: updatedData.department,
      designation: updatedData.designation,
      phone: updatedData.phone,
      current_salary: updatedData.currentSalary !== undefined ? updatedData.currentSalary : updatedData.current_salary
    };
    const joining = updatedData.joiningDate !== undefined ? updatedData.joiningDate : updatedData.joining_date;
    if (joining !== undefined) payload.joining_date = joining || null; // joining date is optional: empty clears it
    if (updatedData.employee_type) payload.employee_type = updatedData.employee_type;
    // Only touch status / relieving date when the caller provided them
    if (updatedData.status) payload.status = updatedData.status;
    const relieving = updatedData.relievingDate !== undefined ? updatedData.relievingDate : updatedData.relieving_date;
    if (relieving !== undefined) payload.relieving_date = relieving || null;
    const updated = await apiRequest(`/employees/${id}`, 'PUT', payload);
    await refreshAllData();
    return updated;
  };

  const deleteEmployee = async (id) => {
    const res = await apiRequest(`/employees/${id}`, 'DELETE');
    await refreshAllData();
    return res;
  };

  const addLoan = async (loanData) => {
    // employee_id must be the numeric employees.id (the API also tolerates an employee_code)
    const payload = {
      employee_id: loanData.employeeId ?? loanData.employee_id,
      original_amount: finiteOr(loanData.originalAmount ?? loanData.original_amount, 0),
      monthly_deduction: finiteOr(loanData.monthlyDeduction ?? loanData.monthly_deduction, 0),
      start_date: loanData.startDate || loanData.start_date || monthToStartDate(loanData.startMonth) || monthToStartDate(selectedMonth),
      notes: loanData.notes || ''
    };
    const created = await apiRequest('/loans', 'POST', payload);
    await refreshAllData();
    return created;
  };

  const addDevice = async (deviceData) => {
    const payload = {
      device_name: deviceData.deviceName || deviceData.device_name,
      device_type: deviceData.deviceType || deviceData.device_type,
      ip_address: deviceData.ipAddress || deviceData.ip_address,
      port: deviceData.port || 4370
    };
    const created = await apiRequest('/devices', 'POST', payload);
    await refreshAllData();
    return created;
  };

  const deleteDevice = async (deviceId) => {
    await apiRequest(`/devices/${deviceId}`, 'DELETE');
    await refreshAllData();
  };

  const syncDeviceNow = async (device) => {
    const res = await apiRequest(`/devices/${device.id}/sync`, 'POST');
    await refreshAllData();
    return res;
  };

  const handlePdfUpload = async (pdfText, fileName = 'attendance.pdf') => {
    const res = await parseAttendancePdf(pdfText, fileName);
    await refreshAllData();
    return res;
  };

  // Authoritative Backend Payroll Trigger
  const generatePayrollRun = async (targetMonth = selectedMonth) => {
    const res = await apiRequest('/payroll/generate', 'POST', { month: targetMonth });
    if (res && res.header) {
      setCurrentPayroll(res.header);
      setCurrentPayrollItems(res.items || []);
    }
    return res;
  };

  const finalizePayrollRun = async () => {
    if (!currentPayroll) return null;
    const res = await apiRequest(`/payroll/${currentPayroll.id}/finalize`, 'POST', { finalizedBy: user?.username || 'Admin' });
    await refreshAllData();
    return res;
  };

  return (
    <AppContext.Provider
      value={{
        user,
        authStatus,
        lockedUsername,
        login,
        logout,
        markPasswordChanged,
        activeView,
        setActiveView,
        selectedMonth,
        setSelectedMonth,
        selectedEmployeeId,
        setSelectedEmployeeId,
        payrollReviewCode,
        setPayrollReviewCode,
        payrollReviewOrigin,
        setPayrollReviewOrigin,
        profileRestore,
        setProfileRestore,
        config,
        setConfig,
        saveTimeFormat,
        employees,
        addEmployee,
        updateEmployee,
        deleteEmployee,
        loans,
        addLoan,
        loanRepayments,
        devices,
        admsDeviceStatus,
        addDevice,
        deleteDevice,
        syncDeviceNow,
        importHistory,
        attendanceRecords,
        todaySummary,
        setAttendanceMonth,
        handlePdfUpload,
        currentPayroll,
        currentPayrollItems,
        generatePayrollRun,
        finalizePayrollRun,
        isLoading,
        refreshAllData
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  return useContext(AppContext);
}
