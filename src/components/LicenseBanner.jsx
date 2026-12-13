import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useLicense } from '../hooks/useLicense';

/** Under the header: the renewal reminder in the last 30 days of a subscription (everything keeps working). */
export function LicenseBanner() {
  const { license } = useLicense();
  if (!license?.warning) return null;
  return (
    <div role="alert" data-testid="license-warning" className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-2 text-sm text-[var(--warning)] print:hidden sm:px-6">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="font-semibold">{license.warningMessage}</span>
    </div>
  );
}
