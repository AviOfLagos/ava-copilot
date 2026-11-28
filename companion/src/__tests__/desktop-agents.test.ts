import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP_ROUTES, desktopAgentsPushReplySchema, desktopAgentsViewReplySchema } from '@protocol';
import type { DesktopAgentsSnapshot } from '@protocol';
import { AGENT_COMMAND_MAX_AGE_MS, AGENT_COMMANDS_MAX, DesktopAgents } from '../desktop/agents';
import { startTestBrain } from './helpers';

// The Agents screen of the desktop app (#38): the extension's picture of the agents, and his clicks back to it

const SNAPSHOT: DesktopAgentsSnapshot = { agents: [], teamMemory: { count: 0, recent: [] } };

describe('DesktopAgents', () => {
  it('keeps the newest picture, and his clicks until the extension says how each went', () => {
    let now = 1_000;
    const agents = new DesktopAgents(() => now);
    expect(agents.view()).toMatchObject({ snapshot: null, at: 0, pending: [] });
    const id = agents.command({ kind: 'pause', agentId: 'a1' });
    // The window just read: it watches
    const pushed = agents.push(SNAPSHOT);
    expect(pushed.watched).toBe(true);
    expect(pushed.commands.map(command => command.id)).toEqual([id]);
    // Handed again until done
    expect(agents.push(SNAPSHOT).commands).toHaveLength(1);
    agents.done([{ id, ok: false, message: 'Create the agent first.' }]);
    expect(agents.push(SNAPSHOT).commands).toEqual([]);
    expect(agents.view()).toMatchObject({ at: now, pending: [], results: [{ id, ok: false }] });
    now += 20_000;
    expect(agents.push(SNAPSHOT).watched).toBe(false);
  });

  it('drops clicks the browser did not take in time, or too many, and says so', () => {
    let now = 0;
    const agents = new DesktopAgents(() => now);
    const old = agents.command({ kind: 'run', agentId: 'a1' });
    now += AGENT_COMMAND_MAX_AGE_MS + 1;
    expect(agents.push(SNAPSHOT).commands).toEqual([]);
    expect(agents.view().results).toEqual([expect.objectContaining({ id: old, ok: false })]);
    const first = agents.command({ kind: 'run', agentId: 'a1' });
    for (let i = 0; i < AGENT_COMMANDS_MAX; i++) agents.command({ kind: 'run', agentId: 'a1' });
    expect(agents.view().pending).toHaveLength(AGENT_COMMANDS_MAX);
    expect(agents.view().pending).not.toContain(first);
  });
});

describe('desktop agents routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  it('the window reads and clicks with its token; only the paired extension sends and takes', async () => {
    test = await startTestBrain();
    const app = test.brain.desktopToken;
    const desktop = (path: string, body: unknown = {}) =>
      test.api(path, { method: 'POST', origin: null, token: app, body: JSON.stringify(body) });
    await test.pair();

    const click = await desktop(DESKTOP_ROUTES.agentsCommand, {
      requestId: 'req-000001',
      kind: 'drop_area',
      agentId: 'a1',
      area: 'social posts',
    });
    expect(click.status).toBe(200);
    const { id } = (await click.json()) as { id: string };
    // Not a click it knows, and not the extension's routes
    expect(
      (await desktop(DESKTOP_ROUTES.agentsCommand, { requestId: 'req-000002', kind: 'delete', agentId: 'a1' })).status,
    ).toBe(400);
    expect((await desktop(DESKTOP_ROUTES.agentsPush, { snapshot: SNAPSHOT })).status).toBe(403);
    // The extension's token cannot click for him
    expect(
      (
        await test.api(DESKTOP_ROUTES.agentsCommand, {
          method: 'POST',
          body: JSON.stringify({ requestId: 'req-000003', kind: 'pause', agentId: 'a1' }),
        })
      ).status,
    ).toBe(403);

    const pushed = desktopAgentsPushReplySchema.parse(
      await (
        await test.api(DESKTOP_ROUTES.agentsPush, { method: 'POST', body: JSON.stringify({ snapshot: SNAPSHOT }) })
      ).json(),
    );
    expect(pushed.commands).toEqual([expect.objectContaining({ id, kind: 'drop_area', area: 'social posts' })]);
    await test.api(DESKTOP_ROUTES.agentsDone, {
      method: 'POST',
      body: JSON.stringify({ results: [{ id, ok: true, message: null }] }),
    });
    const view = desktopAgentsViewReplySchema.parse(await (await desktop(DESKTOP_ROUTES.agents)).json());
    expect(view.snapshot).toEqual(SNAPSHOT);
    expect(view.pending).toEqual([]);
    expect(view.results).toEqual([{ id, ok: true, message: null }]);
  });
});
