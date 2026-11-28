import { describe, expect, it, vi } from 'vitest';
import type { JobRecord, KnowledgeItem, RunRecord } from '@extension/storage';
import { desktopAgentsSnapshotSchema } from '@src/shared/lib/protocol/companion';
import type { DesktopAgentCommand } from '@src/shared/lib/protocol/companion';
import { agentRecord, profile } from '../../agents/__tests__/fixtures';
import type { AgentClicks, AgentsSnapshotInput } from '../agents';

vi.mock('@extension/i18n', () => ({ t: (key: string) => key }));

const { AgentsRelay, buildAgentsSnapshot, runAgentClick, SNAPSHOT_BUDGET_BYTES } = await import('../agents');

// The Agents screen of the desktop app (#38): the picture of the agents, and his clicks run with the panel's calls

const input = (overrides: Partial<AgentsSnapshotInput> = {}): AgentsSnapshotInput => ({
  agents: [],
  openRuns: [],
  lastRuns: new Map(),
  jobs: [],
  waits: new Map(),
  kbItems: [],
  workspaces: new Map(),
  personalities: new Map(),
  spentToday: new Map(),
  ...overrides,
});

const run = (overrides: Partial<RunRecord>): RunRecord => ({
  id: 'r1',
  kind: 'agent',
  workflowId: null,
  agentId: null,
  workspaceId: null,
  trigger: { type: 'manual', detail: '' },
  status: 'succeeded' as RunRecord['status'],
  tainted: false,
  startedAt: 1000,
  endedAt: 2000,
  leaseUntil: null,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0.12,
  error: null,
  ...overrides,
});

const item = (overrides: Partial<KnowledgeItem>) => ({ title: 'Note', sourceDate: 1, ...overrides }) as KnowledgeItem;

describe('buildAgentsSnapshot', () => {
  it('says where each agent stands, what waits for him, and why a draft cannot be kept as it is', () => {
    const social = agentRecord({ id: 'social', name: 'Social', owns: ['social posts'], publishes: ['social.found'] });
    const lead = agentRecord({
      id: 'lead',
      name: 'Growth Lead',
      template: 'growth_lead',
      subscribes: ['social.found'],
    });
    const waiting = agentRecord({ id: 'mail', name: 'Mail', personalityId: 'p1', voices: { kokoro: 'af_heart' } });
    const draft = {
      ...agentRecord({ id: 'new', status: 'draft', name: 'Draft' }),
      draft: {
        profile: profile({ name: 'Poster', owns: ['Social posts'] }),
        base: null,
        request: 'post for me',
        createdAt: 1,
      },
    };
    const snapshot = buildAgentsSnapshot(
      input({
        agents: [social, lead, waiting, draft],
        openRuns: [run({ id: 'open', agentId: 'mail', status: 'waiting_user' as RunRecord['status'] })],
        lastRuns: new Map([['social', run({ agentId: 'social', error: { kind: 'x', message: 'Page did not load' } })]]),
        jobs: [
          { key: 'agent:social:0', status: 'scheduled', runAt: 9000 } as JobRecord,
          { key: 'agent:social:1', status: 'scheduled', runAt: 5000 } as JobRecord,
        ],
        waits: new Map([['open', 'needs you to sign in on x.com']]),
        kbItems: [
          item({ agentId: 'social', scope: 'private', title: 'Mine' }),
          item({ scope: 'team', title: 'Ours', sourceDate: 5 }),
          item({ scope: 'team', title: 'Older', sourceDate: 2 }),
        ],
        personalities: new Map([['p1', { name: 'Calm', icon: '🌿' }]]),
        spentToday: new Map([['social', 0.3]]),
      }),
    );
    const byId = Object.fromEntries(snapshot.agents.map(agent => [agent.id, agent]));
    expect(byId.social).toMatchObject({
      state: 'idle',
      nextRunAt: 5000,
      lastRun: { status: 'succeeded', error: 'Page did not load' },
      memory: { count: 1, recent: ['Mine'] },
      spentTodayUsd: 0.3,
      clash: null,
      waiting: null,
    });
    expect(byId.lead).toMatchObject({ lead: true });
    expect(byId.mail).toMatchObject({
      state: 'waiting',
      waiting: 'needs you to sign in on x.com',
      personality: { name: 'Calm' },
      voice: 'kokoro: af_heart',
    });
    // A draft shows what it would be, and that its area is taken
    expect(byId.new).toMatchObject({
      state: 'draft',
      name: 'Poster',
      request: 'post for me',
      clash: { area: 'Social posts', ownerId: 'social', owner: 'Social' },
    });
    expect(snapshot.teamMemory).toEqual({ count: 2, recent: ['Ours', 'Older'] });
  });
});

