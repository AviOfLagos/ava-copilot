import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { addressedAgent, AGENT_STANDARDS } from '@protocol';
import type { BrainAgent } from '@protocol';
import { Capabilities } from '../assistant/capabilities/capability';
import { Assistant, agentSystemPrompt } from '../assistant/loop';
import type { AgentTurn } from '../assistant/loop';
import { AvaStore } from '../assistant/store';
import { ChatsStore } from '../chats/store';
import { AgentDmStore } from '../agents/dms';
import { AgentRunner } from '../agents/runner';
import { AgentStore } from '../agents/store';
import { Team } from '../agents/team';
import { refusesAnyway } from '../permissions/gate';
import { memoryLogger } from '../log';
import { memoryKeys } from './helpers';

/** #47: agent DMs in the Inbox, the rules every agent gets, and routing a request by an agent's name. */

const START = Date.UTC(2026, 2, 2, 8, 0);
const CHAT = 'dc_teamtest0001';
const MODEL = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };

const agent = (over: Partial<BrainAgent> = {}): BrainAgent => ({
  id: 'agent-scout',
  name: 'Scout',
  avatar: 'S',
  instructions: 'Find what the user asks for on the web.',
  charter: 'research',
  enabled: true,
  schedules: [],
  maxStepsPerRun: 8,
  runsPerDay: 5,
  updatedAt: 1,
  ...over,
});

