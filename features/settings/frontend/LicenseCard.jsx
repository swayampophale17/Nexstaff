import React, { useState } from 'react';
import { Copy, FileUp, KeyRound } from 'lucide-react';
import { Card, Button, Badge, toast } from '../../../src/components/Common';
import { apiRequest } from '../../../src/config/api';
import { useLicense, setLicenseStatus } from '../../../src/hooks/useLicense';
import { formatDate } from '../../../src/utils/formatters';
import { FEATURES, CORE_FEATURES } from '../../../server/licenseFeatures.js';

function Row({ label, children }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] py-2.5 text-sm last:border-0">
      <span className="text-[var(--text-3)]">{label}</span>
      <span className="text-right font-medium text-[var(--text)]">{children}</span>
    </div>
  );
}

const STATE = {
  trial: { tone: 'warning', label: 'Trial' },
  licensed: { tone: 'success', label: 'Licensed' },
  expired: { tone: 'danger', label: 'Subscription ended' },
  'clock-wrong': { tone: 'danger', label: 'PC date wrong' },
  'not-activated': { tone: 'danger', label: 'Not activated' },
  'trial-expired': { tone: 'danger', label: 'Trial ended' },
  invalid: { tone: 'danger', label: 'License invalid' }
};

/** Settings > License: machine code, status and import (file dialog on the desktop app, or paste the text). */
export function LicenseCard({ isAdmin }) {
  const { license: lic } = useLicense();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const desktop = typeof window !== 'undefined' ? window.nexstaffDesktop : null;

  const copy = async () => {
    try { await navigator.clipboard.writeText(lic.machineCode); toast('Machine code copied', 'success'); }
    catch { toast('Select the code and press Ctrl+C', 'info'); }
  };
  const submit = async (t) => {
    setBusy(true); setMsg(null);
    try {
      const st = await apiRequest('/license/import', 'POST', { text: t });
      setLicenseStatus(st); setText('');
      setMsg({ ok: true, text: `License activated for ${st.customerName}.` });
    } catch (e) { setMsg({ ok: false, text: e.message || 'Could not import the license.' }); }
    setBusy(false);
  };
  const pickFile = async () => {
    setMsg(null);
    const r = await desktop.pickLicenseFile();
    if (!r) return;
    if (r.error) { setMsg({ ok: false, text: r.error }); return; }
    submit(r.text);
  };

  if (!lic) return <Card title="License"><p className="text-sm text-[var(--text-3)]">Loading...</p></Card>;
  const isTrialLic = lic.licenseType === 'trial';
  const s = isTrialLic && lic.state === 'licensed' ? { tone: 'warning', label: 'Trial' } : isTrialLic && lic.state === 'expired' ? { tone: 'danger', label: 'Trial ended' } : (STATE[lic.state] || STATE.invalid);
  return (
    <Card title="License" actions={<Badge tone={s.tone} size="sm" dot>{s.label}</Badge>}>
      {lic.warning && !lic.blocked && <p role="alert" className="mb-2 text-sm font-semibold text-[var(--warning)]">{lic.warningMessage}</p>}
      {lic.blocked && <p role="alert" className="mb-2 text-sm font-semibold text-[var(--danger)]">{lic.message}</p>}
      <Row label="Machine code">
        <span className="inline-flex items-center gap-2">
          <span className="select-all font-mono tracking-wider" data-testid="machine-code">{lic.machineCode}</span>
          <Button size="sm" variant="ghost" icon={Copy} iconOnly aria-label="Copy machine code" onClick={copy} />
        </span>
      </Row>
      {lic.state === 'trial' && <Row label="Trial">{lic.trialDaysLeft} of {lic.trialDays} days left</Row>}
      {lic.state === 'trial-expired' && <Row label="Trial ended">{formatDate(lic.trialEndsAt)}</Row>}
      {lic.state === 'invalid' && <Row label="Problem">{lic.invalidReason}</Row>}
      {lic.state === 'licensed' && (
        <>
          <Row label="Customer">{lic.customerName}</Row>
          <Row label="Plan">{lic.planLabel || lic.plan}{lic.dev ? ' (developer override)' : ''}</Row>
          {isTrialLic && <Row label="Trial">{lic.daysLeft} {lic.daysLeft === 1 ? 'day' : 'days'} left</Row>}
          <Row label={isTrialLic ? 'Trial ends' : 'Subscription ends'}>{lic.expiresAt ? formatDate(lic.expiresAt) : 'Perpetual'}</Row>
          {lic.supportUntil && <Row label="Support (AMC) until">{formatDate(lic.supportUntil)}</Row>}
        </>
      )}
      {Array.isArray(lic.enabledFeatures) && (
        <div className="border-b border-[var(--border)] py-2.5 text-sm" data-testid="license-features">
          <div className="mb-1.5 text-[var(--text-3)]">Included features</div>
          <div className="flex flex-wrap gap-1.5">
            <Badge tone="neutral" size="sm">Core attendance</Badge>
            {lic.enabledFeatures.filter((f) => !CORE_FEATURES.includes(f) && FEATURES[f]).map((f) => <Badge key={f} tone="primary" size="sm">{FEATURES[f]}</Badge>)}
          </div>
        </div>
      )}
      {isAdmin ? (
        <div className="space-y-2 pt-3">
          <div className="text-sm font-semibold text-[var(--text)]">Activate</div>
          <p className="text-sm text-[var(--text-3)]">Send the machine code above to {lic.contact}. You will get a .nexlic file; import it here.</p>
          {desktop?.pickLicenseFile && <Button size="sm" icon={FileUp} loading={busy} onClick={pickFile}>Import license file...</Button>}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            placeholder="...or paste the license text here"
            aria-label="License text"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 font-mono text-xs text-[var(--text)]"
          />
          <Button size="sm" variant="secondary" icon={KeyRound} loading={busy} disabled={!text.trim()} onClick={() => submit(text)}>Activate pasted license</Button>
          {msg && <p role="status" className={`text-sm ${msg.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{msg.text}</p>}
        </div>
      ) : <p className="pt-3 text-sm text-[var(--text-3)]">Ask an administrator to import the license.</p>}
    </Card>
  );
}
