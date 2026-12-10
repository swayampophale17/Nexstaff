import { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, Button, Badge, DataTable, EmptyState } from '../../../src/components/Common';
import { formatDateTime, formatLocalStamp, parseServerDate } from '../../../src/utils/formatters';
import { FileUp, CheckCircle2, AlertCircle, RefreshCw, UserX } from 'lucide-react';
import {
  importAttendanceFile,
  fetchImportHistory,
  fetchUnmatchedPunches,
  reprocessUnmatched,
  groupUnmatchedByCode,
  SUPPORTED_IMPORT_EXTENSIONS
} from './attendanceCore';

const NOTICE_OK = 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success)]';
const NOTICE_ERR = 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]';

function Notice({ ok, children }) {
  return <div className={`rounded-lg border px-3 py-2 text-sm ${ok ? NOTICE_OK : NOTICE_ERR}`}>{children}</div>;
}

/** Import card: .txt / .csv / .dat (attlog) upload, shows the server's real counts. */
export function AttendanceImportCard({ onImported }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const handleFile = async (e) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    setFile(picked);
    setBusy(true);
    setResult(null);
    try {
      const res = await importAttendanceFile(picked);
      setResult({ success: true, ...res });
      if (onImported) await onImported();
    } catch (err) {
      setResult({ success: false, error: err.message || 'Attendance import failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Manual import (USB / file)">
      <div className="space-y-4">
        <p className="text-sm text-[var(--text-3)]">
          TXT / CSV report or device USB export (attlog.dat). PDF is not supported yet.
        </p>
        <input
          type="file"
          accept={SUPPORTED_IMPORT_EXTENSIONS.join(',')}
          id="attendance-file-upload"
          onChange={handleFile}
          disabled={busy}
          className="hidden"
        />
        <label
          htmlFor="attendance-file-upload"
          className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] px-4 py-8 text-center hover:border-[var(--primary)]"
        >
          <FileUp className="h-6 w-6 text-[var(--primary)]" />
          <span className="text-sm font-medium text-[var(--text)]">{file ? file.name : 'Select attendance file (.txt, .csv, .dat)'}</span>
          <span className="max-w-md text-xs text-[var(--text-3)]">
            attlog.dat PINs are mapped like the device: PIN 1 becomes EMP001. Lines need an employee code plus a date or time.
          </span>
        </label>

        {busy && <p className="animate-pulse text-sm font-medium text-[var(--primary-text)]">Importing attendance punches...</p>}

        {result && (
          <Notice ok={result.success}>
            {result.success ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{result.message || 'Import completed.'}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text)] sm:grid-cols-4">
                  <div>Total: <strong>{result.totalRecords ?? '—'}</strong></div>
                  <div>Matched: <strong>{result.matchedCount ?? '—'}</strong></div>
                  <div>Unmatched: <strong>{result.unmatchedCount ?? '—'}</strong></div>
                  <div>Duplicates: <strong>{result.duplicatesCount ?? '—'}</strong></div>
                </div>
                {Array.isArray(result.unmatchedCodes) && result.unmatchedCodes.length > 0 && (
                  <div className="break-words text-xs">
                    Unmatched codes: {result.unmatchedCodes.join(', ')} — add employees with these codes, then reprocess in the Unmatched tab.
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{result.error}</span>
              </div>
            )}
          </Notice>
        )}
      </div>
    </Card>
  );
}

