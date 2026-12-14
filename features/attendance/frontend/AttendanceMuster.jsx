import { useEffect, useMemo, useState } from 'react';
import { Card, FilterBar, Select, Input, Button, Badge, EmptyState, exportCsv } from '../../../src/components/Common';
import { Download, Search, Users } from 'lucide-react';
import { formatTime, formatMinutes, formatDate } from '../../../src/utils/formatters';
import { MonthNavButtons, useMonthNav } from './MonthNav';
import { MissingPunchBadge, PunchList } from './PunchList';
import { useApp } from '../../../src/AppContext';
import { makeWeeklyOffChecker } from '../../../src/utils/weeklyOff';
import { apiRequest } from '../../../src/config/api';
import { useLicense } from '../../../src/hooks/useLicense';

const pad2 = (n) => String(n).padStart(2, '0');

function statusCode(status) {
  if (status === 'Present') return 'P';
  if (status === 'Half Day') return 'H';
  if (status === 'Leave' || status === 'Unpaid Leave') return 'L';
  if (status === 'Absent') return 'A';
  return status ? '•' : '–';
}

const CODE_STYLE = {
  P: 'text-[var(--success)] bg-[var(--success-soft)]',
  H: 'text-[var(--warning)] bg-[var(--warning-soft)]',
  A: 'text-[var(--danger)] bg-[var(--danger-soft)]',
  L: 'text-[var(--info)] bg-[var(--info-soft)]',
  '•': 'text-[var(--text-2)] bg-[var(--surface-2)]',
  '–': 'text-[var(--text-3)]'
};

