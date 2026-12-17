import type { z } from 'zod';
import {
  DESKTOP_PERMISSIONS_ROUTES,
  permissionsDecideRequestSchema,
  permissionsLogRequestSchema,
  permissionsModeRequestSchema,
  permissionsResetRequestSchema,
  permissionsRuleRemoveRequestSchema,
  permissionsToolRequestSchema,
} from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { Assistant } from '../assistant/loop';
import { ASKS_EACH_TIME, AVA_TOOLS, DANGEROUS_MODES } from './store';
import type { PermissionsStore } from './store';
import type { PairingStore } from '../auth/pairing';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
  return parsed.data;
}

/**
 * Settings › Permissions and the chat's ask cards (docs/desktop-chat-parity.md, PR 2), auth 'desktop': the mode, a rule
 * per tool, back to how Ava came, the log, and his click on a card.
 */
export function permissionsRoutes(deps: {
  permissions: PermissionsStore;
  assistant: Pick<Assistant, 'decide'>;
  // His "Pair a browser again": a browser already paired is replaced only through this click or a code
  pairing?: Pick<PairingStore, 'allowAutoPair'>;
}): Route[] {
  const { permissions, assistant } = deps;
  const route = (path: string, name: string, handler: Route['handler'], extra: Partial<Route> = {}): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'view',
    handler,
    ...extra,
  });
  const view = () =>
    json({ ok: true, mode: permissions.mode(), tools: permissions.list(), rules: permissions.rules() });
  return [
    route(DESKTOP_PERMISSIONS_ROUTES.read, 'permissions.read', async () => view()),
    route(
      DESKTOP_PERMISSIONS_ROUTES.mode,
      'permissions.mode',
      async ({ body }) => {
        const { mode, confirmed } = parse(permissionsModeRequestSchema, body);
        // A mode that skips asks needs his yes on the window's "are you sure" (DANGEROUS_MODES)
        if (DANGEROUS_MODES.has(mode) && confirmed !== true) {
          permissions.log({
            conversation: 'settings',
            tool: 'permission_mode',
            summary: `to ${mode}`,
            outcome: 'not-done',
            reason: 'unconfirmed',
          });
          fail('invalid', 'Auto-accept skips asks, so it needs your yes in Settings › Permissions & safety.');
        }
        permissions.setMode(mode);
        return view();
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_PERMISSIONS_ROUTES.tool,
      'permissions.tool',
      async ({ body }) => {
        const { tool, policy } = parse(permissionsToolRequestSchema, body);
        const info = AVA_TOOLS.find(item => item.name === tool);
        if (!info) fail('not_found', 'Ava has no tool by that name.');
        if (info.kind === 'send' && policy === 'always') fail('invalid', 'A message to someone always asks you first.');
        if (ASKS_EACH_TIME.has(tool) && policy === 'always')
          fail('invalid', 'This can cost more, so it always asks you first.');
        permissions.setPolicy(tool, policy);
        return view();
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_PERMISSIONS_ROUTES.reset,
      'permissions.reset',
      async ({ body }) => {
        parse(permissionsResetRequestSchema, body);
        permissions.reset();
        return view();
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_PERMISSIONS_ROUTES.ruleRemove,
      'permissions.ruleRemove',
      async ({ body }) => {
        const { tool, scope } = parse(permissionsRuleRemoveRequestSchema, body);
        permissions.removeRule(tool, scope);
        return view();
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_PERMISSIONS_ROUTES.pairAgain,
      'permissions.pairAgain',
      async ({ body }) => {
        parse(permissionsResetRequestSchema, body);
        if (!deps.pairing) fail('unavailable', 'This Ava Brain cannot pair a browser from here.');
        return json({ ok: true, until: deps.pairing.allowAutoPair() });
      },
      { dedupe: true },
    ),
    route(DESKTOP_PERMISSIONS_ROUTES.log, 'permissions.log', async ({ body }) => {
      const { limit, tool } = parse(permissionsLogRequestSchema, body);
      return json({ ok: true, entries: permissions.recent(limit, tool), reasons: permissions.reasonCounts(tool) });
    }),
    route(
      DESKTOP_PERMISSIONS_ROUTES.clearLog,
      'permissions.clearLog',
      async ({ body }) => {
        parse(permissionsResetRequestSchema, body);
        permissions.clearLog();
        return json({ ok: true, entries: [], reasons: {} });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_PERMISSIONS_ROUTES.decide,
      'permissions.decide',
      async ({ body }) => {
        const { chatId, code, decision } = parse(permissionsDecideRequestSchema, body);
        return json({ ok: true, settled: assistant.decide(chatId, code, decision) });
      },
      // His click reaches Ava at once, whatever else the window is reading
      { dedupe: true, rate: 'desktop' },
    ),
  ];
}
