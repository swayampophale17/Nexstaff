import { useState, useMemo, useEffect, useRef } from 'react';
import { useApp } from '../../../src/AppContext';
import { Card, PageHeader, Tabs, KpiCard, Input, Badge, EmptyState } from '../../../src/components/Common';
import { formatTime, formatDateTime, formatMinutes } from '../../../src/utils/formatters';
import { MonthNavButtons, useMonthNav } from './MonthNav';
import { UserCheck, UserX, Clock, Radio, Activity, CheckCircle2, ChevronLeft, ChevronRight } from 'lucide-react';
import { apiRequest } from '../../../src/config/api';
import { useLicense } from '../../../src/hooks/useLicense';
import { prevDay, nextDay, isToday as isTodayStr, formatFeedDate, selectDay, isSameDay, feedSummary } from '../../../src/utils/feedDate';
import { VerifyBadge } from './PunchList';
import { UnmatchedPunchesPanel, ImportHistoryTable } from './AttendanceSections';
import { MusterRoll } from './AttendanceMuster';
import { makeWeeklyOffChecker } from '../../../src/utils/weeklyOff';

const pad2 = (n) => String(n).padStart(2, '0');
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const isPresent = (s) => s === 'Present';
const isHalf = (s) => s === 'Half Day';

function Chip({ tone, count, label }) {
  const cls = {
    success: 'bg-[var(--success-soft)] text-[var(--success)]',
    warning: 'bg-[var(--warning-soft)] text-[var(--warning)]',
    danger: 'bg-[var(--danger-soft)] text-[var(--danger)]'
  }[tone];
  return (
    <span className={`att-chip flex items-center justify-between rounded px-1.5 text-[11px] font-semibold leading-5 ${cls}`} title={`${count} ${label}`}>
      <span>{label}</span><span className="tabular-nums">{count}</span>
    </span>
  );
}

