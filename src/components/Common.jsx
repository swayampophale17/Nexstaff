/*
 * NexStaff UI kit - flat design system (tokens + .card/.btn/.control/... classes live in src/index.css)
 *
 * Layout & surfaces
 *   <Card title actions padded={true} className>      generic surface; NeumorphicCard is an alias (p-6)
 *   <PageHeader title subtitle actions breadcrumbs=[{label,onClick?}] />
 *   <Toolbar> / <FilterBar>                           wrapping flex row for filters and actions
 *   <Tabs tabs=[{id,label,count?}] value onChange />
 *   <EmptyState icon title description action />
 *   <Skeleton className /> <ProgressBar value max tone label />  <Avatar name size />
 *
 * Data display
 *   <KpiCard label value delta deltaTone('success'|'danger'|'neutral') icon hint />   StatCard = legacy props wrapper
 *   <Badge tone('neutral'|'primary'|'success'|'warning'|'danger'|'info') size('sm'|'md') dot />
 *   <StatusBadge status size />                       maps status text (Active/Paid/Draft/...) to a Badge tone
 *   <DataTable
 *      columns=[{key, header, accessor?(row), render?(row,i), sortable?, align?:'left'|'right'|'center',
 *                numeric?(right + tabular-nums), width?, csv?(row)}]
 *      rows rowKey?('id'|fn) onRowClick? searchable? searchPlaceholder? pageSize? toolbar? (node, right of search)
 *      exportName? (adds CSV button) defaultSort?={key,dir} loading? dense? maxHeight? emptyTitle? emptyDescription? />
 *   exportCsv(filename, columns, rows)                CSV download helper
 *   <DonutChart grossSalary netSalary selectedMonth />
 *
 * Forms & actions
 *   <Button variant('primary'|'secondary'|'ghost'|'danger') size('sm'|'md'|'lg') icon={LucideIcon} iconOnly loading />
 *   <Input icon invalid /> <Select invalid>{<option/>}</Select> <Textarea />   (native elements, bordered, focus ring)
 *   <FormField label type value onChange placeholder options hint error required />  (type 'select' -> CustomSelect)
 *   <Modal isOpen onClose title size('sm'|'md'|'lg'|'xl') footer>   Esc closes, focus trapped + restored
 *
 * Theme
 *   useTheme() -> { theme:'light'|'dark', toggle }   <ThemeToggle />   persisted in localStorage 'nexstaff.theme'
 */
import React, { useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Inbox, X, Search, Download, ArrowUp, ArrowDown, ChevronsUpDown, ChevronLeft, ChevronRight, Sun, Moon, Loader2 } from 'lucide-react';
import { loadListState, saveListState, takeSearchFocus } from '../hooks/useScrollReset';
import { formatIndianCurrency } from '../utils/formatters';
import { useLicense } from '../hooks/useLicense';
import { CustomSelect } from './ui/CustomSelect';

const cx = (...parts) => parts.filter(Boolean).join(' ');

/* ------------------------------ Theme ------------------------------ */
const THEME_KEY = 'nexstaff.theme';

function readStoredTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch {
    return null;
  }
}

function systemTheme() {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

// Apply any stored preference as soon as the UI kit loads (also covers the login screen).
if (typeof document !== 'undefined') {
  const stored = readStoredTheme();
  if (stored) document.documentElement.setAttribute('data-theme', stored);
}

export function useTheme() {
  const [theme, setTheme] = useState(() => readStoredTheme() || systemTheme());

  const toggle = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        /* storage unavailable - theme still applies for this session */
      }
      return next;
    });
  }, []);

  return { theme, toggle };
}

export function ThemeToggle({ className = '' }) {
  const { theme, toggle } = useTheme();
  const isDark = theme === 'dark';
  return (
    <Button
      variant="ghost"
      iconOnly
      icon={isDark ? Sun : Moon}
      onClick={toggle}
      className={className}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Light theme' : 'Dark theme'}
    />
  );
}

