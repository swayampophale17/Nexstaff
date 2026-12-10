import { broadcastAttendanceEvent } from '../features/attendance/backend/attendanceEventService.js';

/**
 * In-memory registry of background jobs (progress only; durable work is re-queued from the pending_jobs table).
 * Jobs run one at a time through a serial queue so heavy DB work never interleaves.
 */
const jobs = new Map();
const KEEP_FINISHED = 50;
let seq = 0;
let tail = Promise.resolve();
let outstanding = 0;

const publicJob = (j) => ({
  id: j.id, type: j.type, label: j.label, status: j.status, phase: j.phase,
  done: j.done, total: j.total, percent: j.percent,
  startedAt: j.startedAt, finishedAt: j.finishedAt, error: j.error, result: j.result
});

function emit(job, force = false) {
  const now = Date.now();
  if (!force && now - job.lastEmit < 250) return;
  job.lastEmit = now;
  try { broadcastAttendanceEvent('job:progress', publicJob(job)); } catch { /* SSE is best effort */ }
}

function prune() {
  const finished = [...jobs.values()].filter((j) => j.status === 'done' || j.status === 'failed');
  for (const j of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) jobs.delete(j.id);
}

/**
 * Queue `fn(progress)` as a background job and return its public record at once.
 * progress({ phase, done, total }) updates the registry and is broadcast over SSE as `job:progress`.
 */
export function startJob({ type, label, run }) {
  const job = {
    id: `${type}-${Date.now().toString(36)}-${++seq}`, type, label, status: 'queued', phase: 'Queued',
    done: 0, total: 0, percent: 0, startedAt: null, finishedAt: null, error: null, result: null, lastEmit: 0
  };
  jobs.set(job.id, job);
  outstanding++;
  emit(job, true);
  const progress = ({ phase, done, total }) => {
    if (phase) job.phase = phase;
    job.done = done ?? job.done;
    job.total = total ?? job.total;
    job.percent = job.total > 0 ? Math.min(100, Math.floor((job.done / job.total) * 100)) : 0;
    emit(job);
  };
  tail = tail.then(async () => {
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    job.phase = 'Starting';
    emit(job, true);
    try {
      const result = await run(progress);
      job.status = 'done';
      job.percent = 100;
      job.phase = 'Done';
      job.result = result && typeof result === 'object' ? { ...result, unmatchedCodes: undefined } : null;
    } catch (err) {
      job.status = 'failed';
      job.error = err?.message || String(err);
      job.phase = 'Failed';
      console.error(`[Jobs] ${job.id} failed:`, err);
    } finally {
      job.finishedAt = new Date().toISOString();
      outstanding--;
      emit(job, true);
      prune();
    }
  });
  return { job: publicJob(job), done: tail };
}

export const getJob = (id) => (jobs.has(id) ? publicJob(jobs.get(id)) : null);

export function listJobs({ active = false } = {}) {
  const all = [...jobs.values()].map(publicJob);
  return active ? all.filter((j) => j.status === 'queued' || j.status === 'running') : all;
}

/** Resolves when every queued job (including ones queued meanwhile) has finished. */
export async function whenJobsIdle() {
  for (;;) {
    const t = tail;
    await t;
    if (t === tail && outstanding === 0) return;
  }
}

export function hasActiveJobs() { return outstanding > 0; }