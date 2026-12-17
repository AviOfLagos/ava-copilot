import {
  DESKTOP_JOB_ROUTES,
  desktopJobCommandRequestSchema,
  desktopJobCreateRequestSchema,
  desktopJobGetRequestSchema,
  desktopJobWatchingRequestSchema,
  desktopJobWatchRequestSchema,
} from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { JobRunner } from './runner';
import type { JobStore } from './store';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

/** The app's Tasks page (docs/desktop-tasks-browser.md, part 2): Ava's jobs, one job with its runs, his clicks. */
export function jobRoutes(deps: { runner: JobRunner; store: JobStore }): Route[] {
  const route = (path: string, name: string, handler: Route['handler'], dedupe = false): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    ...(dedupe ? { dedupe: true } : {}),
    handler,
  });
  const one = (id: string) => {
    const job = deps.store.get(id);
    if (!job) fail('not_found', 'That task is gone.');
    return { ok: true, job, runs: deps.store.runs(id) };
  };
  return [
    route(DESKTOP_JOB_ROUTES.list, 'desktop.jobs', async () =>
      json({ ok: true, jobs: deps.store.list(), ready: deps.runner.ready() }),
    ),
    route(DESKTOP_JOB_ROUTES.get, 'desktop.job', async ({ body }) =>
      json(one(parse(desktopJobGetRequestSchema, body).id)),
    ),
    route(
      DESKTOP_JOB_ROUTES.create,
      'desktop.jobCreate',
      async ({ body }) => {
        const request = parse(desktopJobCreateRequestSchema, body);
        // His own click in the app: it runs, it is not only proposed
        const job = deps.runner.create({
          title: request.title,
          instructions: request.instructions,
          schedule: request.schedule,
          origin: 'app',
          proposed: false,
          taskId: request.taskId ?? null,
        });
        return json(one(job.id));
      },
      true,
    ),
    // "Keep watching" on a chat (#434): only his click starts one
    route(
      DESKTOP_JOB_ROUTES.watch,
      'desktop.jobWatch',
      async ({ body }) => {
        const request = parse(desktopJobWatchRequestSchema, body);
        const job = deps.runner.watch({
          chatId: request.chatId,
          lookFor: request.lookFor,
          everyMinutes: request.everyMinutes,
          forHours: request.forHours,
        });
        return json(one(job.id));
      },
      true,
    ),
    route(DESKTOP_JOB_ROUTES.watching, 'desktop.jobWatching', async ({ body }) =>
      json({ ok: true, job: deps.store.watching(parse(desktopJobWatchingRequestSchema, body).chatId) }),
    ),
    route(DESKTOP_JOB_ROUTES.command, 'desktop.jobCommand', async ({ body }) => {
      const request = parse(desktopJobCommandRequestSchema, body);
      const job = deps.runner.command(request.id, request.command);
      return json(job ? one(job.id) : { ok: true, job: null, runs: [] });
    }),
  ];
}