/* ------------------------------ Surfaces ------------------------------ */
export function Card({ children, className = '', title, actions, padded = true, ...rest }) {
  return (
    <div className={cx('card', className)} {...rest}>
      {(title || actions) && (
        <div className="card-header">
          <h3 className="card-title">{title}</h3>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={padded ? 'p-5' : ''}>{children}</div>
    </div>
  );
}

// Legacy name: same flat card, keeps its old default padding. Extra classes (e.g. !p-8) still work.
export function NeumorphicCard({ children, className = '' }) {
  return <div className={cx('card p-6', className)}>{children}</div>;
}

export function PageHeader({ title, subtitle, actions, breadcrumbs }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        {breadcrumbs?.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-1 flex items-center gap-1.5 text-[13px] text-[var(--text-3)]">
            {breadcrumbs.map((b, i) => (
              <React.Fragment key={i}>
                {i > 0 && <span aria-hidden="true">/</span>}
                {b.onClick ? (
                  <button type="button" onClick={b.onClick} className="hover:text-[var(--text)] hover:underline">{b.label}</button>
                ) : (
                  <span className={i === breadcrumbs.length - 1 ? 'text-[var(--text-2)]' : ''}>{b.label}</span>
                )}
              </React.Fragment>
            ))}
          </nav>
        )}
        <h1 className="truncate text-2xl font-semibold tracking-tight text-[var(--text)]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[var(--text-2)]">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Toolbar({ children, className = '' }) {
  return <div className={cx('toolbar', className)}>{children}</div>;
}
export const FilterBar = Toolbar;

export function EmptyState({ icon: Icon = Inbox, title = 'Nothing here yet', description, action, className = '' }) {
  return (
    <div className={cx('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--text-3)]">
        <Icon className="h-6 w-6" />
      </div>
      <p className="text-sm font-semibold text-[var(--text)]">{title}</p>
      {description && <p className="mt-1 max-w-sm text-[13px] text-[var(--text-2)]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = 'h-4 w-full' }) {
  return <div className={cx('skeleton', className)} aria-hidden="true" />;
}

export function ProgressBar({ value = 0, max = 100, tone = 'primary', label, className = '' }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const color = { primary: 'var(--primary)', success: 'var(--success)', warning: 'var(--warning)', danger: 'var(--danger)', info: 'var(--info)' }[tone] || 'var(--primary)';
  return (
    <div className={className}>
      {label && <div className="mb-1 text-[13px] text-[var(--text-2)]">{label}</div>}
      <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

export function Avatar({ name = '', size = 32, className = '' }) {
  const initials = String(name).trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  return (
    <span className={cx('avatar', className)} style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.38)) }} aria-hidden="true">
      {initials}
    </span>
  );
}

export function Tabs({ tabs = [], value, onChange, className = '' }) {
  return (
    <div
      className={cx('tabs', className)}
      role="tablist"
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || tabs.length === 0) return;
        e.preventDefault();
        const cur = Math.max(0, tabs.findIndex((t) => t.id === value));
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (cur + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        onChange?.(tabs[next].id);
        const btns = e.currentTarget.querySelectorAll('[role="tab"]');
        requestAnimationFrame(() => btns[next]?.focus());
      }}
    >
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" className="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} onClick={() => onChange?.(t.id)}>
          {t.label}
          {t.count != null && <span className="badge badge-sm badge-neutral">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------ Actions & forms ------------------------------ */
export function Button({
  variant = 'primary', size = 'md', icon: Icon, iconOnly = false, loading = false,
  children, className = '', type = 'button', disabled, ...rest
}) {
  const iconCls = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';
  // Icon-only buttons always carry a tooltip that mirrors their accessible name
  const tip = iconOnly && rest['aria-label'] && rest.title === undefined ? { title: rest['aria-label'] } : null;
  return (
    <button
      type={type}
      {...tip}
      disabled={disabled || loading}
      className={cx('btn', `btn-${variant}`, `btn-${size}`, iconOnly && 'btn-icon', className)}
      {...rest}
    >
      {loading ? <Loader2 className={cx(iconCls, 'animate-spin')} /> : Icon && <Icon className={iconCls} />}
      {!iconOnly && children}
    </button>
  );
}

export function Input({ icon: Icon, invalid, className = '', ...rest }) {
  const input = <input className={cx('control', className)} aria-invalid={invalid || undefined} {...rest} />;
  if (!Icon) return input;
  return (
    <div className="control-icon-wrap">
      <Icon />
      {input}
    </div>
  );
}

export function Select({ invalid, className = '', children, ...rest }) {
  return (
    <select className={cx('control', className)} aria-invalid={invalid || undefined} {...rest}>
      {children}
    </select>
  );
}

export function Textarea({ invalid, className = '', rows = 3, ...rest }) {
  return <textarea rows={rows} className={cx('control', className)} aria-invalid={invalid || undefined} {...rest} />;
}

export function FormField({ label, type = 'text', value, onChange, placeholder, options, hint, error, required, disabled, children }) {
  const id = useId();
  return (
    <div>
      {label && (
        <label htmlFor={id} className="field-label">
          {label}{required && <span className="ml-0.5 text-[var(--danger)]" aria-hidden="true">*</span>}
        </label>
      )}
      {type === 'select' ? (
        <CustomSelect options={options || []} value={value} onChange={(val) => onChange({ target: { value: val } })} className="w-full" disabled={disabled} />
      ) : type === 'textarea' ? (
        <Textarea id={id} value={value} onChange={onChange} placeholder={placeholder} invalid={!!error} disabled={disabled} required={required} />
      ) : (
        <Input id={id} type={type} value={value} onChange={onChange} placeholder={placeholder} invalid={!!error} disabled={disabled} required={required} />
      )}
      {children}
      {error ? <p className="field-error">{error}</p> : hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

/* ------------------------------ Badges ------------------------------ */
export function Badge({ tone = 'neutral', size = 'md', dot = false, children, className = '' }) {
  return <span className={cx('badge', `badge-${tone}`, `badge-${size}`, dot && 'badge-dot', className)}>{children}</span>;
}

const STATUS_TONES = {
  Active: 'success', Paid: 'success', Present: 'success', Completed: 'success', Locked: 'success', Approved: 'success',
  Draft: 'warning', Pending: 'warning', 'Half Day': 'warning', Late: 'warning',
  Finalized: 'primary', Processed: 'primary',
  Inactive: 'danger', Absent: 'danger', Rejected: 'danger', Overdue: 'danger',
  Leave: 'info', Holiday: 'info', 'Week Off': 'info',
};

export function StatusBadge({ status, size = 'md' }) {
  return <Badge tone={STATUS_TONES[status] || 'neutral'} size={size} dot>{status}</Badge>;
}

/* ------------------------------ KPI ------------------------------ */
export function KpiCard({ label, value, delta, deltaTone = 'neutral', icon: Icon, hint, className = '' }) {
  const toneColor = { success: 'var(--success)', danger: 'var(--danger)', neutral: 'var(--text-3)' }[deltaTone] || 'var(--text-3)';
  return (
    <div className={cx('card kpi', className)}>
      <div className="flex items-center justify-between gap-3">
        <div className="kpi-label min-w-0 flex-1" title={typeof label === 'string' ? label : undefined}>{label}</div>
        {Icon && <div className="kpi-icon"><Icon className="h-4 w-4" /></div>}
      </div>
      <div className="kpi-value mt-1" title={typeof value === 'string' || typeof value === 'number' ? String(value) : undefined}>{value}</div>
      {(delta || hint) && (
        <div className="mt-2 flex min-w-0 items-center gap-2">
          {delta && <span className="kpi-delta" style={{ color: toneColor }}>{delta}</span>}
          {hint && <span className="truncate text-xs text-[var(--text-3)]">{hint}</span>}
        </div>
      )}
    </div>
  );
}

// Legacy API: title/subtitle/trend/icon/color
export function StatCard({ title, value, subtitle, icon, trend, className = '' }) {
  return <KpiCard label={title} value={value} hint={subtitle} delta={trend} deltaTone="success" icon={icon} className={className} />;
}

/* ------------------------------ Donut ------------------------------ */
export function DonutChart({ grossSalary = 0, netSalary = 0, selectedMonth = 'August 2026' }) {
  const gross = Math.max(0, Number(grossSalary) || 0);
  const net = Math.max(0, Number(netSalary) || 0);
  const ratio = gross > 0 ? Math.min(1, Math.max(0, net / gross)) : 0;
  const percentage = Math.round(ratio * 100);
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = (circumference * (1 - ratio)).toFixed(1);

  return (
    <div className="relative mx-auto flex h-52 w-52 items-center justify-center">
      <svg className="h-full w-full -rotate-90" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r={radius} stroke="var(--surface-2)" strokeWidth="12" fill="transparent" />
        {ratio > 0 && (
          <circle
            cx="50" cy="50" r={radius} stroke="var(--primary)" strokeWidth="12" fill="transparent"
            strokeDasharray={circumference.toFixed(1)} strokeDashoffset={strokeDashoffset} strokeLinecap="round"
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-xs font-medium text-[var(--text-3)]">Net Salary</span>
        <span className="text-lg font-semibold tracking-tight tabular-nums text-[var(--text)]">{formatIndianCurrency(net)}</span>
        <span className="badge badge-sm badge-primary mt-1">{percentage}% Net ({selectedMonth || 'August 2026'})</span>
      </div>
    </div>
  );
}

/* ------------------------------ Modal ------------------------------ */
const FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
const MODAL_SIZES = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };

export function Modal({ isOpen, onClose, title, children, size = 'md', footer }) {
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (!isOpen) return undefined;
    const previouslyFocused = document.activeElement;
    const panel = panelRef.current;
    const first = panel?.querySelector('[data-autofocus],input,select,textarea') || panel?.querySelector(FOCUSABLE);
    (first || panel)?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const items = [...panel.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) { e.preventDefault(); return; }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === firstEl || document.activeElement === panel)) {
        e.preventDefault(); lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault(); firstEl.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prevOverflow;
      if (previouslyFocused && previouslyFocused.focus) previouslyFocused.focus();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1} className={cx('modal-panel outline-none', MODAL_SIZES[size] || MODAL_SIZES.md)}>
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] px-5 py-4">
          <h3 className="text-base font-semibold text-[var(--text)]">{title}</h3>
          <Button variant="ghost" size="sm" iconOnly icon={X} onClick={onClose} aria-label="Close dialog" />
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

/* ------------------------------ DataTable ------------------------------ */
function cellValue(col, row) {
  return col.accessor ? col.accessor(row) : row[col.key];
}

function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCsv(filename, columns, rows) {
  const cols = columns.filter((c) => c.csv !== false);
  const head = cols.map((c) => csvEscape(typeof c.header === 'string' ? c.header : c.key)).join(',');
  const body = rows.map((r) => cols.map((c) => csvEscape(typeof c.csv === 'function' ? c.csv(r) : cellValue(c, r))).join(','));
  const blob = new Blob(['﻿' + [head, ...body].join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = /\.csv$/i.test(filename) ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function singularOf(word) {
  if (/ies$/i.test(word)) return word.replace(/ies$/i, 'y');
  return /s$/i.test(word) ? word.slice(0, -1) : word;
}

function compare(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function DataTable({
  columns, rows = [], rowKey = 'id', onRowClick, searchable = false, searchPlaceholder = 'Search...',
  pageSize, toolbar, exportName, defaultSort, loading = false, dense = false, maxHeight,
  countLabel, countTotal, minBodyHeight, stack = true, memoryKey,
  emptyTitle = 'No records found', emptyDescription, emptyAction, className = '',
}) {
  const saved = useMemo(() => loadListState(memoryKey), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [query, setQuery] = useState(saved?.query ?? '');
  const [sort, setSort] = useState(saved?.sort ?? (defaultSort || null));
  const [page, setPage] = useState(saved?.page ?? 1);
  useEffect(() => { saveListState(memoryKey, { query, sort, page }); }, [memoryKey, query, sort, page]);
  const searchRef = useRef(null);
  useEffect(() => { if (takeSearchFocus(memoryKey)) searchRef.current?.focus(); }, [memoryKey]);

  const processed = useMemo(() => {
    let out = rows;
    const q = query.trim().toLowerCase();
    if (q) {
      out = out.filter((r) => columns.some((c) => String(cellValue(c, r) ?? '').toLowerCase().includes(q)));
    }
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      if (col) {
        const dir = sort.dir === 'desc' ? -1 : 1;
        out = [...out].sort((a, b) => dir * compare(cellValue(col, a), cellValue(col, b)));
      }
    }
    return out;
  }, [rows, columns, query, sort]);

  const totalPages = pageSize ? Math.max(1, Math.ceil(processed.length / pageSize)) : 1;
  const safePage = Math.min(page, totalPages);
  const visible = pageSize ? processed.slice((safePage - 1) * pageSize, safePage * pageSize) : processed;

  const toggleSort = (key) => {
    setSort((prev) => (prev?.key === key ? (prev.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }));
  };

  const keyOf = (r, i) => (typeof rowKey === 'function' ? rowKey(r, i) : r[rowKey] ?? i);
  const alignCls = (c) => (c.align === 'right' || c.numeric ? 'num' : c.align === 'center' ? 'center' : '');
  const { hasFeature } = useLicense();
  const canExport = Boolean(exportName) && hasFeature('export_excel');
  const hasBar = searchable || toolbar || canExport;

  return (
    <div className={cx('card overflow-hidden', className)}>
      {hasBar && (
        <div className="toolbar border-b border-[var(--border)] px-4 py-3">
          {searchable && (
            <div className="w-full sm:w-72">
              <Input
                icon={Search}
                type="search"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(1); }}
                placeholder={searchPlaceholder}
                aria-label="Search table"
                ref={searchRef}
              />
            </div>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {toolbar}
            {canExport && (
              <Button variant="secondary" icon={Download} onClick={() => exportCsv(exportName, columns, processed)} disabled={processed.length === 0}>
                Export CSV
              </Button>
            )}
          </div>
        </div>
      )}

      {countLabel && (
        <div className="flex h-9 items-center border-b border-[var(--border)] px-4 text-[13px] tabular-nums text-[var(--text-2)]" role="status" aria-live="polite">
          Showing {processed.length} of {countTotal ?? rows.length} {(countTotal ?? rows.length) === 1 ? singularOf(countLabel) : countLabel}
        </div>
      )}

      <div className="tbl-wrap" style={{ ...(maxHeight ? { maxHeight } : {}), ...(minBodyHeight ? { minHeight: minBodyHeight } : {}) }}>
        <table className={cx('tbl', dense && 'tbl-dense', stack && 'tbl-stack')}>
          <thead>
            <tr>
              {columns.map((c) => {
                const active = sort?.key === c.key;
                const SortIcon = !active ? ChevronsUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
                return (
                  <th
                    key={c.key}
                    className={alignCls(c)}
                    style={c.width ? { width: c.width } : undefined}
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {c.sortable ? (
                      <button type="button" className="sort-btn" onClick={() => toggleSort(c.key)}>
                        {c.header}
                        <SortIcon className={cx('h-3.5 w-3.5', active ? 'text-[var(--primary-text)]' : 'opacity-50')} />
                      </button>
                    ) : c.header}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading && Array.from({ length: 5 }).map((_, i) => (
              <tr key={`sk-${i}`}>
                {columns.map((c) => <td key={c.key}><Skeleton className="h-4 w-3/4" /></td>)}
              </tr>
            ))}
            {!loading && visible.map((r, i) => (
              <tr
                key={keyOf(r, i)}
                className={onRowClick ? 'is-clickable' : undefined}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                onKeyDown={onRowClick ? (e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(r); }
                  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const sib = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
                    if (sib) sib.focus();
                  }
                } : undefined}
                tabIndex={onRowClick ? 0 : undefined}
              >
                {columns.map((c) => (
                  <td key={c.key} className={alignCls(c)} data-label={typeof c.header === 'string' && c.header ? c.header : undefined}>
                    {c.render ? c.render(r, i) : (cellValue(c, r) ?? '-')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && processed.length === 0 && (
          <EmptyState title={query ? 'No matching results' : emptyTitle} description={query ? 'Try a different search term.' : emptyDescription} action={emptyAction} />
        )}
      </div>

      {pageSize && (processed.length > pageSize || minBodyHeight) && (
        <div className="flex h-12 items-center justify-between gap-3 border-t border-[var(--border)] px-4 text-[13px] text-[var(--text-2)]">
          <span className="tabular-nums">
            {processed.length > 0 ? `${(safePage - 1) * pageSize + 1}-${Math.min(safePage * pageSize, processed.length)} of ${processed.length}` : ''}
          </span>
          <div className={cx('flex items-center gap-1', processed.length <= pageSize && 'invisible')}>
            <Button variant="ghost" size="sm" iconOnly icon={ChevronLeft} disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} aria-label="Previous page" />
            <span className="px-2 tabular-nums">Page {safePage} / {totalPages}</span>
            <Button variant="ghost" size="sm" iconOnly icon={ChevronRight} disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)} aria-label="Next page" />
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ Toasts ------------------------------ */
// toast('Saved', 'success' | 'error' | 'info') from anywhere; <ToastHost /> is mounted once in App.
const toastListeners = new Set();
let toastSeq = 0;
export function toast(message, tone = 'info', ms = 6000) {
  const t = { id: ++toastSeq, message, tone, ms };
  toastListeners.forEach((fn) => fn(t));
  return t.id;
}

export function ToastHost() {
  const [items, setItems] = useState([]);
  const dismiss = useCallback((id) => setItems((prev) => prev.filter((t) => t.id !== id)), []);
  useEffect(() => {
    const on = (t) => {
      setItems((prev) => [...prev.slice(-3), t]);
      if (t.ms > 0) setTimeout(() => dismiss(t.id), t.ms);
    };
    toastListeners.add(on);
    return () => { toastListeners.delete(on); };
  }, [dismiss]);
  if (items.length === 0) return null;
  const tones = {
    success: 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]',
    error: 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]',
    info: 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)]',
  };
  return createPortal(
    <div className="toast-host fixed bottom-6 right-6 z-[90] flex max-w-sm flex-col gap-2 print:hidden" role="region" aria-label="Notifications">
      {items.map((t) => (
        <div key={t.id} role={t.tone === 'error' ? 'alert' : 'status'} className={cx('animate-fade-in flex items-start gap-3 rounded-lg border px-4 py-3 text-sm font-medium shadow-[var(--shadow-pop)]', tones[t.tone] || tones.info)}>
          <span className="min-w-0 flex-1 break-words">{t.message}</span>
          <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss notification" title="Dismiss" className="rounded p-0.5 opacity-70 hover:opacity-100"><X className="h-4 w-4" /></button>
        </div>
      ))}
    </div>,
    document.body
  );
}
