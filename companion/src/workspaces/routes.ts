import {
  desktopWorkspacesChangeRequestSchema,
  DESKTOP_WORKSPACES_ROUTES,
  productWidens,
  workspacesPushRequestSchema,
  WORKSPACES_ROUTES,
  workspaceStamp,
} from '@protocol';
import type { WorkspacesChange, WorkspacesMirror } from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { WorkspacesStore } from './store';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

const sameName = (a: string, b: string) =>
  a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Checks his change against what the browser last sent, and says whether it lets agents spend or offer more. Throws a
 * plain sentence for one made on an old picture or naming something no longer there. The extension checks again when
 * it makes it: this only spares him a change that cannot be made.
 */
export function checkWorkspacesChange(change: WorkspacesChange, mirror: WorkspacesMirror | null): boolean {
  if (!mirror) fail('not_found', 'The browser has not sent its workspaces yet. Open Chrome with Ava Copilot.');
  const workspace = (id: string) => {
    const found = mirror.workspaces.find(item => item.id === id);
    if (!found) fail('not_found', 'The browser has no such workspace. Open your browser so the list is current.');
    return found;
  };
  switch (change.kind) {
    case 'workspace-edit': {
      const before = workspace(change.id);
      if (workspaceStamp(before) !== change.base) {
        fail('invalid', `“${before.name}” changed in the browser while you edited it. Look again.`);
      }
      const clash = mirror.workspaces.find(item => item.id !== change.id && sameName(item.name, change.name));
      if (clash) fail('invalid', `There's already a workspace called ${clash.name}. Pick another name.`);
      return false;
    }
    case 'workspace-default':
      if (change.id) workspace(change.id);
      return false;
    case 'item-move':
      workspace(change.to);
      return false;
    case 'offer-accept':
    case 'offer-dismiss':
      if (!mirror.offers.some(item => item.id === change.offerId)) {
        fail('not_found', 'That offer has been answered already.');
      }
      return false;
    case 'move-undo':
      if (!mirror.moves.some(item => item.id === change.moveId)) fail('not_found', 'That move is no longer on record.');
      return false;
    case 'product-save': {
      workspace(change.workspaceId);
      const before = mirror.products.find(item => item.workspaceId === change.workspaceId) ?? null;
      if ((before?.updatedAt ?? 0) !== change.base) {
        fail('invalid', 'The product changed in the browser while you edited it. Look again.');
      }
      return productWidens(before, change.profile);
    }
    case 'growth-read':
      workspace(change.workspaceId);
      return false;
    // The audience builder (docs/audience-builder.md): switching it on, or free fire, waits for his second click
    case 'audience-settings': {
      workspace(change.workspaceId);
      const before = (mirror.audience ?? []).find(item => item.workspaceId === change.workspaceId);
      return change.freeFire === true || (change.enabled === true && !before?.enabled);
    }
    case 'audience-profile':
    case 'audience-answer':
    case 'audience-stop':
    case 'audience-start':
    case 'audience-style-reset':
    case 'audience-dne':
    case 'audience-add':
    case 'audience-handoff':
      workspace(change.workspaceId);
      return false;
  }
}

/**
 * Workspaces, product profile and growth in the Ava app (docs/desktop-port.md §3, wave 2). The paired extension sends
 * its picture and takes his changes (auth 'api'); the window reads it and queues changes (auth 'desktop'). A budget or
 * beta rule raised needs his second click (`confirmed`): his click in the window, never a model's.
 */
export function workspacesRoutes(deps: { store: WorkspacesStore; now: () => number }): Route[] {
  return [
    {
      method: 'POST',
      path: WORKSPACES_ROUTES.push,
      name: 'workspaces.push',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 1_500_000,
      async handler({ body }) {
        const request = parse(workspacesPushRequestSchema, body);
        if (request.mirror) deps.store.putMirror(request.mirror, deps.now());
        deps.store.ack(request.ack);
        if (request.failed.length) deps.store.fail(request.failed, deps.now());
        return json({ ok: true, changes: deps.store.pending() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_WORKSPACES_ROUTES.read,
      name: 'desktop.workspaces',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        const kept = deps.store.mirror();
        return json({
          ok: true,
          mirror: kept?.mirror ?? null,
          receivedAt: kept?.receivedAt ?? null,
          pending: deps.store.pending(),
          failed: deps.store.failed(),
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_WORKSPACES_ROUTES.change,
      name: 'desktop.workspaces.change',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(desktopWorkspacesChangeRequestSchema, body);
        const widens = checkWorkspacesChange(request.change, deps.store.mirror()?.mirror ?? null);
        if (widens && !request.confirmed) {
          fail('forbidden', 'This lets agents act, spend or offer more: confirm it with a second click.');
        }
        const queued = deps.store.queue(request.change, deps.now());
        return json({ ok: true, id: queued.id });
      },
    },
  ];
}
