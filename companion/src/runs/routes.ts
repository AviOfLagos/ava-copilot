import { DESKTOP_RUNS_ROUTES, desktopRunsRequestSchema } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { RunLog } from './store';

/** The local run log for the app's Settings › Runs (#179): read-only, content-free. */
export function runLogRoutes(deps: { runs: RunLog }): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_RUNS_ROUTES.list,
      name: 'desktop.runs',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = desktopRunsRequestSchema.safeParse(body ?? {});
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, runs: deps.runs.list(parsed.data.limit), totals: deps.runs.totals() });
      },
    },
  ];
}
