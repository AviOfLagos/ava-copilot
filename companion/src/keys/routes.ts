import {
  DESKTOP_ROUTES,
  KEYS_ROUTES,
  keysAgentRequestSchema,
  keysAnswerRequestSchema,
  keysAskRequestSchema,
  keysEventRequestSchema,
  keysWaitRequestSchema,
} from '@protocol';
import type { KeysActivity } from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { ProcessRunner } from '../sandbox/process';
import type { KeysDesk } from './desk';
import { listAgents, parseVaultLog, readActivity, setAgentOff } from './registry';
import { VAULT_BIN, vaultEnv } from './run';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

const ACTIVITY_SHOWN = 60;
const VAULT_LOG_CACHE_MS = 10_000;

/**
 * Ava Keys in the desktop app (#61). The Keys MCP processes (auth 'keys') hand over ask_human and report runs; the
 * app's window (auth 'desktop') reads the Keys view, answers an ask and switches an agent off or on. Nothing here
 * runs a secret or reads a value: offboard's log is read with `vault log`, which never decrypts.
 */
export function keysRoutes(deps: {
  desk: KeysDesk;
  home: string;
  runner: ProcessRunner;
  now: () => number;
  vaultBin?: string;
}): Route[] {
  const { desk } = deps;
  let vaultLog: { at: number; entries: KeysActivity[]; message: string | null } | null = null;

  const readVaultLog = async () => {
    if (vaultLog && deps.now() - vaultLog.at < VAULT_LOG_CACHE_MS) return vaultLog;
    try {
      const result = await deps.runner(deps.vaultBin ?? VAULT_BIN, ['log', String(ACTIVITY_SHOWN)], {
        env: vaultEnv(deps.home, deps.home),
        timeoutMs: 10_000,
        cwd: deps.home,
        maxOutputBytes: 200_000,
      });
      vaultLog =
        result.code === 0
          ? { at: deps.now(), entries: parseVaultLog(result.stdout), message: null }
          : { at: deps.now(), entries: [], message: 'The vault log could not be read.' };
    } catch {
      vaultLog = { at: deps.now(), entries: [], message: 'offboard is not installed on this Mac.' };
    }
    return vaultLog;
  };

  return [
    {
      method: 'POST',
      path: KEYS_ROUTES.ask,
      name: 'keys.ask',
      auth: 'keys',
      rate: 'keys',
      dedupe: true,
      maxBodyBytes: 8000,
      async handler({ body }) {
        const { requestId: _requestId, ...request } = parse(keysAskRequestSchema, body);
        return json({ ok: true, ...desk.ask(request) });
      },
    },
    {
      method: 'POST',
      path: KEYS_ROUTES.wait,
      name: 'keys.wait',
      auth: 'keys',
      rate: 'keys',
      async handler({ body }) {
        return json({ ok: true, answer: desk.wait(parse(keysWaitRequestSchema, body).id) });
      },
    },
    {
      method: 'POST',
      path: KEYS_ROUTES.event,
      name: 'keys.event',
      auth: 'keys',
      rate: 'keys',
      maxBodyBytes: 4000,
      async handler({ body }) {
        const { requestId: _requestId, ...event } = parse(keysEventRequestSchema, body);
        desk.event(event);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.keys,
      name: 'desktop.keys',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        desk.appSeen();
        const vault = await readVaultLog();
        const activity = [...readActivity(deps.home, ACTIVITY_SHOWN), ...vault.entries]
          .sort((a, b) => b.at - a.at)
          .slice(0, ACTIVITY_SHOWN);
        return json({
          ok: true,
          ...desk.view(),
          activity,
          agents: listAgents(deps.home),
          vaultMessage: vault.message,
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.keysAnswer,
      name: 'desktop.keysAnswer',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const request = parse(keysAnswerRequestSchema, body);
        if (!desk.answer(request.id, request.answer)) fail('not_found', 'That request is no longer waiting.');
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.keysAgent,
      name: 'desktop.keysAgent',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const request = parse(keysAgentRequestSchema, body);
        setAgentOff(deps.home, request.name, request.off);
        return json({ ok: true, agents: listAgents(deps.home) });
      },
    },
  ];
}
