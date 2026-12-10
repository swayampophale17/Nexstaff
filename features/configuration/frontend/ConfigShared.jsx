import { Badge } from '../../../src/components/Common';

export function SettingRow({ title, hint, children }) {
  return (
    <div className="flex flex-col gap-3 border-b border-[var(--border)] py-4 first:pt-0 last:border-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="text-sm font-medium text-[var(--text)]">{title}</div>
        <div className="text-xs text-[var(--text-3)]">{hint}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function Switch({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`hit-x relative h-6 w-11 rounded-full border transition-colors ${checked ? 'border-[var(--primary)] bg-[var(--primary)]' : 'border-[var(--border-strong)] bg-[var(--surface-2)]'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#fff] shadow transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} />
      <span className="sr-only">{checked ? 'Enabled' : 'Disabled'}</span>
    </button>
  );
}

export function OffByDefault() {
  return <Badge tone="neutral" size="sm">Off by default</Badge>;
}
