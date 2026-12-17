import type { DatabaseSync } from 'node:sqlite';
import { DESKTOP_TODAY_ROUTES, desktopTodayRequestSchema } from '@protocol';
import type { DesktopModelHealth } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { DataStore } from '../data/store';
import { inboxView } from '../data/views';
import type { JobStore } from '../jobs/store';
import { summarizeDay } from './summary';
import type { Activity } from '../activity/record';

// The window's midnight may be up to this far back (a day that started before a clock change, or one left open)
const DAY_BACK_MS = 36 * 60 * 60_000;

const parseTools = (text: string | null): { name: string }[] => {
  if (!text) return [];
  try {
    const list = JSON.parse(text) as unknown;
    return Array.isArray(list)
      ? list.filter((step): step is { name: string } => typeof (step as { name?: unknown })?.name === 'string')
      : [];
  } catch {
    return [];
  }
};

/**
 * Today on the Ava app's home (docs/desktop-parity.md): the day's numbers from Ava Brain's own tables, read-only.
 * Counts and tool names only, never what was said.
 */
export function todayRoutes(deps: {
  db: DatabaseSync;
  data: DataStore;
  jobs: JobStore;
  now: () => number;
  // The model's last daily check (#181)
  modelHealth?: () => DesktopModelHealth | null;
  // What Ava did today (#434)
  activity?: Pick<Activity, 'doneToday'>;
}): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_TODAY_ROUTES.read,
      name: 'desktop.today',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = desktopTodayRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const now = deps.now();
        const { dayStart } = parsed.data;
        if (dayStart > now || dayStart < now - DAY_BACK_MS) fail('invalid', 'That is not today.');
        const messages = (
          deps.db
            .prepare('SELECT conversation, role, at, tools FROM messages WHERE at >= ? AND at <= ?')
            .all(dayStart, now) as { conversation: string; role: string; at: number; tools: string | null }[]
        ).map(row => ({ ...row, tools: parseTools(row.tools) }));
        const runs = (
          deps.db.prepare('SELECT started_at, status FROM ava_job_runs WHERE started_at >= ?').all(dayStart) as {
            started_at: number;
            status: string;
          }[]
        ).map(row => ({ startedAt: row.started_at, status: row.status }));
        // A call that began yesterday evening may run into today
        const meetings = (
          deps.db
            .prepare('SELECT started_at, entry FROM meetings WHERE started_at >= ?')
            .all(dayStart - DAY_BACK_MS) as {
            started_at: number;
            entry: string;
          }[]
        ).map(row => {
          let endedAt: number | null = null;
          try {
            const entry = JSON.parse(row.entry) as { endedAt?: unknown };
            endedAt = typeof entry.endedAt === 'number' ? entry.endedAt : null;
          } catch {
            // A broken line counts as a call still running
          }
          return { startedAt: row.started_at, endedAt };
        });
        // As the Inbox page counts them
        const approvals = deps.data
          .list('inbox')
          .map(item => inboxView(item, false))
          .filter(item => item.kind === 'approval' && item.status !== 'done').length;
        const tasks = deps.jobs.list().filter(
          job =>
            job.status === 'proposed' ||
            job.status === 'failed' ||
            // A repeating task whose last run failed, as the Tasks badge counts it
            (job.status === 'queued' && job.attempts === 0 && job.lastRun?.status === 'failed') ||
            (job.status === 'running' && Boolean(job.note?.startsWith('Waiting for your click'))),
        ).length;
        return json({
          ok: true,
          ...summarizeDay({ messages, runs, meetings, waiting: { approvals, tasks }, dayStart, now }),
          model: deps.modelHealth?.() ?? null,
          done: deps.activity?.doneToday(dayStart) ?? [],
        });
      },
    },
  ];
}