/** Employee x day grid for one month: P / H / A / L / dash, weekly-off days shaded, sticky name column. */
export function MusterRoll({ records, employees, monthValue, todayStr, onMonthChange }) {
  const [empFilter, setEmpFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(null);
  const { config, todaySummary } = useApp() || {};
  const { hasFeature } = useLicense();
  const nav = useMonthNav(onMonthChange ? { month: monthValue, onChange: onMonthChange } : undefined);

  const [yearNum, monthNum] = monthValue.split('-').map(Number);
  const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
  const isWeeklyOff = useMemo(() => makeWeeklyOffChecker(config?.workingSchedule), [config?.workingSchedule]);
  const days = useMemo(() => Array.from({ length: daysInMonth }, (_, i) => {
    const d = i + 1;
    const dt = new Date(yearNum, monthNum - 1, d);
    return { d, dateStr: `${yearNum}-${pad2(monthNum)}-${pad2(d)}`, weekend: isWeeklyOff(`${yearNum}-${pad2(monthNum)}-${pad2(d)}`), dow: dt.toLocaleString('en-IN', { weekday: 'narrow' }) };
  }), [yearNum, monthNum, daysInMonth, isWeeklyOff]);

  const departments = useMemo(
    () => [...new Set(employees.map((e) => e.department).filter(Boolean))].sort(),
    [employees]
  );

  // Today has no stored Absent row yet (written at 00:05): show the live roster's Absent as A
  const todayAbsent = useMemo(
    () => (todaySummary && todaySummary.date === todayStr ? new Set(todaySummary.people.absent.map((p) => p.id)) : new Set()),
    [todaySummary, todayStr]
  );

  // Past working days with no stored row are Absent: ask the same day breakdown the profile and payroll use
  const [derived, setDerived] = useState({ month: null, map: new Map() });
  const empIdsKey = useMemo(() => employees.map((e) => e.id).filter((v) => v != null).join(','), [employees]);
  useEffect(() => {
    let cancelled = false;
    const ids = empIdsKey ? empIdsKey.split(',') : [];
    const timer = setTimeout(async () => {
      const map = new Map();
      let next = 0;
      const worker = async () => {
        while (!cancelled && next < ids.length) {
          const id = ids[next++];
          try {
            const res = await apiRequest(`/payroll/${monthValue}/employee/${encodeURIComponent(id)}`, 'GET');
            const set = new Set((res?.days || []).filter((d) => d.effective_status === 'Absent' && d.date <= todayStr).map((d) => d.date));
            map.set(String(id), set);
          } catch { /* keep the dash for this employee */ }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (!cancelled) setDerived({ month: monthValue, map });
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [empIdsKey, monthValue, todayStr, records]);

  const grid = useMemo(() => {
    const derivedAbsent = derived.month === monthValue ? derived.map : new Map();
    const byKey = new Map();
    for (const r of records) {
      if (typeof r.date !== 'string' || !r.date.startsWith(`${monthValue}-`)) continue;
      const v = { status: r.status, late: Number(r.late_minutes) || 0, missing: Number(r.missing_punch) === 1, punches: r.punches || [], in: r.check_in, out: r.check_out };
      if (r.employee_id != null) byKey.set(`id:${r.employee_id}|${r.date}`, v);
      if (r.employee_code) byKey.set(`c:${r.employee_code}|${r.date}`, v);
    }
    const q = query.trim().toLowerCase();
    return employees
      .filter((e) => (!empFilter || String(e.id) === empFilter) && (!deptFilter || e.department === deptFilter))
      .filter((e) => !q || (e.name || '').toLowerCase().includes(q) || String(e.employee_code || e.employeeId || '').toLowerCase().includes(q))
      .map((e) => {
        const code = e.employee_code || e.employeeId;
        const cells = days.map((day) => {
          let st = byKey.get(`id:${e.id}|${day.dateStr}`) ?? (code ? byKey.get(`c:${code}|${day.dateStr}`) : undefined);
          if (!st && day.dateStr === todayStr && todayAbsent.has(e.id)) st = { status: 'Absent' };
          let inferred = false;
          if (!st && derivedAbsent.get(String(e.id))?.has(day.dateStr)) { st = { status: 'Absent' }; inferred = true; }
          return { inferred, c: statusCode(st?.status), late: st?.late || 0, missing: st?.missing || false, punches: st?.punches || [], status: st?.status, in: st?.in, out: st?.out };
        });
        const count = (c) => cells.filter((x) => x.c === c).length;
        return { emp: e, code, cells: cells.map((x) => x.c), full: cells, lates: cells.map((x) => x.late), lateTotal: cells.reduce((a, x) => a + x.late, 0), P: count('P'), H: count('H'), A: count('A'), L: count('L') };
      })
      .sort((a, b) => (a.emp.name || '').localeCompare(b.emp.name || ''));
  }, [records, employees, monthValue, empFilter, deptFilter, query, days, todayAbsent, todayStr, derived]);

  const handleExport = () => {
    const columns = [
      { key: 'name', header: 'Employee' },
      { key: 'code', header: 'Code' },
      ...days.map((day) => ({ key: `d${day.d}`, header: String(day.d) })),
      { key: 'P', header: 'Present' }, { key: 'H', header: 'Half days' }, { key: 'A', header: 'Absent' }, { key: 'L', header: 'Leave' },
      { key: 'late', header: 'Late mark (h m)' }, { key: 'lateMin', header: 'Late mark (minutes)' }
    ];
    const rows = grid.map((g) => {
      const row = { name: g.emp.name, code: g.code || '', P: g.P, H: g.H, A: g.A, L: g.L, late: g.lateTotal > 0 ? formatMinutes(g.lateTotal) : '', lateMin: g.lateTotal };
      days.forEach((day, i) => { row[`d${day.d}`] = g.cells[i]; });
      return row;
    });
    exportCsv(`muster-roll-${monthValue}.csv`, columns, rows);
  };

  return (
    <Card padded={false} className="outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]" aria-label="Muster roll (use the left and right arrow keys to change month)" {...nav.keyProps}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-[var(--border)] p-4">
        <div className="flex items-center gap-2">
          <span className="min-w-[120px] text-sm font-semibold text-[var(--text)]">{new Date(yearNum, monthNum - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' })}</span>
          <MonthNavButtons nav={nav} />
        </div>
        <FilterBar>
          <div className="w-52"><Input icon={Search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or code" aria-label="Search name or code" /></div>
          <Select className="w-44" value={empFilter} onChange={(e) => setEmpFilter(e.target.value)} aria-label="Employee">
            <option value="">All employees</option>
            {employees.map((e) => <option key={e.id} value={String(e.id)}>{e.name}</option>)}
          </Select>
          <Select className="w-44" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Department">
            <option value="">All departments</option>
            {departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </Select>
        </FilterBar>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <div className="hidden items-center gap-1.5 text-xs text-[var(--text-3)] md:flex">
            <Badge tone="success" size="sm">P</Badge>Present
            <Badge tone="warning" size="sm">H</Badge>Half
            <Badge tone="danger" size="sm">A</Badge>Absent
            {hasFeature('leave') && <><Badge tone="info" size="sm">L</Badge>Leave</>}
            <MissingPunchBadge />
          </div>
          {hasFeature('export_excel') && <Button size="sm" variant="secondary" icon={Download} onClick={handleExport} disabled={grid.length === 0}>Export CSV</Button>}
        </div>
      </div>

      {grid.length === 0 ? (
        <EmptyState icon={Users} title="No employees match" description="Adjust the filters to see the muster roll." />
      ) : (
        <div className="max-h-[70vh] overflow-auto">
          <table className="border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-30 min-w-[180px] border-b border-r border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-left font-semibold text-[var(--text-2)]">Employee</th>
                {days.map((day) => (
                  <th
                    key={day.d}
                    className={`sticky top-0 z-20 min-w-[30px] border-b border-[var(--border)] px-1 py-1.5 text-center font-medium ${day.dateStr === todayStr ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'bg-[var(--surface-2)] text-[var(--text-2)]'}`}
                  >
                    <div>{day.d}</div>
                    <div className="fs-min text-[10px] font-normal text-[var(--text-3)]">{day.dow}</div>
                  </th>
                ))}
                {['P', 'H', 'A', 'L'].map((k) => (
                  <th key={k} className="sticky top-0 z-20 min-w-[34px] border-b border-l border-[var(--border)] bg-[var(--surface-2)] px-1 py-2 text-center font-semibold text-[var(--text-2)] first:border-l-0">{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.map((g) => (
                <tr key={g.emp.id ?? g.code} className="group">
                  <td className="sticky left-0 z-10 border-b border-r border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 group-hover:bg-[var(--surface-hover)]">
                    <div className="flex items-center gap-1.5 truncate font-medium text-[var(--text)]">{g.emp.name}{g.emp.employee_type === 'Owner' && <Badge tone="info" size="sm">Owner</Badge>}</div>
                    <div className="font-mono fs-min text-[10px] text-[var(--text-3)]">{g.code || '—'}{g.lateTotal > 0 ? ` · late mark ${formatMinutes(g.lateTotal)}` : ''}</div>
                  </td>
                  {g.cells.map((c, i) => {
                    const f = g.full[i];
                    const hasDetail = f.punches.length > 0 || f.missing;
                    const title = [f.inferred ? 'Absent: no punch recorded' : null, g.lates[i] > 0 ? `Late mark: ${formatMinutes(g.lates[i])}` : null, f.missing ? 'Missing punch' : null,
                      f.punches.length ? f.punches.map((p) => (p.ignored ? `(ignored ${formatTime(p.time)})` : `${p.label} ${formatTime(p.time)}`)).join(', ') : null]
                      .filter(Boolean).join(' | ') || undefined;
                    return (
                      <td key={days[i].d} className={`border-b border-[var(--border)] p-0.5 text-center ${days[i].weekend ? 'bg-[var(--surface-2)]' : ''}`}>
                        <button
                          type="button"
                          disabled={!hasDetail}
                          aria-label={`${g.emp.name}, ${days[i].dateStr}: ${f.status || 'no record'}`}
                          onClick={() => setDetail({ name: g.emp.name, date: days[i].dateStr, ...f })}
                          title={title}
                          className={`muster-btn relative inline-flex h-6 w-6 items-center justify-center rounded text-[11px] font-semibold ${CODE_STYLE[c]} ${f.missing ? 'ring-2 ring-[var(--warning)]' : ''} ${hasDetail ? 'cursor-pointer' : 'cursor-default'}`}
                        >
                          {c}
                          {g.lates[i] > 0 && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />}
                        </button>
                      </td>
                    );
                  })}
                  <td className="border-b border-l border-[var(--border)] px-1 text-center font-semibold tabular-nums text-[var(--success)]">{g.P}</td>
                  <td className="border-b border-[var(--border)] px-1 text-center font-semibold tabular-nums text-[var(--warning)]">{g.H}</td>
                  <td className="border-b border-[var(--border)] px-1 text-center font-semibold tabular-nums text-[var(--danger)]">{g.A}</td>
                  <td className="border-b border-[var(--border)] px-1 text-center font-semibold tabular-nums text-[var(--info)]">{g.L}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {detail && (
        <div className="flex flex-wrap items-start justify-between gap-4 border-t border-[var(--border)] bg-[var(--surface-2)] p-4 text-xs">
          <div>
            <div className="font-semibold text-[var(--text)]">{detail.name} - {formatDate(detail.date)}</div>
            <div className="mt-1 flex items-center gap-2 text-[var(--text-2)]">
              {detail.status}{detail.in ? ` - ${detail.in} to ${detail.out || '--'}` : ''}
              {detail.missing && <MissingPunchBadge />}
            </div>
          </div>
          <PunchList punches={detail.punches} />
          <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>Close</Button>
        </div>
      )}
    </Card>
  );
}
