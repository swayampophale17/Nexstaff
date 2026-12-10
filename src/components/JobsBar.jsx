import React, { useEffect, useState } from 'react';
import { apiRequest, getApiBaseUrl, sseQuery } from '../config/api';

/** Label for one background job, e.g. "Linking punches… 45%". */
export function describeJob(j) {
  const pct = j.status === 'running' && j.total > 0 ? ` ${j.percent}%` : '';
  const base = j.status === 'queued' ? `${j.label} (waiting)` : (j.phase && j.phase !== 'Starting' && j.phase !== j.label ? `${j.label} - ${j.phase}` : j.label);
  return `${base}…${pct}`;
}

/** Global progress bar for server background jobs (SSE `job:progress`, with a slow poll as safety net). The app stays usable. */
export function JobsBar() {
  const [jobs, setJobs] = useState({});

  useEffect(() => {
    let closed = false;
    const apply = (j) => {
      if (closed || !j?.id) return;
      setJobs((prev) => {
        const next = { ...prev };
        if (j.status === 'queued' || j.status === 'running') next[j.id] = j;
        else delete next[j.id];
        return next;
      });
    };
    const load = () => apiRequest('/jobs?active=1', 'GET')
      .then((list) => { if (!closed && Array.isArray(list)) setJobs(Object.fromEntries(list.map((j) => [j.id, j]))); })
      .catch(() => {});
    load();
    let es;
    try {
      es = new EventSource(`${getApiBaseUrl()}/events?${sseQuery()}`);
      es.addEventListener('job:progress', (evt) => { try { apply(JSON.parse(evt.data)); } catch { /* ignore */ } });
    } catch { /* SSE unavailable: polling below still works */ }
    const timer = setInterval(load, 10000);
    return () => { closed = true; clearInterval(timer); if (es) es.close(); };
  }, []);

  const list = Object.values(jobs);
  if (list.length === 0) return null;
  return (
    <div className="flex-none space-y-1 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2 sm:px-6 print:hidden" role="status" aria-live="polite">
      {list.map((j) => (
        <div key={j.id} className="flex items-center gap-3 text-[13px] text-[var(--text-2)]">
          <span className="min-w-0 flex-none truncate font-medium">{describeJob(j)}</span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--border)]">
            <div className="h-full rounded-full bg-[var(--accent,#2563eb)] transition-all duration-300" style={{ width: `${j.status === 'running' ? j.percent : 0}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
