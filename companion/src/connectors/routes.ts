import {
  AVA_CONNECTORS_ROUTES,
  avaConnectorCallRequestSchema,
  mailStopRequestSchema,
  BRAIN_CONNECTOR_CALLBACK_PATH,
  brainConnectorWidens,
  DESKTOP_BRAIN_CONNECTORS_ROUTES,
  desktopBrainConnectorsChangeRequestSchema,
} from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route, RouteResult } from '../http/server';
import type { ConnectorHub } from './hub';

const escape = (text: string) =>
  text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** The page he sees in his browser after signing in: words only, no script, nothing loaded. */
export function signInPage(ok: boolean, message: string): RouteResult {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ava</title><style>body{font:16px -apple-system,system-ui,sans-serif;max-width:34rem;margin:20vh auto;padding:0 1.5rem;color:#222}h1{font-size:1.25rem}</style></head><body><h1>${ok ? 'Signed in' : 'Not signed in'}</h1><p>${escape(message)}</p></body></html>`;
  return {
    kind: 'raw',
    status: ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
    body,
  };
}

/** Ava's own connectors (docs/desktop-app.md §7.12): the window's list and changes, and the sign-in's way back. */
export function brainConnectorsRoutes(deps: { hub: ConnectorHub }): Route[] {
  const { hub } = deps;
  return [
    {
      // The window calls every view route with POST (desktop/src/main/brain.ts)
      method: 'POST',
      path: DESKTOP_BRAIN_CONNECTORS_ROUTES.list,
      name: 'desktop.brainConnectors',
      auth: 'desktop',
      rate: 'desktop',
      handler: async () => json({ ok: true, connectors: hub.list() }),
    },
    {
      method: 'POST',
      path: DESKTOP_BRAIN_CONNECTORS_ROUTES.change,
      name: 'desktop.brainConnectors.change',
      auth: 'desktop',
      rate: 'desktop',
      maxBodyBytes: 16_000,
      handler: async ({ body }) => {
        const parsed = desktopBrainConnectorsChangeRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const { change, confirmed } = parsed.data;
        const before = change.kind === 'tool-policy' ? hub.policyOf(change.id, change.tool) : null;
        if (brainConnectorWidens(change, before) && !confirmed) {
          fail('forbidden', 'This gives Ava more access: confirm it first.');
        }
        await hub.change(change);
        return json({ ok: true, connectors: hub.list() });
      },
    },
    // The paired extension (docs/desktop-app.md §7.13): Ava's connectors as it may use them, and a call through them
    {
      method: 'POST',
      path: AVA_CONNECTORS_ROUTES.list,
      name: 'avaConnectors.list',
      auth: 'api',
      rate: 'read',
      handler: async () => json({ ok: true, connectors: hub.forBrowser() }),
    },
    {
      method: 'POST',
      path: AVA_CONNECTORS_ROUTES.call,
      name: 'avaConnectors.call',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 1_000_000,
      handler: async ({ body, signal }) => {
        const parsed = avaConnectorCallRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        const { id, tool, args, approved, hash, caller } = parsed.data;
        const result = await hub.callForBrowser(id, tool, args, { signal, approved, hash, caller });
        // Untrusted: the extension wraps it before any model sees it
        return json({ ok: true, isError: result.isError, content: [{ type: 'text', text: result.text }] });
      },
    },
    {
      method: 'POST',
      path: AVA_CONNECTORS_ROUTES.mailStop,
      name: 'avaConnectors.mailStop',
      auth: 'api',
      rate: 'run',
      handler: async ({ body }) => {
        const parsed = mailStopRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, added: hub.stopMailFromBrowser(parsed.data.stops) });
      },
    },
    {
      // His browser, sent back by the service: checked by the one-time state, not by a token
      method: 'GET',
      path: BRAIN_CONNECTOR_CALLBACK_PATH,
      name: 'connectors.callback',
      auth: 'view',
      rate: 'pair',
      handler: async ({ query }) => {
        const result = await hub.finishSignIn({
          state: query.get('state'),
          code: query.get('code'),
          error: query.get('error'),
        });
        return signInPage(result.ok, result.message);
      },
    },
  ];
}
