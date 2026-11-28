import { BRAIN_AGENT_ROUTES, brainAgentsSyncRequestSchema } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { AgentRunner } from './runner';
import type { AgentStore } from './store';

/** The paired extension sends its created agents (auth 'api'); the ones Ava Brain now runs come back (D7c). */
export function agentRoutes(deps: { runner: AgentRunner }): Route[] {
  return [
    {
      method: 'POST',
      path: BRAIN_AGENT_ROUTES.sync,
      name: 'agents.sync',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 800_000,
      async handler({ body }) {
        const parsed = brainAgentsSyncRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json({ ok: true, ...deps.runner.sync(parsed.data.agents) });
      },
    },
  ];
}

/** Ava Brain's view of its agents for the Agents screen. */
export function brainAgentsSource(runner: AgentRunner, store: AgentStore) {
  return {
    held: () => runner.held(),
    agents: () => store.list(),
    nextRunAt: (id: string) => runner.nextRunAt(id),
    isRunning: (id: string) => runner.isRunning(id),
    lastRun: (id: string) => {
      const run = store.runs(id, 1)[0];
      if (!run || run.status === 'running') return null;
      // His answer is shown in a line: what it found, or why it failed
      return {
        at: run.endedAt ?? run.startedAt,
        status: run.status === 'ok' ? 'done' : 'failed',
        error: run.status === 'ok' ? (run.answer ?? '').slice(0, 300) || null : run.error,
      };
    },
    runNow: (id: string) => runner.runNow(id),
  };
}
