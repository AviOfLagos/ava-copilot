import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import type { BrainAgent, DesktopAgentsSnapshot } from '@protocol';
import { Capabilities } from '../assistant/capabilities/capability';
import { Assistant } from '../assistant/loop';
import type { AgentTurn } from '../assistant/loop';
import { AvaStore } from '../assistant/store';
import { brainAgentsSource } from '../agents/routes';
import { AGENT_CATCH_UP_MS, AgentRunner } from '../agents/runner';
import { AgentStore } from '../agents/store';
import { DesktopAgents } from '../desktop/agents';
import { memoryLogger } from '../log';
import { memoryKeys } from './helpers';

const MINUTE = 60_000;
// Monday 2 March 2026, 08:00 UTC
const START = Date.UTC(2026, 2, 2, 8, 0);

const agent = (over: Partial<BrainAgent> = {}): BrainAgent => ({
  id: 'agent-mentions',
  name: 'Mentions',
  avatar: 'M',
  instructions: 'Read the mentions and say which need an answer.',
  charter: null,
  enabled: true,
  schedules: [{ cron: '0 9 * * *', timezone: 'UTC' }],
  maxStepsPerRun: 8,
  runsPerDay: 5,
  updatedAt: 1,
  ...over,
});

function setup(options: { ready?: boolean; answer?: (turn: AgentTurn) => Promise<string> } = {}) {
  let now = START;
  let ready = options.ready ?? true;
  const turns: AgentTurn[] = [];
  const avaStore = new AvaStore(':memory:');
  const store = new AgentStore(avaStore.database);
  const runner = new AgentRunner({
    store,
    assistant: {
      ready: () => ready,
      runAgent: async turn => {
        turns.push(turn);
        return options.answer ? options.answer(turn) : 'Two mentions need an answer.';
      },
    },
    plainError: error => (error as Error).message,
    log: memoryLogger(),
    now: () => now,
    timeZone: 'UTC',
  });
  return {
    runner,
    store,
    turns,
    at: (ms: number) => (now = ms),
    setReady: (value: boolean) => (ready = value),
  };
}

describe('AgentRunner', () => {
  it('holds the schedules of switched-on agents once a model is set', () => {
    const test = setup({ ready: false });
    expect(
      test.runner.sync([agent(), agent({ id: 'off', enabled: false }), agent({ id: 'none', schedules: [] })]).held,
    ).toEqual([]);
    test.setReady(true);
    expect(test.runner.held()).toEqual(['agent-mentions']);
    // An agent the extension no longer has is gone
    test.runner.sync([]);
    expect(test.store.list()).toEqual([]);
  });

  it('runs a schedule at its time, once, and keeps the answer', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    expect(test.runner.nextRunAt('agent-mentions')).toBe(START + 60 * MINUTE);
    test.at(START + 30 * MINUTE);
    test.runner.tick();
    expect(test.turns).toEqual([]);
    test.at(START + 60 * MINUTE + 10_000);
    test.runner.tick();
    test.runner.tick();
    await test.runner.settled();
    expect(test.turns).toHaveLength(1);
    expect(test.turns[0]).toMatchObject({ conversation: 'ag:agent-mentions', name: 'Mentions', steps: 8 });
    expect(test.turns[0].occasion).toContain('Its schedule');
    expect(test.store.runs('agent-mentions')[0]).toMatchObject({
      status: 'ok',
      answer: 'Two mentions need an answer.',
    });
    expect(test.runner.nextRunAt('agent-mentions')).toBe(START + 25 * 60 * MINUTE);
  });

  it('skips a time missed by more than two hours', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    test.at(START + 60 * MINUTE + AGENT_CATCH_UP_MS + MINUTE);
    test.runner.tick();
    await test.runner.settled();
    expect(test.turns).toEqual([]);
  });

  it('after a restart, runs only what the extension left to it', async () => {
    const avaStore = new AvaStore(':memory:');
    const make = (now: number) => {
      const turns: AgentTurn[] = [];
      const runner = new AgentRunner({
        store: new AgentStore(avaStore.database),
        assistant: { ready: () => true, runAgent: async turn => (turns.push(turn), 'ok') },
        plainError: error => String(error),
        log: memoryLogger(),
        now: () => now,
        timeZone: 'UTC',
      });
      return { runner, turns };
    };
    // Last synced at 08:59; stopped; back at 09:01: the extension still left 09:00 to it, so it runs here
    const before = make(START + 59 * MINUTE);
    before.runner.sync([agent()]);
    await before.runner.stop();
    const soon = make(START + 61 * MINUTE);
    soon.runner.start();
    soon.runner.tick();
    await soon.runner.stop();
    expect(soon.turns).toHaveLength(1);

    // Back at 09:30, past the hold: the extension ran 09:00 itself, so nothing runs late here
    const avaStore2 = new AvaStore(':memory:');
    const late = new AgentStore(avaStore2.database);
    const lateTurns: AgentTurn[] = [];
    const first = new AgentRunner({
      store: late,
      assistant: { ready: () => true, runAgent: async turn => (lateTurns.push(turn), 'ok') },
      plainError: String,
      log: memoryLogger(),
      now: () => START + 50 * MINUTE,
      timeZone: 'UTC',
    });
    first.sync([agent()]);
    await first.stop();
    const second = new AgentRunner({
      store: late,
      assistant: { ready: () => true, runAgent: async turn => (lateTurns.push(turn), 'ok') },
      plainError: String,
      log: memoryLogger(),
      now: () => START + 90 * MINUTE,
      timeZone: 'UTC',
    });
    second.start();
    second.tick();
    await second.stop();
    expect(lateTurns).toEqual([]);
  });

  it('lets times pass without a run while it has no model (the extension ran them)', async () => {
    const test = setup({ ready: false });
    test.runner.sync([agent()]);
    test.at(START + 61 * MINUTE);
    test.runner.tick();
    test.setReady(true);
    test.at(START + 62 * MINUTE);
    test.runner.tick();
    await test.runner.settled();
    expect(test.turns).toEqual([]);
    expect(test.runner.nextRunAt('agent-mentions')).toBe(START + 25 * 60 * MINUTE);
  });

  it('starts nothing once stopped, and says which times it ran', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    test.at(START + 60 * MINUTE + 1000);
    // The run is recorded as it starts, so its time is never run twice
    test.runner.sync([agent()]);
    await test.runner.settled();
    expect(test.runner.sync([agent()]).ran).toEqual([{ agentId: 'agent-mentions', dueAt: START + 60 * MINUTE }]);
    await test.runner.stop();
    expect(() => test.runner.runNow('agent-mentions')).toThrow(/stopping/);
    expect(() => test.runner.sync([agent()])).toThrow(/stopping/);
  });

  it('keeps to its runs a day, runs on his click, and never twice at once', async () => {
    let release: () => void = () => undefined;
    const test = setup({ answer: () => new Promise(resolve => (release = () => resolve('done'))) });
    test.runner.sync([agent({ runsPerDay: 1 })]);
    test.runner.runNow('agent-mentions');
    expect(test.runner.isRunning('agent-mentions')).toBe(true);
    expect(() => test.runner.runNow('agent-mentions')).toThrow(/running already/);
    release();
    await test.runner.settled();
    // Today's one run is spent: its schedule does not run again today
    test.at(START + 60 * MINUTE + 1000);
    test.runner.tick();
    await test.runner.settled();
    expect(test.turns).toHaveLength(1);
    expect(() => test.runner.runNow('unknown')).toThrow(/does not have this agent/);
  });

  it('records a failed run in plain words', async () => {
    const test = setup({ answer: () => Promise.reject(new Error('Ava could not reach the model.')) });
    test.runner.sync([agent()]);
    test.runner.runNow('agent-mentions');
    await test.runner.settled();
    expect(test.store.runs('agent-mentions')[0]).toMatchObject({
      status: 'error',
      error: 'Ava could not reach the model.',
    });
  });
});

