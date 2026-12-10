import React, { useCallback, useEffect, useState } from 'react';
import { Card, Button, Badge, Modal } from '../../../src/components/Common';
import { AlertTriangle } from 'lucide-react';
import { apiRequest } from '../../../src/config/api';

const KIND_LABEL = {
  backup: 'Back up fingerprint templates',
  delete: 'Remove user from machine',
  'restore-user': 'Restore user to machine',
  'restore-finger': 'Restore fingerprint template'
};
const STATUS_TONE = { Pending: 'warning', Sent: 'info', Done: 'success', Failed: 'danger' };
const STATUS_TEXT = { Pending: 'Queued', Sent: 'Sent to machine', Done: 'Done', Failed: 'Failed' };

/** Banner shown while the machine no longer lists this employee. Marking inactive always needs the boss's confirmation. */
export function RemovedFromMachineBanner({ employee, isAdmin, onMarkInactive, onKeep, busy }) {
  const [confirming, setConfirming] = useState(false);
  if (!employee || Number(employee.removed_from_machine) !== 1 || (employee.status || 'Active') === 'Inactive') return null;
  return (
    <>
      <div role="status" className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-2.5 text-[13px] text-[var(--text)]">
        <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--warning)]" />
        <span className="min-w-0 flex-1">
          <strong>Removed from machine.</strong> {employee.name} was deleted on the attendance machine
          {employee.removed_from_machine_at ? ` (${employee.removed_from_machine_at} UTC)` : ''}. They are still Active here.
        </span>
        {isAdmin && (
          <>
            <Button size="sm" variant="secondary" onClick={onKeep} disabled={busy}>Keep active</Button>
            <Button size="sm" variant="danger" onClick={() => setConfirming(true)} disabled={busy}>Mark inactive</Button>
          </>
        )}
      </div>
      <Modal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        title="Mark inactive?"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={async () => { await onMarkInactive(); setConfirming(false); }}>Yes, mark inactive</Button>
          </>
        )}
      >
        <p className="text-[13px] text-[var(--text-2)]">
          Mark <strong>{employee.name}</strong> as Inactive in NexStaff? Attendance and payroll for them stop from now on.
          Nothing is changed automatically; this only happens when you confirm.
        </p>
      </Modal>
    </>
  );
}

/** "Also remove from the attendance machine?" (after setting Inactive) / "Restore to machine?" (after reactivating). */
export function MachineSyncPrompt({ mode, employee, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!mode || !employee) return null;
  const remove = mode === 'remove';
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/devices/adms/employees/${employee.id}/${remove ? 'remove-from-machine' : 'restore-to-machine'}`, 'POST', {});
      onDone && onDone(mode);
      onClose();
    } catch (err) {
      setError(err.message || 'Could not queue the machine command.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={remove ? 'Employee marked Inactive. Also remove them from the attendance machine?' : 'Restore to machine?'}
      footer={(
        <>
          {remove ? (
            <>
              <Button autoFocus onClick={onClose} disabled={busy}>No, keep on machine</Button>
              <Button variant="danger" loading={busy} onClick={go}>Yes, remove from machine</Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose} disabled={busy}>No</Button>
              <Button loading={busy} onClick={go}>Yes</Button>
            </>
          )}
        </>
      )}
    >
      <div className="space-y-2 text-[13px] text-[var(--text-2)]">
        {error && <div role="alert" className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-2 font-medium text-[var(--danger)]">{error}</div>}
        {remove ? (
          <p>
            <strong>{employee.name}</strong> will be deleted from the machine. Their fingerprint templates are backed up
            first, so they can be restored if they come back. Face data cannot be backed up.
            <span className="mt-1 block">Choosing No keeps their fingerprint/face record on the machine; NexStaff simply ignores their punches.</span>
          </p>
        ) : (
          <p>
            Re-create <strong>{employee.name}</strong> on the machine with their backed-up fingerprints.
            <span className="mt-1 block font-medium text-[var(--warning)]">Face must be re-enrolled.</span>
          </p>
        )}
      </div>
    </Modal>
  );
}

/** Live status of the backup / delete / restore commands of one employee (admin only). */
export function MachineSyncStatus({ employeeId, isAdmin, refreshKey }) {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { setData(await apiRequest(`/devices/adms/employees/${employeeId}/sync`, 'GET')); } catch { /* not available */ }
  }, [employeeId]);

  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load, refreshKey]);
  useEffect(() => {
    if (!isAdmin) return undefined;
    const onEvent = () => load();
    window.addEventListener('nexstaff:adms-commands', onEvent);
    return () => window.removeEventListener('nexstaff:adms-commands', onEvent);
  }, [isAdmin, load]);
  const active = Boolean(data && data.commands.some((c) => c.status === 'Pending' || c.status === 'Sent'));
  useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(load, 5000); // safety net next to the SSE event
    return () => clearInterval(t);
  }, [active, load]);

  if (!isAdmin || !data || data.commands.length === 0) return null;
  const restored = data.commands.some((c) => c.kind === 'restore-user');
  return (
    <Card title="Attendance machine sync" actions={active ? <Badge tone="info" size="sm" dot>In progress</Badge> : null}>
      <ul className="divide-y divide-[var(--border)] text-[13px]">
        {data.commands.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 truncate text-[var(--text)]" title={c.result || c.command}>{KIND_LABEL[c.kind] || c.command}</span>
            <Badge tone={STATUS_TONE[c.status] || 'neutral'} size="sm">{STATUS_TEXT[c.status] || c.status}</Badge>
          </li>
        ))}
      </ul>
      {restored && <p className="mt-2 text-[12px] font-medium text-[var(--warning)]">Face must be re-enrolled.</p>}
    </Card>
  );
}