/** Unmatched punches panel: grouped by mapped code, with Reprocess. */
export function UnmatchedPunchesPanel({ refreshToken, onReprocessed }) {
  const [rows, setRows] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await fetchUnmatchedPunches();
      setRows(Array.isArray(data) ? data : []);
      setLoadError('');
    } catch (err) {
      setLoadError(err.message || 'Failed to load unmatched punches.');
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshToken]);

  const groups = useMemo(() => groupUnmatchedByCode(rows), [rows]);
  const handleReprocess = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      const res = await reprocessUnmatched();
      setOutcome({ success: true, ...res });
      await load();
      if (onReprocessed) await onReprocessed();
    } catch (err) {
      setOutcome({ success: false, error: err.message || 'Reprocess failed.' });
    } finally {
      setBusy(false);
    }
  };

  const groupCols = [
    { key: 'code', header: 'Mapped code', render: (g) => <span className="font-mono font-semibold text-[var(--primary-text)]">{g.code}</span> },
    { key: 'pins', header: 'PIN', accessor: (g) => g.pins.join(', ') || '—' },
    { key: 'count', header: 'Punches', numeric: true, sortable: true },
    { key: 'earliest', header: 'First', accessor: (g) => g.earliest || '—', render: (g) => formatLocalStamp(g.earliest) },
    { key: 'latest', header: 'Latest', accessor: (g) => g.latest || '—', render: (g) => formatLocalStamp(g.latest) }
  ];
  const punchCols = [
    { key: 'pin', header: 'PIN', accessor: (r) => r.pin || '—' },
    { key: 'mapped_code', header: 'Code', accessor: (r) => r.mapped_code || '—' },
    { key: 'timestamp', header: 'Timestamp', accessor: (r) => r.timestamp || '—', render: (r) => formatLocalStamp(r.timestamp) },
    { key: 'device_sn', header: 'Device SN', accessor: (r) => r.device_sn || '—' },
    { key: 'source', header: 'Source', accessor: (r) => r.source || '—' },
    { key: 'received_at', header: 'Received', accessor: (r) => r.received_at || '—', render: (r) => formatDateTime(r.received_at) }
  ];

  return (
    <Card
      title={`Unmatched punches (${rows.length})`}
      padded={false}
      actions={<Button size="sm" variant="secondary" icon={RefreshCw} loading={busy} onClick={handleReprocess}>{busy ? 'Reprocessing...' : 'Reprocess'}</Button>}
    >
      <div className="space-y-3 p-5 pb-3">
        <p className="text-sm text-[var(--text-3)]">
          Punches received for employee codes that do not exist yet. Add an employee with this code, then click Reprocess.
        </p>
        {outcome && (
          <Notice ok={outcome.success}>
            {outcome.success
              ? (outcome.queued ? 'Linking started in the background. Progress is shown at the top of the screen.' : `Resolved ${outcome.resolved ?? 0} of ${outcome.examined ?? 0} punches. ${outcome.remaining ?? 0} still unmatched.`)
              : outcome.error}
          </Notice>
        )}
        {loadError && <Notice ok={false}>{loadError}</Notice>}
      </div>

      {groups.length === 0 && !loadError ? (
        <EmptyState icon={UserX} title="No unmatched punches" description="All received punches belong to known employees." />
      ) : (
        <>
          <DataTable className="!rounded-none !border-0 !shadow-none" columns={groupCols} rows={groups} rowKey="code" pageSize={10} dense />
          <div className="border-t border-[var(--border)] p-4">
            <Button size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Hide individual punches' : 'Show individual punches'}
            </Button>
          </div>
          {showAll && <DataTable className="!rounded-none !border-0 !shadow-none" columns={punchCols} rows={rows.slice(0, 200)} rowKey="id" pageSize={10} dense maxHeight={320} />}
        </>
      )}
    </Card>
  );
}

const STALE_AFTER_MS = 60 * 60 * 1000;

/** Import status as a badge: Processing is amber "In progress", or grey "Stale" when it never finished (older than 1 hour). */
export function importStatusBadge(status, importedAt, now = Date.now()) {
  const s = String(status || '').trim();
  if (/^processing$/i.test(s)) {
    const at = parseServerDate(importedAt);
    const stale = at ? now - at.getTime() > STALE_AFTER_MS : false;
    return stale
      ? { tone: 'neutral', label: 'Stale', hint: 'Started more than 1 hour ago and never finished' }
      : { tone: 'warning', label: 'In progress', hint: 'Still being processed' };
  }
  if (/^(failed|error)$/i.test(s)) return { tone: 'danger', label: s };
  if (/^completed$/i.test(s)) return { tone: 'success', label: s };
  return { tone: 'neutral', label: s || '—' };
}

/** Import history table fed by GET /attendance/import-history. */
export function ImportHistoryTable({ refreshToken }) {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    fetchImportHistory()
      .then((data) => { if (alive) { setRows(Array.isArray(data) ? data : []); setError(''); } })
      .catch((err) => { if (alive) setError(err.message || 'Failed to load import history.'); });
    return () => { alive = false; };
  }, [refreshToken]);

  const columns = [
    { key: 'source', header: 'Source / file', accessor: (l) => `${l.source ?? ''} (${l.device_name || l.file_name || '—'})` },
    { key: 'imported_at', header: 'Imported at', accessor: (l) => l.imported_at || '—', sortable: true, render: (l) => <span className="whitespace-nowrap">{formatDateTime(l.imported_at)}</span> },
    { key: 'total_records', header: 'Total', numeric: true, accessor: (l) => l.total_records ?? 0, render: (l) => Number(l.total_records ?? 0).toLocaleString('en-IN') },
    { key: 'matched_count', header: 'Matched', numeric: true, accessor: (l) => l.matched_count ?? 0, render: (l) => Number(l.matched_count ?? 0).toLocaleString('en-IN') },
    { key: 'unmatched_count', header: 'Unmatched', numeric: true, accessor: (l) => l.unmatched_count ?? 0, render: (l) => Number(l.unmatched_count ?? 0).toLocaleString('en-IN') },
    { key: 'duplicates_count', header: 'Duplicates', numeric: true, accessor: (l) => l.duplicates_count ?? 0, render: (l) => Number(l.duplicates_count ?? 0).toLocaleString('en-IN') },
    { key: 'status', header: 'Status', accessor: (l) => l.status || '—', render: (l) => { const b = importStatusBadge(l.status, l.imported_at); return <span title={b.hint}><Badge tone={b.tone} size="sm" dot>{b.label}</Badge></span>; } }
  ];

  return (
    <Card title="Import history (last 50)" padded={false}>
      {error && <div className="p-5 pb-0"><Notice ok={false}>{error}</Notice></div>}
      <DataTable
        className="!rounded-none !border-0 !shadow-none"
        columns={columns}
        rows={rows}
        rowKey="id"
        pageSize={10}
        emptyTitle="No imports recorded yet"
        exportName="attendance-import-history"
      />
    </Card>
  );
}
