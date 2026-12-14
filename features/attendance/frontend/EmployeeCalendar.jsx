import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Card, Button, Badge, Modal, Select, Textarea, Input } from '../../../src/components/Common';
import { PunchList } from './PunchList';
import { apiRequest } from '../../../src/config/api';
import { formatIndianCurrency, formatDuration, formatMinutes, formatTime } from '../../../src/utils/formatters';
import { MonthNavButtons, useMonthNav } from './MonthNav';
import { useAttendanceLive } from '../../../src/hooks/attendanceHub';
import { patchDayCell, mergeFreshDay } from '../../../src/utils/attendanceLive';
import { useLicense } from '../../../src/hooks/useLicense';
import { DAY_KINDS, kindOfStatus, summarizeDays, leaveChangeWarning, previewBalances } from '../../payroll/frontend/reviewCore';

const BASE_STATUSES = ['Present', 'Half Day', 'Absent', 'On Duty', 'Outstation', 'Holiday'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const toneVar = (t) => (t === 'neutral' ? '--border-strong' : `--${t}`);
const softVar = (t) => (t === 'neutral' ? '--surface-2' : `--${t}-soft`);
const hhmm = (v) => (v ? String(v).slice(0, 5) : '');
const tm = (v) => (v ? formatTime(v) : '');
const hrs = (v) => formatDuration(v);

export const CALENDAR_CSS = `
.rv-root { --duty: #0f766e; --duty-soft: #ccfbf1; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .rv-root { --duty: #2dd4bf; --duty-soft: rgba(45,212,191,.15); } }
:root[data-theme="dark"] .rv-root { --duty: #2dd4bf; --duty-soft: rgba(45,212,191,.15); }
`;

const DayCell = React.memo(function DayCell({ day, onOpen }) {
  const { hasFeature } = useLicense();
  const showLeave = hasFeature('leave'), showMoney = hasFeature('payroll');
  const kind = kindOfStatus(day.effective_status);
  const { tone } = DAY_KINDS[kind];
  const quiet = kind === 'off' || kind === 'future' || kind === 'na' || kind === 'left';
  const adj = day.adjustment;
  const hasTimes = day.check_in || day.check_out;
  const style = {
    borderLeft: `4px ${kind === 'future' ? 'dashed' : 'solid'} var(${toneVar(tone)})`,
    background: quiet ? 'var(--surface-2)' : `var(${softVar(tone)})`,
    opacity: kind === 'na' || kind === 'left' ? 0.55 : 1,
    outline: day.missing_punch ? '2px solid var(--warning)' : undefined,
    outlineOffset: day.missing_punch ? '-2px' : undefined,
  };
  return (
    <button
      type="button"
      onClick={() => onOpen(day)}
      title={day.notes?.join('; ') || undefined}
      aria-label={`${day.date} ${day.effective_status}`}
      className="cal-cell flex min-h-[104px] min-w-0 cursor-pointer flex-col gap-0.5 rounded-[var(--radius)] border border-[var(--border)] p-1.5 text-left text-[11px] leading-tight hover:border-[var(--primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
      style={style}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-[13px] font-semibold text-[var(--text)]">{Number(day.date.slice(8))}</span>
        {adj && (
          <span
            className="cal-detail whitespace-nowrap rounded px-1 fs-min text-[10px] font-semibold"
            style={{ color: 'var(--primary-text)', background: 'var(--primary-soft)' }}
            title={adj.approval_status === 'Approved' ? 'Edited by an adjustment' : `Adjustment ${adj.approval_status}`}
          >
            {'✎'} {adj.approval_status === 'Approved' ? 'Edited' : adj.approval_status}
          </span>
        )}
      </div>
      <div className="truncate font-semibold" style={{ color: quiet ? 'var(--text-2)' : `var(${toneVar(tone)})` }}>
        <span className="cal-full">{day.effective_status}</span>
        <span className="cal-short" aria-hidden="true">{String(day.effective_status || '').split(/s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</span>
      </div>
      {hasTimes && <div className="cal-detail tabular-nums text-[var(--text-2)]">{tm(day.check_in) || '--'}{' – '}{tm(day.check_out) || '--'}</div>}
      {day.worked_hours > 0 && <div className="cal-detail tabular-nums text-[var(--text-2)]">{hrs(day.worked_hours)}</div>}
      {day.late_minutes > 0 && <div className="cal-detail tabular-nums" style={{ color: 'var(--warning)' }}>Late mark {formatMinutes(day.late_minutes)}</div>}
      {day.missing_punch && (
        <div className="cal-detail w-fit rounded px-1 fs-min text-[10px] font-semibold" style={{ color: 'var(--warning)', background: 'var(--warning-soft)' }}>
          {'⚠'} Missing punch
        </div>
      )}
      {showLeave && day.quota_covered > 0 && (
        <div className="cal-detail mt-auto w-fit rounded px-1 fs-min text-[10px] font-semibold" style={{ color: 'var(--primary-text)', background: 'var(--primary-soft)' }}>
          Paid leave{day.quota_covered < 1 ? (day.quota_covered === 0.5 ? ' ½' : ` ${day.quota_covered}`) : ''}
        </div>
      )}
      {showMoney && day.deduction_paise > 0 && <div className="cal-detail tabular-nums font-medium" style={{ color: 'var(--danger)', marginTop: day.quota_covered > 0 ? 0 : 'auto' }}>-{formatIndianCurrency(day.deduction_paise)}</div>}
    </button>
  );
});

function Legend() {
  const { hasFeature } = useLicense();
  const items = ['present', 'half', 'absent', 'leave', 'holiday', 'duty', 'off', 'future'].filter((k) => k !== 'leave' || hasFeature('leave'));
  return (
    <div className="cal-legend mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-[var(--text-2)]" aria-label="Legend">
      {items.map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <span
            className="h-3 w-3 rounded-sm border"
            style={{ background: `var(${softVar(DAY_KINDS[k].tone)})`, borderColor: `var(${toneVar(DAY_KINDS[k].tone)})`, borderStyle: k === 'future' ? 'dashed' : 'solid' }}
          />
          {DAY_KINDS[k].label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3 w-3 rounded-sm" style={{ outline: '2px solid var(--warning)', outlineOffset: '-2px' }} />{'⚠'} Missing punch
      </span>
      <span className="inline-flex items-center gap-1.5"><span style={{ color: 'var(--primary-text)' }}>{'✎'}</span> Edited</span>
    </div>
  );
}

function Totals({ days }) {
  const { hasFeature } = useLicense();
  const t = useMemo(() => summarizeDays(days), [days]);
  return (
    <div className="mt-3 flex flex-wrap gap-2 text-[12px]">
      <Badge tone="success">Present {t.present}</Badge>
      <Badge tone="warning">Half day {t.half}</Badge>
      <Badge tone="danger">Absent {t.absent}</Badge>
      {hasFeature('leave') && <Badge tone="info">Leave {t.leave}</Badge>}
      <Badge tone="primary">Holiday {t.holiday}</Badge>
      {t.duty > 0 && <Badge tone="neutral">On duty {t.duty}</Badge>}
      <Badge tone="neutral">Weekly off {t.off}</Badge>
      <Badge tone="neutral">Worked {hrs(t.workedHours)}</Badge>
      <Badge tone="warning">Late mark {formatMinutes(t.lateMinutes)}</Badge>
      {t.missingPunch > 0 && <Badge tone="warning">{'⚠'} Missing punch {t.missingPunch}</Badge>}
      {t.edited > 0 && <Badge tone="primary">{'✎'} Edited {t.edited}</Badge>}
      {hasFeature('payroll') && <Badge tone="danger">Day deductions {formatIndianCurrency(t.deductionPaise)}</Badge>}
    </div>
  );
}

function Fact({ label, value }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase text-[var(--text-3)]">{label}</div>
      <div className="truncate text-[13px] font-medium tabular-nums">{value}</div>
    </div>
  );
}

/** Dialog for one day: every punch, what the engine decided and (while the payslip is a Draft) the change-status form. */
function DayDialog({ day, employeeId, leaveTypes, leaveBalances, canEdit, isAdmin, onClose, onSaved }) {
  const { hasFeature } = useLicense();
  const [status, setStatus] = useState('Present');
  const [reason, setReason] = useState('');
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const leaveWarning = day ? leaveChangeWarning(leaveBalances, status, day.effective_status) : null;
  const preview = day ? previewBalances(leaveBalances, day.effective_status, status) : [];

  useEffect(() => {
    if (!day) return;
    const known = BASE_STATUSES.includes(day.effective_status) || leaveTypes.some((l) => l.name === day.effective_status);
    setStatus(known ? day.effective_status : 'Present');
    setReason(''); setCheckIn(hhmm(day.check_in)); setCheckOut(hhmm(day.check_out)); setError('');
  }, [day, leaveTypes]);

  const submit = async () => {
    if (!reason.trim()) { setError('A reason is required.'); return; }
    setBusy(true); setError('');
    try {
      const body = { employee_id: employeeId, date: day.date, status, reason: reason.trim() };
      if (isAdmin) body.approval_status = 'Approved'; // an administrator's change applies immediately
      if (checkIn) body.check_in = checkIn;
      if (checkOut) body.check_out = checkOut;
      await apiRequest('/attendance/adjustments', 'POST', body);
      await onSaved();
    } catch (e) {
      setError(e?.message || 'Could not save the change.');
    } finally {
      setBusy(false);
    }
  };

  const adj = day?.adjustment;
  return (
    <Modal
      isOpen={Boolean(day)}
      onClose={onClose}
      size="lg"
      title={day ? `${day.date} (${day.weekday})` : 'Day'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</Button>
          {canEdit && <Button loading={busy} onClick={submit}>Save change</Button>}
        </>
      )}
    >
      {day && (
        <div className="space-y-4 text-[13px]">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact label="Status" value={day.effective_status} />
            <Fact label="In - Out" value={`${tm(day.check_in) || '--'} - ${tm(day.check_out) || '--'}`} />
            <Fact label="Worked" value={day.worked_hours > 0 ? hrs(day.worked_hours) : '-'} />
            {hasFeature('payroll') && <Fact label="Deduction" value={day.deduction_paise > 0 ? `-${formatIndianCurrency(day.deduction_paise)}` : '-'} />}
            {hasFeature('leave') && day.quota_covered > 0 && <Fact label="Paid leave used" value={`${day.quota_covered} day`} />}
            <Fact label="Late mark" value={day.late_minutes > 0 ? formatMinutes(day.late_minutes) : '-'} />
            <Fact label="Scheduled" value={day.scheduled ? `${day.scheduled.start} - ${day.scheduled.end}` : 'Off'} />
            {day.holiday && <Fact label="Holiday" value={day.holiday.name} />}
          </div>
          {day.missing_punch && (
            <p style={{ color: 'var(--warning)' }}>{'⚠'} Missing punch: an odd number of punches, so only complete IN/OUT pairs were counted.</p>
          )}
          {day.notes?.length > 0 && <p className="text-[var(--text-2)]">{day.notes.join('; ')}</p>}
          {adj && (
            <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[var(--text-2)]">
              {'✎'} {adj.approval_status === 'Approved' ? 'Edited' : `Adjustment ${adj.approval_status}`}: set to <strong className="text-[var(--text)]">{adj.status}</strong>
              {adj.reason ? ` - ${adj.reason}` : ''}{adj.approved_by || adj.requested_by ? ` (${adj.approved_by || adj.requested_by})` : ''}
            </p>
          )}

          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">Punches</div>
            {day.punches?.length > 0
              ? <PunchList punches={day.punches} className="text-[13px]" />
              : <p className="text-[var(--text-3)]">No punches recorded for this day.</p>}
          </div>

          {canEdit ? (
            <div className="space-y-3 border-t border-[var(--border)] pt-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-3)]">Change status</div>
              <label className="block">
                <span className="mb-1 block font-medium">Status</span>
                <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                  {BASE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  {leaveTypes.length > 0 && (
                    <optgroup label="Leave types">
                      {leaveTypes.map((l) => <option key={l.id || l.name} value={l.name}>{l.name}</option>)}
                    </optgroup>
                  )}
                </Select>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block"><span className="mb-1 block font-medium">In (optional)</span><Input type="time" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} /></label>
                <label className="block"><span className="mb-1 block font-medium">Out (optional)</span><Input type="time" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label>
              </div>
              <label className="block">
                <span className="mb-1 block font-medium">Reason (required)</span>
                <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} invalid={Boolean(error) && !reason.trim()} />
              </label>
              {leaveWarning && <p role="alert" className="rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] p-2 text-[12px] font-medium text-[var(--text)]">{leaveWarning}</p>}
              {preview.length > 0 && leaveTypes.some((l) => l.name === status) && (
                <p className="text-[12px] text-[var(--text-2)]">
                  After this change: {preview.filter((b) => b.name === status).map((b) => `${b.name} used ${b.used}, remaining ${b.remaining}`).join('')}
                </p>
              )}
              {!isAdmin && <p className="text-[12px] text-[var(--text-3)]">This will be sent as a request for an administrator to approve.</p>}
              {error && <p className="text-[var(--danger)]" role="alert">{error}</p>}
            </div>
          ) : (
            <p className="border-t border-[var(--border)] pt-3 text-[12px] text-[var(--text-3)]">This payslip is finalized, so the day can no longer be changed.</p>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Shared by the payroll review page and the employee profile: colour-coded month calendar, day dialog (punches + change status), legend and totals. */
export function EmployeeCalendar({ title = 'Attendance calendar', month, days, employeeId, leaveTypes, leaveBalances, canEdit, isAdmin, onSaved, nav: navProp, loading = false }) {
  const [openDay, setOpenDay] = useState(null);
  const globalNav = useMonthNav();
  const nav = navProp === undefined ? globalNav : navProp; // null = fixed month, no arrows
  const lead = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    return (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday-first
  }, [month]);

  const saved = async () => {
    setOpenDay(null);
    await onSaved();
  };

  return (
    <Card
      title={title || new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' })}
      actions={(
        <div className="flex items-center gap-2">
          {loading && <span className="text-[12px] text-[var(--text-3)]" role="status" aria-live="polite">Loading...</span>}
          {nav && <MonthNavButtons nav={nav} />}
        </div>
      )}
      className={`cal-card mb-4 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] ${loading ? "opacity-60 transition-opacity" : ""}`}
      aria-label="Attendance calendar (use the left and right arrow keys to change month)"
      {...(nav ? nav.keyProps : {})}
    >
      <div className="flex flex-col">
      <Legend />
      <div className="cal-grid grid grid-cols-7 gap-1.5" style={{ minHeight: 560 }} aria-busy={loading}>
        {WEEK.map((w) => <div key={w} className="px-1 text-[11px] font-semibold uppercase text-[var(--text-3)]"><span className="wd-full">{w}</span><span className="wd-short" aria-hidden="true">{w[0]}</span></div>)}
        {Array.from({ length: lead }).map((_, i) => <div key={`l${i}`} />)}
        {days.map((d) => <DayCell key={d.date} day={d} onOpen={setOpenDay} />)}
      </div>
      </div>
      <Totals days={days} />
      <DayDialog
        day={openDay}
        employeeId={employeeId}
        leaveTypes={leaveTypes}
        leaveBalances={leaveBalances}
        canEdit={canEdit && !['Left', 'Before joining'].includes(openDay?.effective_status)}
        isAdmin={isAdmin}
        onClose={() => setOpenDay(null)}
        onSaved={saved}
      />
    </Card>
  );
}

/** Profile variant: loads the employee's day breakdown for any month itself and re-fetches after a change. */
export function EmployeeMonthCalendar({ month: initialMonth, employeeId, isAdmin, onChanged }) {
  const { hasFeature } = useLicense();
  const [viewMonth, setViewMonth] = useState(initialMonth);
  const [data, setData] = useState(null);
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const nav = useMonthNav({ month: viewMonth, onChange: setViewMonth }); // local: never touches the app-wide month

  useEffect(() => { setViewMonth(initialMonth); }, [initialMonth]);

  // Live punches: patch that one day's cell from the event, then quietly fetch the authoritative copy of just that day
  const dataRef = useRef(null);
  dataRef.current = data;
  useAttendanceLive(null, null, (evt) => {
    const cur = dataRef.current;
    const m = evt.date.slice(0, 7);
    if (!cur || cur.month !== m || String(cur.employee.id) !== String(evt.employee_id)) return;
    setData((d) => (d && d.month === m ? { ...d, days: patchDayCell(d.days, evt) } : d));
    apiRequest(`/payroll/${m}/employee/${encodeURIComponent(employeeId)}`, 'GET')
      .then((r) => setData((d) => (d && r && d.month === r.month ? {
        ...d,
        days: mergeFreshDay(d.days, r.days, evt.date),
        leaveBalances: JSON.stringify(d.leaveBalances) === JSON.stringify(r.leaveBalances) ? d.leaveBalances : r.leaveBalances
      } : d)))
      .catch(() => {});
  }, () => setTick((t) => t + 1));
  useEffect(() => {
    let alive = true;
    apiRequest(`/payroll/${viewMonth}/employee/${encodeURIComponent(employeeId)}`, 'GET')
      .then((r) => { if (alive) { setData(r); setError(''); } })
      .catch((e) => { if (alive) setError(e?.message || 'Could not load the calendar.'); });
    return () => { alive = false; };
  }, [viewMonth, employeeId, tick]);
  useEffect(() => {
    if (!hasFeature('leave')) { setLeaveTypes([]); return; }
    apiRequest('/configurations/leave-types', 'GET').then((r) => setLeaveTypes(Array.isArray(r) ? r : [])).catch(() => setLeaveTypes([]));
  }, [hasFeature('leave')]);

  const saved = async () => {
    setTick((t) => t + 1);
    if (onChanged) await onChanged();
  };
  if (error && !data) return <p className="text-[13px] text-[var(--danger)]" role="alert">{error}</p>;
  if (!data) return <div className="text-[13px] text-[var(--text-3)]" style={{ minHeight: 560 }}>Loading calendar...</div>;
  const loading = data.month !== viewMonth; // previous month stays visible (dimmed) until the new one arrives
  return (
    <>
      <style>{CALENDAR_CSS}</style>
      <div className="rv-root">
        {error && <p className="mb-2 text-[13px] text-[var(--danger)]" role="alert">{error}</p>}
        <EmployeeCalendar title={null} month={data.month} days={data.days} employeeId={data.employee.id} leaveTypes={leaveTypes} leaveBalances={data.leaveBalances} canEdit isAdmin={isAdmin} onSaved={saved} nav={nav} loading={loading} />
      </div>
    </>
  );
}
