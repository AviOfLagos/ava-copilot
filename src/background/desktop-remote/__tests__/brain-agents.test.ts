import { describe, expect, it, vi } from 'vitest';
import type { AgentProfile } from '@extension/storage';
import { BRAIN_AGENTS_HOLD_MS } from '@src/shared/lib/protocol/companion';
import { BRAIN_AGENTS_SYNC_MS, BrainAgentsSync, heldByBrain, toBrainAgents } from '../brain-agents';
import type { BrainHeld } from '../brain-agents';

const profile = (over: Partial<AgentProfile> = {}) =>
  ({
    id: 'agent-a',
    name: 'Mentions',
    avatar: 'M',
    instructions: 'Read the mentions.',
    charter: null,
    enabled: true,
    executor: 'browser',
    status: 'active',
    triggers: [
      { type: 'schedule', cron: '0 9 * * 1-5', timezone: 'Europe/London' },
      { type: 'tab', urlPattern: 'x.com' },
    ],
    budget: { dailyUsd: null, maxStepsPerRun: 12, runsPerDay: 4 },
    updatedAt: 7,
    ...over,
  }) as AgentProfile;

describe('toBrainAgents', () => {
  it('sends created browser agents with their schedules only', () => {
    const agents = toBrainAgents([
      profile(),
      profile({ id: 'draft', status: 'draft' }),
      profile({ id: 'mac', executor: 'companion' }),
      profile({ id: 'paused', pausedReason: 'Failed three times' }),
    ]);
    expect(agents.map(agent => agent.id)).toEqual(['agent-a', 'paused']);
    expect(agents[0]).toMatchObject({
      schedules: [{ cron: '0 9 * * 1-5', timezone: 'Europe/London' }],
      maxStepsPerRun: 12,
      runsPerDay: 4,
      enabled: true,
    });
    // Paused by itself: Ava Brain does not run it either
    expect(agents[1].enabled).toBe(false);
  });
});

describe('BrainAgentsSync', () => {
  it('sends when the agents change or a minute went by, and holds only while Ava Brain answers', async () => {
    let now = 1_000;
    let held: BrainHeld = { ids: [], at: 0 };
    let agents = [profile()];
    const sync = vi.fn(async () => ({ held: ['agent-a'] }));
    const worker = new BrainAgentsSync({
      agents: async () => agents,
      sync,
      getHeld: async () => held,
      setHeld: async next => {
        held = next;
      },
      now: () => now,
    });
    await worker.tick();
    await worker.tick();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(await worker.holds('agent-a')).toBe(true);
    expect(await worker.holds('other')).toBe(false);
    // Asking is fresh each time (a schedule may fire just after Chrome started)
    expect(sync).toHaveBeenCalledTimes(3);
    sync.mockClear();

    agents = [profile({ instructions: 'Changed.' })];
    await worker.tick();
    expect(sync).toHaveBeenCalledTimes(1);
    now += BRAIN_AGENTS_SYNC_MS;
    await worker.tick();
    expect(sync).toHaveBeenCalledTimes(2);

    // Ava Brain stops answering: after a while the schedules run here again
    sync.mockRejectedValue(new Error('offline'));
    now += BRAIN_AGENTS_SYNC_MS;
    await expect(worker.tick()).rejects.toThrow('offline');
    now += BRAIN_AGENTS_HOLD_MS;
    expect(await worker.holds('agent-a')).toBe(false);
    // A time Ava Brain said it ran is never run here, even when it no longer holds the agent
    held = { ids: [], at: now, ran: [{ agentId: 'agent-a', dueAt: 900 }] };
    expect(await worker.holds('agent-a', 900)).toBe(true);
    expect(await worker.holds('agent-a', 901)).toBe(false);
    expect(heldByBrain({ ids: ['agent-a'], at: now }, 'agent-a', now)).toBe(true);
  });
});
