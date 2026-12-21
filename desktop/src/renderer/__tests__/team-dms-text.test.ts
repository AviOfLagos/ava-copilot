import { describe, expect, it } from 'vitest';
import type { AgentDmMessage, AgentDmThread } from '@protocol';
import { composerHint, fromLabel, newAgentLines, previewLine, stateLabel, teamUnread } from '../views/inbox/team-text';

/** #47: the Team section of the Inbox, each agent's DM, and its answers spoken only through the floor. */

const message = (over: Partial<AgentDmMessage> = {}): AgentDmMessage => ({
  id: 1,
  agentId: 'agent-scout',
  from: 'agent',
  text: 'Found three reviews.',
  at: 1000,
  answering: true,
  unread: true,
  ...over,
});
const thread = (over: Partial<AgentDmThread> = {}): AgentDmThread => ({
  agentId: 'agent-scout',
  name: 'Scout',
  avatar: 'S',
  state: 'idle',
  last: message(),
  unread: 1,
  ...over,
});

describe('the Team section’s words', () => {
  it('labels every message by who wrote it', () => {
    expect(fromLabel({ from: 'avi' }, 'Scout')).toBe('From you');
    expect(fromLabel({ from: 'ava' }, 'Scout')).toBe('From Ava');
    expect(fromLabel({ from: 'agent' }, 'Scout')).toBe('From Scout');
  });

  it('shows the newest line, who wrote it, and what to do in an empty thread', () => {
    expect(previewLine(thread())).toBe('Found three reviews.');
    expect(previewLine(thread({ last: message({ from: 'avi', text: 'Find\nreviews' }) }))).toBe('You: Find reviews');
    expect(previewLine(thread({ last: message({ from: 'ava', text: 'Avi says: hi' }) }))).toBe('Ava: Avi says: hi');
    expect(previewLine(thread({ last: null }))).toBe('Write to Scout.');
    expect(previewLine(thread({ last: message({ text: 'x'.repeat(200) }) }), 20)).toHaveLength(20);
  });

  it('says how the agent is doing, and why a paused one cannot be written to', () => {
    expect(stateLabel('working')).toBe('Answering…');
    expect(stateLabel('waiting')).toBe('Waiting to answer');
    expect(stateLabel('idle')).toBeNull();
    expect(composerHint(thread({ state: 'paused' }))).toContain('Turn it on in Agents');
    expect(composerHint(thread())).toBe('Write to Scout…');
    expect(teamUnread([thread(), thread({ unread: 2 })])).toBe(3);
  });
});

describe('agents speak only through the floor', () => {
  it('speaks nothing that was there when the window opened', () => {
    const first = newAgentLines([thread()], null);
    expect(first.say).toEqual([]);
    expect(first.seen.get('agent-scout')).toBe(1);
  });

  it('queues a new answer as an answer, and a schedule’s report as an update, each once', () => {
    const seen = newAgentLines([thread()], null).seen;
    const answer = newAgentLines([thread({ last: message({ id: 2 }) })], seen);
    expect(answer.say).toEqual([
      {
        id: 'dm:2',
        text: 'Scout: Found three reviews.',
        who: { id: 'agent:agent-scout', name: 'Scout', avatar: 'S' },
        kind: 'answer',
      },
    ]);
    expect(newAgentLines([thread({ last: message({ id: 2 }) })], answer.seen).say).toEqual([]);
    const report = newAgentLines([thread({ last: message({ id: 3, answering: false }) })], answer.seen);
    expect(report.say[0].kind).toBe('update');
  });

  it('never speaks his own words, Ava’s, or an answer he has read already', () => {
    const seen = new Map([['agent-scout', 1]]);
    expect(newAgentLines([thread({ last: message({ id: 2, from: 'avi' }) })], seen).say).toEqual([]);
    expect(newAgentLines([thread({ last: message({ id: 2, from: 'ava' }) })], seen).say).toEqual([]);
    expect(newAgentLines([thread({ last: message({ id: 2, unread: false }) })], seen).say).toEqual([]);
  });

  it('speaks a new agent’s first answer, and keeps a long one short', () => {
    const seen = new Map<string, number>();
    const said = newAgentLines([thread({ last: message({ id: 5, text: 'word '.repeat(200) }) })], seen).say;
    expect(said).toHaveLength(1);
    expect(said[0].text.length).toBeLessThanOrEqual('Scout: '.length + 280);
  });
});