const clicks = (): AgentClicks & { calls: unknown[][] } => {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  return {
    calls,
    setEnabled: record('setEnabled'),
    run: record('run'),
    confirm: async id => {
      calls.push(['confirm', id]);
      throw new Error('"Social" already owns social posts.');
    },
    discard: record('discard'),
    update: record('update'),
    saveDraft: record('saveDraft'),
    get: async id =>
      id === 'new'
        ? {
            ...agentRecord({ id: 'new', status: 'draft' }),
            draft: { profile: profile({ owns: ['social posts', 'replies'] }), base: null, request: 'r', createdAt: 1 },
          }
        : id === 'changed'
          ? {
              ...agentRecord({ id }),
              draft: { profile: profile(), base: profile(), request: 'r', createdAt: 7 },
            }
          : agentRecord({ id, owns: ['Social posts', 'replies'] }),
  };
};

const command = (overrides: Partial<DesktopAgentCommand>): DesktopAgentCommand => ({
  id: 'ac_aaaaaaaaaa',
  at: 0,
  kind: 'pause',
  agentId: 'a1',
  ...overrides,
});

describe('buildAgentsSnapshot limits', () => {
  it('always passes what Ava Brain checks: a long page pattern, a big team', () => {
    const agents = Array.from({ length: 60 }, (_, index) =>
      agentRecord({
        id: `a${index}`,
        instructions: '指示'.repeat(1999),
        triggers: [{ type: 'tab', urlPattern: `https://example.com/${'x'.repeat(280)}` }],
      }),
    );
    const snapshot = buildAgentsSnapshot(input({ agents }));
    expect(desktopAgentsSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(snapshot)).length).toBeLessThanOrEqual(SNAPSHOT_BUDGET_BYTES);
  });
});

describe('runAgentClick', () => {
  it('maps each click to the service call, and an error to his sentence', async () => {
    const service = clicks();
    expect(await runAgentClick(service, command({ kind: 'resume' }))).toMatchObject({ ok: true });
    expect(await runAgentClick(service, command({ kind: 'confirm', agentId: 'changed', draftAt: 7 }))).toEqual({
      id: 'ac_aaaaaaaaaa',
      ok: false,
      message: '"Social" already owns social posts.',
    });
    // Ava changed the draft after he looked: not kept unseen
    expect(await runAgentClick(service, command({ kind: 'confirm', agentId: 'changed', draftAt: 3 }))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed since you looked/),
    });
    await runAgentClick(service, command({ kind: 'drop_area', area: 'social posts' }));
    await runAgentClick(service, command({ kind: 'drop_area', agentId: 'new', area: 'Social Posts' }));
    await runAgentClick(service, command({ kind: 'edit', fields: { charter: null } }));
    expect(await runAgentClick(service, command({ kind: 'edit', fields: {} }))).toMatchObject({ ok: false });
    expect(service.calls).toEqual([
      ['setEnabled', 'a1', true],
      ['confirm', 'changed'],
      ['update', 'a1', { owns: ['replies'] }],
      // A draft changes as a draft
      ['saveDraft', { agentId: 'new', profile: expect.objectContaining({ owns: ['replies'] }), request: 'r' }],
      ['update', 'a1', { charter: null }],
    ]);
  });
});

describe('AgentsRelay', () => {
  it('sends often only while the window watches, and runs a click once', async () => {
    let now = 0;
    const service = clicks();
    const done: unknown[] = [];
    let handed: DesktopAgentCommand[] = [command({ kind: 'run' })];
    let watched = false;
    const push = vi.fn(async () => ({ commands: handed, watched }));
    const relay = new AgentsRelay({
      snapshot: async () => ({ agents: [], teamMemory: { count: 0, recent: [] } }),
      push,
      done: async results => {
        done.push(...results);
      },
      now: () => now,
      clicks: service,
    });
    await relay.tick();
    // Ava Brain lost the "done": the same click comes again (after the idle wait), and is not run twice
    now += 20_000;
    await relay.tick();
    expect(service.calls).toEqual([['run', 'a1']]);
    expect(done).toHaveLength(2);
    handed = [];
    const pushes = push.mock.calls.length;
    // Nobody watching: nothing before the idle wait is over
    now += 4000;
    await relay.tick();
    expect(push.mock.calls.length).toBe(pushes);
    watched = true;
    now += 16_000;
    await relay.tick();
    // Watched now: every 4 seconds
    now += 4000;
    await relay.tick();
    expect(push.mock.calls.length).toBe(pushes + 2);
    // A failed push waits the idle time too, never every tick
    push.mockRejectedValueOnce(new Error('closed'));
    now += 4000;
    await relay.tick().catch(() => {});
    now += 4000;
    await relay.tick();
    expect(push.mock.calls.length).toBe(pushes + 3);
  });
});
