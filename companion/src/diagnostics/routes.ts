import { DESKTOP_DIAGNOSTICS_ROUTES, desktopDiagnosticsDismissSchema } from '@protocol';
import type { DiagnosticEntry, Job, JobRun, RunLogEntry } from '@protocol';
import { findRunProblems } from './findings';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { DiagnosticsRing } from './ring';

// A task of Ava's still running after this long is stuck: a run's turn ends by 12 minutes (TURN_MS)
export const JOB_STUCK_MS = 30 * 60_000;

/**
 * Tasks still running long after their turn's time limit (#177), read live from the jobs: one waiting for his click
 * is not stuck, it waits for him. Named by id, never by his words.
 */
export function stuckJobs(jobs: { list(): Job[]; runs(id: string): JobRun[] }, now: number): DiagnosticEntry[] {
  const out: DiagnosticEntry[] = [];
  for (const job of jobs.list()) {
    if (job.status !== 'running' || job.note?.startsWith('Waiting for your click')) continue;
    const run = jobs.runs(job.id)[0];
    if (!run || run.status !== 'running' || now - run.startedAt < JOB_STUCK_MS) continue;
    out.push({
      kind: 'job_stuck',
      name: job.id,
      detail: `Running for ${Math.round((now - run.startedAt) / 60_000)} minutes`,
      count: 1,
      firstAt: run.startedAt,
      lastAt: now,
    });
  }
  return out;
}

/** Settings › Diagnostics in the app (#177). */
export function diagnosticsRoutes(deps: {
  ring: DiagnosticsRing;
  jobs: { list(): Job[]; runs(id: string): JobRun[] };
  // The local run log (#179), read for findings (#192)
  runs?: { list(limit: number): RunLogEntry[] };
  now: () => number;
}): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_DIAGNOSTICS_ROUTES.list,
      name: 'desktop.diagnostics',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        const now = deps.now();
        return json({
          ok: true,
          entries: [...stuckJobs(deps.jobs, now), ...deps.ring.list()].slice(0, 100),
          findings: deps.runs ? findRunProblems(deps.runs.list(2000), now) : [],
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_DIAGNOSTICS_ROUTES.dismiss,
      name: 'desktop.diagnostics.dismiss',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = desktopDiagnosticsDismissSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, dismissed: deps.ring.dismiss(parsed.data.kind, parsed.data.name) });
      },
    },
  ];
}