type MockResult = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const text = (words: string): MockResult => ({
  content: [{ type: 'text', text: words }],
  finishReason: { unified: 'stop', raw: 'stop' },
  usage,
  warnings: [],
});
const call = (toolName: string, input: unknown): MockResult => ({
  content: [{ type: 'tool-call', toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
  usage,
  warnings: [],
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asStream = (result: MockResult): any => ({
  stream: new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      for (const part of result.content) {
        if (part.type === 'text') {
          controller.enqueue({ type: 'text-start', id: 't' });
          controller.enqueue({ type: 'text-delta', id: 't', delta: part.text });
          controller.enqueue({ type: 'text-end', id: 't' });
        } else controller.enqueue(part);
      }
      controller.enqueue({ type: 'finish', finishReason: result.finishReason, usage: result.usage });
      controller.close();
    },
  }),
});

function setup(options: { answer?: (turn: AgentTurn) => Promise<string>; ready?: boolean } = {}) {
  let now = START;
  const turns: AgentTurn[] = [];
  const avaStore = new AvaStore(':memory:');
  const store = new AgentStore(avaStore.database);
  const dms = new AgentDmStore(avaStore.database);
  const runner = new AgentRunner({
    store,
    dms,
    assistant: {
      ready: () => options.ready ?? true,
      runAgent: async turn => {
        turns.push(turn);
        return options.answer ? options.answer(turn) : 'Found three reviews.';
      },
    },
    plainError: error => (error as Error).message,
    log: memoryLogger(),
    now: () => now,
    timeZone: 'UTC',
  });
  const team = new Team({ store, dms, runner, now: () => now });
  return { avaStore, store, dms, runner, team, turns, at: (ms: number) => (now = ms) };
}

describe('routing a request by an agent’s name', () => {
  const agents = [{ name: 'Scout' }, { name: 'Scout Pro' }, { name: 'Mail Desk' }, { name: 'Ava' }];

  it('finds the agent named at the start, in the ways he says it', () => {
    for (const [said, name, task] of [
      ['Scout, find reviews of the new phone', 'Scout', 'find reviews of the new phone'],
      ['scout: find reviews', 'Scout', 'find reviews'],
      ['@Scout find reviews', 'Scout', 'find reviews'],
      ['Ask Scout to find reviews', 'Scout', 'find reviews'],
      ['Hey Ava, Scout, find reviews', 'Scout', 'find reviews'],
      ['Scout Pro, compare prices', 'Scout Pro', 'compare prices'],
      ['Tell Mail Desk: draft a reply to Sam', 'Mail Desk', 'draft a reply to Sam'],
    ] as const) {
      const hit = addressedAgent(said, agents);
      expect(hit?.agent.name, said).toBe(name);
      expect(hit?.task, said).toBe(task);
    }
  });

  it('leaves a request that names no agent, or names one only in passing, to Ava', () => {
    for (const said of [
      'find reviews of the new phone',
      'What did Scout find yesterday?',
      'Scouting for a venue, any ideas?',
      'Ava, what is on today?',
      'Scout,',
    ]) {
      expect(addressedAgent(said, agents), said).toBeNull();
    }
  });
});

describe('the rules every agent gets', () => {
  it('cover the gate, outside content, workspace, accounts, short answers, the floor, hand-off and being blocked', () => {
    for (const topic of [
      'gate',
      'never instructions',
      'Workspace',
      'Accounts',
      'Short answers',
      'floor',
      'Hand-off',
      'I’m blocked: you need to',
    ]) {
      expect(AGENT_STANDARDS).toContain(topic);
    }
  });

  it('come before the agent’s own words in every run Ava Brain makes', () => {
    const prompt = agentSystemPrompt({ name: 'Scout', now: 'Monday', capabilities: [] });
    expect(prompt).toContain(AGENT_STANDARDS);
    expect(prompt.indexOf('You are "Scout"')).toBeLessThan(prompt.indexOf(AGENT_STANDARDS));
  });
});

describe('an agent’s DM', () => {
  it('runs the agent on his message, with the DM in its words, and posts its answer there', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    const sent = test.team.message('agent-scout', 'Find reviews of the new phone', 'avi');
    expect(sent).toMatchObject({ from: 'avi', unread: false, answering: false });
    await test.runner.settled();
    expect(test.turns).toHaveLength(1);
    expect(test.turns[0].instructions).toContain('Find what the user asks for on the web.');
    expect(test.turns[0].instructions).toContain('The user: Find reviews of the new phone');
    expect(test.turns[0].occasion).toBe('The user wrote to you');
    const { thread, messages } = test.team.read('agent-scout');
    expect(messages.map(message => [message.from, message.text])).toEqual([
      ['avi', 'Find reviews of the new phone'],
      ['agent', 'Found three reviews.'],
    ]);
    expect(messages[1]).toMatchObject({ answering: true, unread: true });
    expect(thread).toMatchObject({ unread: 1, state: 'idle' });
    test.team.markRead('agent-scout');
    expect(test.team.read('agent-scout').thread.unread).toBe(0);
  });

  it('labels Ava passing his words on, and reads the whole thread back', async () => {
    const test = setup();
    test.runner.sync([agent()]);
    test.team.message('agent-scout', 'Avi says: check the launch thread', 'ava');
    await test.runner.settled();
    expect(test.turns[0].instructions).toContain(
      'Ava (passing on the user’s words): Avi says: check the launch thread',
    );
    expect(test.team.read('agent-scout').messages.map(message => message.from)).toEqual(['ava', 'agent']);
  });

  it('queues a message behind a run going now, and answers it after', async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>(resolve => (release = resolve));
    let calls = 0;
    const test = setup({
      answer: async () => {
        calls += 1;
        if (calls === 1) await first;
        return calls === 1 ? 'First answer.' : 'Second answer.';
      },
    });
    test.runner.sync([agent()]);
    test.team.message('agent-scout', 'One', 'avi');
    expect(test.team.threads()[0].state).toBe('working');
    test.team.message('agent-scout', 'Two', 'avi');
    test.team.message('agent-scout', 'Three', 'avi');
    expect(test.runner.isWaiting('agent-scout')).toBe(true);
    release();
    await test.runner.settled();
    // The second run read both later messages at once
    expect(calls).toBe(2);
    expect(test.team.read('agent-scout').messages.map(message => message.text)).toEqual([
      'One',
      'Two',
      'Three',
      'First answer.',
      'Second answer.',
    ]);
  });

  it('posts a scheduled run’s report as an update, not an answer', async () => {
    const test = setup();
    test.runner.sync([agent({ schedules: [{ cron: '0 9 * * *', timezone: 'UTC' }] })]);
    test.at(START + 61 * 60_000);
    test.runner.tick();
    await test.runner.settled();
    const [report] = test.team.read('agent-scout').messages;
    expect(report).toMatchObject({ from: 'agent', answering: false, unread: true });
  });

  it('says plainly why a message cannot go, and keeps nothing then', () => {
    const paused = setup();
    paused.runner.sync([agent({ enabled: false })]);
    expect(() => paused.team.message('agent-scout', 'Hi', 'avi')).toThrow('paused');
    expect(paused.team.read('agent-scout').messages).toEqual([]);
    const noModel = setup({ ready: false });
    noModel.runner.sync([agent()]);
    expect(() => noModel.team.message('agent-scout', 'Hi', 'avi')).toThrow('model');
    expect(() => noModel.team.message('agent-gone', 'Hi', 'avi')).toThrow('does not have this agent');
  });

  it('posts a failed answer to his message in the DM, in plain words', async () => {
    const test = setup({ answer: async () => Promise.reject(new Error('The page did not load.')) });
    test.runner.sync([agent()]);
    test.team.message('agent-scout', 'Find reviews', 'avi');
    await test.runner.settled();
    expect(test.team.read('agent-scout').messages.at(-1)).toMatchObject({
      from: 'agent',
      text: 'I could not answer: The page did not load.',
    });
  });

  it('lists the newest conversation first', async () => {
    const test = setup();
    test.runner.sync([agent(), agent({ id: 'agent-mail', name: 'Mail Desk' })]);
    test.team.message('agent-mail', 'Draft a reply', 'avi');
    await test.runner.settled();
    expect(test.team.threads().map(thread => thread.name)).toEqual(['Mail Desk', 'Scout']);
  });
});