export function AttendanceView() {
  const {
    attendanceRecords = [],
    todaySummary,
    employees = [],
    config,
    admsDeviceStatus,
    refreshAllData,
    setAttendanceMonth,
    selectedMonth,
    setSelectedMonth
  } = useApp() || {};
  const { hasFeature } = useLicense();
  const now = new Date();
  const currentMonthStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const [tab, setTab] = useState('overview');
  const [refreshToken, setRefreshToken] = useState(0);

  const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  // The calendar / muster month is local: the arrows change it in place (only that month is fetched); the top picker still sets the global month
  const [viewMonth, setViewMonth] = useState(selectedMonth || currentMonthStr);
  useEffect(() => { if (selectedMonth) setViewMonth(selectedMonth); }, [selectedMonth]);
  const monthValue = viewMonth;
  const monthNav = useMonthNav({ month: viewMonth, onChange: setViewMonth });
  useEffect(() => { if (setAttendanceMonth) setAttendanceMonth(monthValue); }, [setAttendanceMonth, monthValue]);
  const [yearNum, monthNum] = monthValue.split('-').map(Number);
  const formattedCalendarMonth = new Date(yearNum, monthNum - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
  const firstDayIndex = new Date(yearNum, monthNum - 1, 1).getDay();
  const offset = firstDayIndex === 0 ? 6 : firstDayIndex - 1; // Monday-first

  const isWeeklyOff = useMemo(() => makeWeeklyOffChecker(config?.workingSchedule), [config?.workingSchedule]);

  const monthRecords = useMemo(
    () => attendanceRecords.filter((r) => typeof r.date === 'string' && r.date.startsWith(`${monthValue}-`)),
    [attendanceRecords, monthValue]
  );

  const todayRoster = todaySummary && todaySummary.date === todayStr ? todaySummary : null;

  const calendarGrid = useMemo(() => {
    const byDate = new Map();
    for (const r of monthRecords) {
      const c = byDate.get(r.date) || { present: 0, half: 0, absent: 0 };
      if (isPresent(r.status)) c.present++;
      else if (isHalf(r.status)) c.half++;
      else c.absent++;
      byDate.set(r.date, c);
    }
    const cells = [];
    for (let i = 0; i < offset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const dStr = `${yearNum}-${pad2(monthNum)}-${pad2(d)}`;
      // Today: the server roster (everyone is Absent until the first punch); past days come from stored rows
      const counts = dStr === todayStr && todayRoster
        ? { present: todayRoster.counts.present, half: todayRoster.counts.half, absent: todayRoster.counts.absent }
        : (byDate.get(dStr) || { present: 0, half: 0, absent: 0 });
      cells.push({ day: d, dateStr: dStr, isToday: dStr === todayStr, ...counts });
    }
    return cells;
  }, [monthRecords, offset, daysInMonth, yearNum, monthNum, todayStr, todayRoster]);

  // Activity feed date (default today). Today comes from the live context rows; other days are fetched once (no live patching)
  const [feedDate, setFeedDateRaw] = useState(todayStr);
  const setFeedDate = (d) => setFeedDateRaw((cur) => selectDay(cur, d, todayStr));
  const dateInputRef = useRef(null);
  const openPicker = () => { const el = dateInputRef.current; if (!el) return; try { el.showPicker(); } catch { el.focus(); el.click(); } };
  const feedIsToday = isTodayStr(feedDate, now);
  const [pastRows, setPastRows] = useState({ date: null, rows: [] });
  useEffect(() => {
    if (feedIsToday) return undefined;
    let cancelled = false;
    apiRequest(`/attendance?month=${feedDate.slice(0, 7)}`, 'GET')
      .then((rows) => { if (!cancelled) setPastRows({ date: feedDate, rows: Array.isArray(rows) ? rows.filter((r) => r.date === feedDate) : [] }); })
      .catch(() => { if (!cancelled) setPastRows({ date: feedDate, rows: [] }); });
    return () => { cancelled = true; };
  }, [feedDate, feedIsToday]);
  const todayRecords = useMemo(
    () => (feedIsToday ? attendanceRecords.filter((r) => r.date === todayStr) : (pastRows.date === feedDate ? pastRows.rows : [])),
    [attendanceRecords, todayStr, feedIsToday, feedDate, pastRows]
  );
  const punchEvents = useMemo(() => {
    const events = [];
    for (const r of todayRecords) {
      const emp = employees.find((e) => e.id === r.employee_id || e.employee_code === r.employee_code || e.employeeId === r.employee_code);
      const name = (emp?.name || '').trim() || r.employee_code || 'Employee';
      const real = Array.isArray(r.punches) ? r.punches.filter((p) => !p.ignored && p.label) : [];
      if (real.length > 0) {
        real.forEach((p, i) => events.push({
          key: `${r.id}-${i}`, who: r.employee_id ?? r.employee_code, name, time: String(p.time).slice(0, 5), type: p.label === 'OUT' ? 'Out' : 'In',
          late: p.label === 'IN' && i === 0 ? Number(r.late_minutes) || 0 : 0, method: p.verify_method
        }));
        continue;
      }
      if (r.check_in) events.push({ key: `${r.id}-in`, who: r.employee_id ?? r.employee_code, name, time: r.check_in, type: 'In', late: Number(r.late_minutes) || 0 });
      if (r.check_out) events.push({ key: `${r.id}-out`, who: r.employee_id ?? r.employee_code, name, time: r.check_out, type: 'Out' });
    }
    return events.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  }, [todayRecords, employees]);

  // Server roster: every active non-owner employee on a working day is Absent until their first punch
  const kpis = useMemo(() => {
    const c = todayRoster ? todayRoster.counts : null;
    return {
      ready: Boolean(c),
      present: c ? c.present + c.half : 0,
      absent: c ? c.absent : 0,
      leave: c ? c.leave : 0,
      total: c ? c.total : 0,
      reason: todayRoster ? todayRoster.nonWorkingReason : null
    };
  }, [todayRoster]);

  const refreshAll = async () => {
    setRefreshToken((t) => t + 1);
    if (refreshAllData) await refreshAllData();
  };

  const devStatus = admsDeviceStatus?.status;
  const devLabel = devStatus === 'Connected' ? 'Connected' : devStatus === 'Connecting / Waiting' ? 'Connecting' : 'Disconnected';
  const devTone = devStatus === 'Connected' ? 'success' : devStatus === 'Connecting / Waiting' ? 'warning' : 'danger';

  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'muster', label: 'Muster roll' },
    { id: 'unmatched', label: 'Unmatched' },
    { id: 'imports', label: 'Imports' }
  ];

  return (
    <div className="space-y-6 pb-10">
      <PageHeader
        title="Attendance"
        subtitle="Live punches from the attendance device, monthly calendar and muster roll."
        actions={
          <div className="w-44 max-lg:w-52">
            <Input type="month" value={monthValue} onChange={(e) => e.target.value && setSelectedMonth(e.target.value)} aria-label="Month" />
          </div>
        }
      />

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className={`grid grid-cols-2 gap-3 sm:gap-4 ${hasFeature('leave') ? 'xl:grid-cols-4' : 'xl:grid-cols-3'}`}>
            <KpiCard label="Present today" value={kpis.ready ? kpis.present : '—'} icon={UserCheck} hint={kpis.reason || `of ${kpis.total} active employees`} />
            <KpiCard label="Absent today" value={kpis.ready ? kpis.absent : '—'} icon={UserX} hint={kpis.reason ? `${kpis.reason}: no one is absent` : 'Absent until the first punch'} />
            {hasFeature('leave') && <KpiCard label="On leave today" value={kpis.ready ? kpis.leave : '—'} icon={Clock} hint="Approved leave" />}
            <KpiCard
              label="Device status"
              value={<Badge tone={devTone} dot>{devLabel}</Badge>}
              icon={Radio}
              hint={`Last seen: ${admsDeviceStatus?.lastSeen ? formatDateTime(admsDeviceStatus.lastSeen) : 'Never'}`}
            />
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            <Card
              className="cal-card xl:col-span-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
              title={`Calendar — ${formattedCalendarMonth}`}
              aria-label="Attendance calendar (use the left and right arrow keys to change month)"
              {...monthNav.keyProps}
              actions={
                <>
                <MonthNavButtons nav={monthNav} />
                <div className="hidden items-center gap-3 text-xs text-[var(--text-3)] sm:flex">
                  <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--success)]" />Present</span>
                  <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--warning)]" />Half day</span>
                  <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--danger)]" />Absent</span>
                </div>
                </>
              }
            >
              <div className="att-grid grid grid-cols-7 gap-1.5 text-center text-xs font-medium uppercase tracking-wide text-[var(--text-3)]">
                {WEEKDAYS.map((w) => <div key={w}><span className="wd-full">{w}</span><span className="wd-short" aria-hidden="true">{w[0]}</span></div>)}
              </div>
              <div className="att-grid mt-2 grid grid-cols-7 gap-1.5">
                {calendarGrid.map((item, idx) => {
                  if (!item) return <div key={`b${idx}`} className="min-h-[76px] rounded-lg bg-[var(--surface-2)] opacity-40" />;
                  const weekend = isWeeklyOff(item.dateStr); // configured weekly-off days only
                  return (
                    <button
                      type="button"
                      key={item.dateStr}
                      onClick={() => setFeedDate(item.dateStr)}
                      aria-pressed={isSameDay(item.dateStr, feedDate)}
                      aria-label={`Show activity for ${formatFeedDate(item.dateStr)}`}
                      className={`att-cell flex min-h-[76px] cursor-pointer flex-col items-stretch gap-1 rounded-lg border p-1.5 text-left outline-none transition hover:ring-2 hover:ring-[var(--primary)] focus-visible:ring-2 focus-visible:ring-[var(--primary)] ${
                        isSameDay(item.dateStr, feedDate) ? 'border-[var(--primary)] bg-[var(--primary-soft)] ring-2 ring-[var(--primary)]' : item.isToday ? 'border-[var(--primary)] bg-[var(--surface)]' : weekend ? 'border-[var(--border)] bg-[var(--surface-2)]' : 'border-[var(--border)] bg-[var(--surface)]'
                      }`}
                    >
                      <span className={`text-xs font-semibold ${item.isToday || isSameDay(item.dateStr, feedDate) ? 'text-[var(--primary-text)]' : 'text-[var(--text-2)]'}`}>{item.day}{item.isToday && <span className="att-today ml-1 text-[11px] font-medium uppercase">Today</span>}</span>
                      <div className="space-y-0.5">
                        {item.present > 0 && <Chip tone="success" count={item.present} label="P" />}
                        {item.half > 0 && <Chip tone="warning" count={item.half} label="H" />}
                        {item.absent > 0 && <Chip tone="danger" count={item.absent} label="A" />}
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-2)] sm:hidden" aria-label="Legend">
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--success)]" />P Present</span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--warning)]" />H Half day</span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[var(--danger)]" />A Absent</span>
              </div>
            </Card>

            <Card
              className="[&_.card-title]:font-medium"
              title="Activity feed"
              actions={
                <div className="flex flex-nowrap items-center gap-1">
                  <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => setFeedDate(prevDay(feedDate))} aria-label="Previous day"><ChevronLeft className="h-4 w-4" /></button>
                  <span className="relative">
                    <button type="button" className="btn btn-ghost btn-sm whitespace-nowrap px-2 text-[13px] tabular-nums" onClick={openPicker} aria-label="Pick feed date">{formatFeedDate(feedDate)}</button>
                    <input
                      ref={dateInputRef} type="date" tabIndex={-1} aria-hidden="true" value={feedDate} max={todayStr}
                      className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
                      onChange={(e) => e.target.value && setFeedDate(e.target.value)}
                    />
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => setFeedDate(nextDay(feedDate))} disabled={feedIsToday} aria-label="Next day"><ChevronRight className="h-4 w-4" /></button>
                  {feedIsToday ? <Badge tone="success" size="sm" dot>Live</Badge> : <button type="button" className="hit-x relative text-xs font-medium text-[var(--primary-text)] hover:underline" onClick={() => setFeedDate(todayStr)}>Today</button>}
                </div>
              }
            >
              {punchEvents.length === 0 ? (
                <EmptyState icon={Activity} title={feedIsToday ? 'No activity today' : `No punches on ${formatFeedDate(feedDate)}`} description={feedIsToday ? 'Check-ins appear here as the device pushes them.' : 'No punches were recorded for this date.'} />
              ) : (
                <>
                <p className="mb-1 text-xs text-[var(--text-3)]" data-testid="feed-summary">{feedSummary(punchEvents)}</p>
                <ul className="max-h-[640px] divide-y divide-[var(--border)] overflow-y-auto pr-1 [scrollbar-width:thin]" data-testid="feed-list">
                  {punchEvents.map((ev) => (
                    <li key={ev.key} className="flex flex-col gap-1 py-2.5 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
                        <span className="min-w-0 truncate font-medium text-[var(--text)]" title={ev.name}>{ev.name}</span>
                      </span>
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-6 text-xs text-[var(--text-2)]">
                        <VerifyBadge method={ev.method} />
                        <span className="min-w-0 break-words font-mono">{formatTime(ev.time)} • {ev.type}{ev.late > 0 ? ` • late mark ${formatMinutes(ev.late)}` : ''}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                </>
              )}
            </Card>
          </div>
        </div>
      )}

      {tab === 'muster' && (
        <MusterRoll records={attendanceRecords} employees={employees} monthValue={monthValue} todayStr={todayStr} onMonthChange={setViewMonth} />
      )}


      {tab === 'unmatched' && <UnmatchedPunchesPanel refreshToken={refreshToken} onReprocessed={refreshAll} />}

      {tab === 'imports' && (
        <div className="space-y-6">
          <ImportHistoryTable refreshToken={refreshToken} />
        </div>
      )}
    </div>
  );
}