describe('Assistant.runAgent', () => {
  it('runs on the agent’s words with nothing that sends, and keeps no conversation', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'Nothing new today.' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const store = new AvaStore(':memory:');
    const assistant = new Assistant({
      store,
      keys: memoryKeys(),
      capabilities: new Capabilities(),
      fetch: (async () => new Response('')) as typeof fetch,
      people: { find: () => [], check: () => undefined, send: async () => undefined },
      modelFor: () => model,
    });
    await assistant.setModel(
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' },
      'sk-test',
    );
    const answer = await assistant.runAgent({
      conversation: 'ag:agent-mentions',
      name: 'Mentions',
      instructions: 'Read the mentions.',
      occasion: 'Its schedule (Mon 09:00)',
      steps: 3,
    });
    expect(answer).toBe('Nothing new today.');
    const call = model.doGenerateCalls[0];
    const tools = (call.tools ?? []).map(item => item.name);
    expect(tools).not.toContain('send_whatsapp');
    expect(tools).not.toContain('find_contact');
    expect(tools).not.toContain('forget');
    expect(JSON.stringify(call.prompt)).toContain('You are \\"Mentions\\"');
    expect(store.history('ag:agent-mentions')).toEqual([]);
  });
});

describe('The Agents screen with Ava Brain’s agents', () => {
  it('shows Ava Brain’s agents with the browser closed, and runs them there on his click', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    const screen = new DesktopAgents(() => START, brainAgentsSource(test.runner, test.store));
    const view = screen.view();
    expect(view.brainHeld).toEqual(['agent-mentions']);
    expect(view.snapshot?.agents[0]).toMatchObject({
      id: 'agent-mentions',
      state: 'idle',
      nextRunAt: START + 60 * MINUTE,
    });

    const id = screen.runHere('agent-mentions');
    expect(id).toMatch(/^ac_/);
    await test.runner.settled();
    expect(screen.view().results.find(result => result.id === id)).toMatchObject({ ok: true });
    // An agent Ava Brain does not hold is the extension's click
    expect(screen.runHere('someone-else')).toBeNull();
  });

  it('puts Ava Brain’s runs over the extension’s picture of the same agent', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    test.runner.runNow('agent-mentions');
    await test.runner.settled();
    const screen = new DesktopAgents(() => START, brainAgentsSource(test.runner, test.store));
    const picture = {
      agents: [
        {
          ...screen.view().snapshot!.agents[0],
          nextRunAt: 1,
          lastRun: null,
          owns: ['social'],
        },
      ],
      teamMemory: { count: 0, recent: [] },
    } satisfies DesktopAgentsSnapshot;
    screen.push(picture);
    const shown = screen.view().snapshot!.agents[0];
    expect(shown.owns).toEqual(['social']);
    expect(shown.nextRunAt).toBe(START + 60 * MINUTE);
    expect(shown.lastRun).toMatchObject({ status: 'done' });
  });
});