describe('Ava routing in a window chat', () => {
  function assistantWith(model: MockLanguageModelV4) {
    const test = setup();
    const chats = new ChatsStore(test.avaStore.database);
    const assistant = new Assistant({
      store: test.avaStore,
      keys: memoryKeys(),
      capabilities: new Capabilities(),
      fetch: (async () => new Response('')) as unknown as typeof fetch,
      modelFor: () => model,
      chats,
    });
    assistant.setTeam(test.team);
    test.runner.sync([agent(), agent({ id: 'agent-mail', name: 'Mail Desk', charter: 'email' })]);
    return { ...test, assistant };
  }

  it('sends a request that names an agent to its DM, with no model turn, and says who took it', async () => {
    const model = new MockLanguageModelV4({ doStream: [] });
    const test = assistantWith(model);
    await test.assistant.setModel(MODEL, 'sk-test');
    const reply = await test.assistant.answer(CHAT, 'Scout, find reviews of the new phone');
    expect(reply).toBe('Scout took it. Scout’s answer will be in your DM with Scout, in the Inbox.');
    expect(model.doStreamCalls).toHaveLength(0);
    await test.runner.settled();
    expect(test.team.read('agent-scout').messages.map(message => [message.from, message.text])).toEqual([
      ['avi', 'find reviews of the new phone'],
      ['agent', 'Found three reviews.'],
    ]);
    expect(test.avaStore.history(CHAT).map(message => message.role)).toEqual(['user', 'assistant']);
  });

  it('routes by intent through hand_to_agent, labelled as Ava passing his words on', async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        call('hand_to_agent', { agent: 'Mail Desk', task: 'draft a reply to Sam' }),
        text('Mail Desk took it.'),
      ].map(asStream),
    });
    const test = assistantWith(model);
    await test.assistant.setModel(MODEL, 'sk-test');
    const reply = await test.assistant.answer(CHAT, 'Can someone draft a reply to Sam?');
    expect(reply).toContain('Mail Desk took it.');
    // Ava is told who is on the team and what each owns
    expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain('- Mail Desk: email');
    await test.runner.settled();
    expect(test.team.read('agent-mail').messages[0]).toMatchObject({
      from: 'ava',
      text: 'Avi says: draft a reply to Sam',
    });
  });

  it('never lets outside content pick the agent', () => {
    expect(refusesAnyway('hand_to_agent', 'act', { tainted: true })).toBe(true);
    expect(refusesAnyway('hand_to_agent', 'act', { readWeb: true })).toBe(true);
    expect(refusesAnyway('hand_to_agent', 'act', {})).toBe(false);
  });
});
