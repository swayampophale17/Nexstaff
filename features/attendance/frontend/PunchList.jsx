import { ScanFace, Fingerprint, CreditCard, KeyRound, Hand, CircleHelp } from 'lucide-react';
import { Badge } from '../../../src/components/Common';
import { formatTime } from '../../../src/utils/formatters';

export const VERIFY_METHODS = {
  face: { label: 'Face', icon: ScanFace },
  fingerprint: { label: 'Fingerprint', icon: Fingerprint },
  card: { label: 'Card', icon: CreditCard },
  password: { label: 'Password', icon: KeyRound },
  palm: { label: 'Palm', icon: Hand },
  other: { label: 'Other', icon: CircleHelp }
};

/** Icon + text label for a punch's verify method. Renders nothing when the method is unknown (legacy rows). */
export function VerifyBadge({ method, className = '' }) {
  // Unknown / "other" methods say nothing useful, so no badge
  if (!method || !VERIFY_METHODS[method] || method === 'other') return null;
  const m = VERIFY_METHODS[method];
  const Icon = m.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-[var(--text-3)] ${className}`} title={`Verified by ${m.label.toLowerCase()}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{m.label}</span>
    </span>
  );
}

/** Amber "Missing punch" badge shown on days with an odd number of (de-duplicated) punches. */
export function MissingPunchBadge({ size = 'sm' }) {
  return <Badge tone="warning" size={size}>Missing punch</Badge>;
}

/**
 * Lists every punch of a day: derived IN/OUT label + time. Ignored double taps are greyed and struck through.
 * `punches` = [{ time: 'HH:MM[:SS]', label: 'IN' | 'OUT' | null, ignored: boolean, verify_method?: string }]
 */
export function PunchList({ punches, className = '' }) {
  if (!Array.isArray(punches) || punches.length === 0) return null;
  return (
    <ul className={`space-y-px tabular-nums ${className}`} aria-label="Punches">
      {punches.map((p, i) => (
        <li
          key={`${p.time}-${i}`}
          className={p.ignored ? 'text-[var(--text-3)] line-through opacity-70' : 'text-[var(--text-2)]'}
          title={p.ignored ? 'Ignored double tap (within the punch debounce window)' : undefined}
        >
          <span className="inline-block w-10 font-semibold">{p.ignored ? 'dup' : p.label}</span>
          {formatTime(p.time, { seconds: true })}
          {!p.ignored && p.verify_method ? <VerifyBadge method={p.verify_method} className="ml-2 align-middle text-[11px]" /> : null}
        </li>
      ))}
    </ul>
  );
}
