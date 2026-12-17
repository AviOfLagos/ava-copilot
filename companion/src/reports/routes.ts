import { DESKTOP_REPORTS_ROUTES, desktopReportsTokenRequestSchema } from '@protocol';
import type { DesktopReportsReply } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { KeyStore } from '../workflows/keys';
import { GITHUB_TOKEN_REF, REPORTS_REPO } from './github';
import type { SelfReports } from './reports';

const RECENT = 10;

/** Settings › Connections: GitHub for reports (docs/self-reports.md). The token goes in; it never comes out. */
export function reportsRoutes(deps: { reports: SelfReports; keys: KeyStore; persist: boolean }): Route[] {
  const status = async (): Promise<DesktopReportsReply> => ({
    ok: true,
    connected: Boolean(await deps.keys.get(GITHUB_TOKEN_REF).catch(() => null)),
    repo: REPORTS_REPO,
    recent: deps.reports
      .log()
      .filter(entry => entry.outcome !== 'blocked')
      .slice(-RECENT)
      .reverse()
      .map(({ at, outcome, title, issue, url }) => ({ at, outcome, title, issue, url })),
    alerts: deps.reports.alerts().reverse(),
  });
  return [
    {
      method: 'POST',
      path: DESKTOP_REPORTS_ROUTES.status,
      name: 'desktop.selfReports',
      auth: 'desktop',
      rate: 'desktop',
      handler: async () => json(await status()),
    },
    {
      method: 'POST',
      path: DESKTOP_REPORTS_ROUTES.token,
      name: 'desktop.selfReports.token',
      auth: 'desktop',
      rate: 'desktop',
      maxBodyBytes: 2_000,
      handler: async ({ body }) => {
        const parsed = desktopReportsTokenRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'That does not look like a GitHub token (it starts with github_pat_).');
        if (parsed.data.token) await deps.keys.set(GITHUB_TOKEN_REF, parsed.data.token, deps.persist);
        else await deps.keys.delete(GITHUB_TOKEN_REF);
        return json(await status());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_REPORTS_ROUTES.dismiss,
      name: 'desktop.selfReports.dismiss',
      auth: 'desktop',
      rate: 'desktop',
      handler: async () => {
        deps.reports.dismissAlerts();
        return json(await status());
      },
    },
  ];
}
