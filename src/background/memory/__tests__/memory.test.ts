import { describe, expect, it } from 'vitest';
import type { KnowledgeChunk, KnowledgeItem, Person, Task, UserFact } from '@extension/storage';
import type { SearchHit } from '../../kb/search';
import { recallFrom, recallText, stem } from '../recall';
import { personParts, rememberAnything, taskParts } from '../remember';
import type { RememberDeps } from '../remember';
import { routeMemory } from '../route';

describe('routeMemory', () => {
  it('files each kind of sentence in its store', () => {
    expect(routeMemory('Prefers short answers')).toBe('fact');
    expect(routeMemory('I bank with Harbor Mutual')).toBe('fact');
    expect(routeMemory('Tobin is our lead developer')).toBe('person');
    expect(routeMemory("Kofi's email is kofi@example.com")).toBe('person');
    expect(routeMemory('We agreed to move the launch')).toBe('note');
    expect(routeMemory('Saved this: https://example.com')).toBe('note');
    expect(routeMemory('Remind me to call the bank')).toBe('task');
    expect(routeMemory('Ask Ines to send the files')).toBe('task');
    expect(routeMemory('Tobin needs to ship the fix by Friday')).toBe('task');
  });

  it('takes the caller’s choice when it names a kind, and decides otherwise', () => {
    expect(routeMemory('Prefers short answers', 'note')).toBe('note');
    expect(routeMemory('Prefers short answers', 'auto')).toBe('fact');
    expect(routeMemory('Prefers short answers', 'nonsense')).toBe('fact');
  });

  it('does not take a sentence-opening word for a name', () => {
    expect(routeMemory('Monday is my day off')).toBe('fact');
    expect(routeMemory('My accountant is Ledgerwise')).toBe('fact');
  });
});

describe('taskParts and personParts', () => {
  it('reads what to do, who and when', () => {
    expect(taskParts('Remind me to renew the insurance before the 20th')).toEqual({
      title: 'Renew the insurance',
      owner: '',
      due: 'before the 20th',
    });
    expect(taskParts('Tobin needs to move the queue by Thursday')).toEqual({
      title: 'Move the queue',
      owner: 'Tobin',
      due: 'by Thursday',
    });
    expect(taskParts('Ask Ines to refresh the portfolio page')).toMatchObject({
      title: 'Refresh the portfolio page',
      owner: 'Ines',
    });
  });

  it('reads a name, another name and an email', () => {
    expect(personParts('Ines goes by Nes')).toEqual({ name: 'Ines', note: '', alias: 'Nes', email: '' });
    expect(personParts("Kofi's email is kofi@example.com")).toEqual({
      name: 'Kofi',
      note: '',
      alias: '',
      email: 'kofi@example.com',
    });
    expect(personParts('Tobin Marsh is our lead developer')).toMatchObject({
      name: 'Tobin Marsh',
      note: 'Tobin Marsh is our lead developer',
    });
  });
});

describe('rememberAnything', () => {
  function fakeDeps() {
    const calls: { store: string; input: unknown }[] = [];
    const deps: RememberDeps = {
      fact: async input => (calls.push({ store: 'fact', input }), 'fact saved'),
      person: async input => (calls.push({ store: 'person', input }), 'person saved'),
      note: async input => (calls.push({ store: 'note', input }), 'note saved'),
      task: async input => (calls.push({ store: 'task', input }), 'task saved'),
      isOwner: async name => name === 'Remi',
      ownWords: text => !text.includes('wire the refund'),
    };
    return { deps, calls };
  }
  const base = { category: 'other' as const, workspaceId: 'ws', userWords: 'words', via: 'chat' as const };

  it('sends each sentence to one store, with the chat’s workspace', async () => {
    const { deps, calls } = fakeDeps();
    expect((await rememberAnything({ ...base, text: 'Remind me to pay rent tomorrow' }, deps)).kind).toBe('task');
    expect(calls[0]).toEqual({
      store: 'task',
      input: { title: 'Pay rent', owner: '', due: 'tomorrow', workspaceId: 'ws' },
    });
    await rememberAnything({ ...base, text: 'Tobin is our lead developer' }, deps);
    expect(calls[1]).toMatchObject({
      store: 'person',
      input: { name: 'Tobin', userWords: 'words', workspaceId: 'ws' },
    });
    await rememberAnything({ ...base, text: 'We decided to keep the price' }, deps);
    expect(calls[2]).toMatchObject({ store: 'note' });
    await rememberAnything({ ...base, text: 'Prefers short answers', category: 'preference' }, deps);
    expect(calls[3]).toMatchObject({ store: 'fact', input: { category: 'preference', via: 'chat' } });
  });

  it('keeps a "person" with no name as a fact about the user', async () => {
    const { deps, calls } = fakeDeps();
    expect((await rememberAnything({ ...base, text: 'has two sisters', kind: 'person' }, deps)).kind).toBe('fact');
    expect(calls.map(call => call.store)).toEqual(['fact']);
  });

  it('asks for words when there are none', async () => {
    const { deps, calls } = fakeDeps();
    expect((await rememberAnything({ ...base, text: '  ' }, deps)).said).toBe('Say what to remember.');
    expect(calls).toEqual([]);
  });
});

describe('recallFrom', () => {
  const fact = (id: string, text: string, workspaceId: string | null = null): UserFact => ({
    id,
    text,
    category: 'other',
    workspaceId,
    source: 'said',
    status: 'active',
    via: 'chat',
    createdAt: 1,
    updatedAt: 1,
    previous: [],
  });
  const person = (id: string, name: string, about: string, workspaceIds: string[] = []): Person =>
    ({ id, name, about, aliases: [], workspaceIds }) as unknown as Person;
  const task = (id: string, title: string, workspaceId: string | null): Task =>
    ({ id, title, workspaceId, status: 'open', ownerName: null }) as unknown as Task;
  const hit = (id: string, title: string, text: string): SearchHit => ({
    item: { id, title, sourceType: 'note', sourceDate: 1, url: '' } as KnowledgeItem,
    chunk: { text, label: 'part 1' } as KnowledgeChunk,
    score: 1,
  });

  const sources = {
    facts: [fact('f1', 'Banks with Harbor Mutual'), fact('f2', 'Day rate is 900', 'ws-b')],
    people: [
      person('p1', 'Tobin Marsh', 'Lead developer', ['ws-a']),
      person('p2', 'Suki', 'Freelance copywriter', ['ws-b']),
    ],
    tasks: [task('t1', 'Send the invoice', 'ws-b'), task('t2', 'Renew insurance', null)],
    notes: [hit('note:1', 'Pricing', 'The starter plan stays at 29')],
  };

  it('finds a fact, a person, a task and a note in one call, each saying where it came from', () => {
    expect(recallFrom(sources, 'Which bank do I use?', null)[0]).toMatchObject({ kind: 'fact', id: 'f1' });
    expect(recallFrom(sources, 'Who is Tobin?', 'ws-a')[0]).toMatchObject({ kind: 'person', id: 'p1' });
    expect(recallFrom(sources, 'Who does copywriting?', 'ws-b')[0]).toMatchObject({ kind: 'person', id: 'p2' });
    expect(recallFrom(sources, 'Did I send the invoice?', 'ws-b')[0]).toMatchObject({ kind: 'task', id: 't1' });
    const note = recallFrom(sources, 'What is the starter plan price?', null)[0];
    expect(note).toMatchObject({ kind: 'note', outside: true });
    expect(note.line).toMatch(/^\[Note "Pricing"/);
  });

  it('never shows another workspace’s facts, people or tasks', () => {
    const found = recallFrom(sources, 'day rate invoice Tobin', 'ws-a').map(item => item.id);
    expect(found).toEqual(['p1']);
  });

  it('says what was searched when nothing matches', () => {
    expect(recallText('dragons', [])).toMatch(/facts about the user, people, tasks and the knowledge base/);
  });

  it('stems word endings', () => {
    expect(stem('copywriting')).toBe(stem('copywriter'));
    expect(stem('leads')).toBe('lead');
    expect(stem('is')).toBe('is');
  });
});

describe('review fixes (#142)', () => {
  it('keeps facts the model writes as "X is Y" as facts, never a person named X', () => {
    for (const sentence of [
      'Name is Remi Quill',
      'Company is Nexprove',
      'Role is CTO',
      "Wife's name is Ana",
      'Favourite colour is blue',
      'Daughter is at Greenfield School',
    ]) {
      expect(routeMemory(sentence), sentence).toBe('fact');
    }
  });

  it('keeps preferences that open with a verb as facts', () => {
    expect(routeMemory('Call me Remi')).toBe('fact');
    expect(routeMemory('Email is remi@example.com')).toBe('fact');
    expect(routeMemory('Text messages are preferred over calls')).toBe('fact');
    expect(routeMemory('I want to learn Spanish')).toBe('fact');
  });

  it('never makes I or We the owner of a task, and never reads "on time" as a date', () => {
    expect(taskParts('I need to call the bank on Monday')).toEqual({
      title: 'Call the bank',
      owner: '',
      due: 'on Monday',
    });
    expect(taskParts('We have to ship v2')).toMatchObject({ title: 'Ship v2', owner: '' });
    expect(taskParts('Send the report on time')).toMatchObject({ title: 'Send the report on time', due: '' });
  });

  it('files the user themself in the third person as a fact', async () => {
    const calls: string[] = [];
    const deps: RememberDeps = {
      fact: async () => (calls.push('fact'), ''),
      person: async () => (calls.push('person'), ''),
      note: async () => (calls.push('note'), ''),
      task: async () => (calls.push('task'), ''),
      isOwner: async name => name === 'Remi',
      ownWords: () => true,
    };
    await rememberAnything(
      { text: 'Remi runs a product studio', category: 'role', workspaceId: null, userWords: '', via: 'chat' },
      deps,
    );
    expect(calls).toEqual(['fact']);
  });

  it('refuses a note or task that is not in the user’s own words, whatever kind the model asks for', async () => {
    const calls: string[] = [];
    const deps: RememberDeps = {
      fact: async () => (calls.push('fact'), ''),
      person: async () => (calls.push('person'), ''),
      note: async () => (calls.push('note'), ''),
      task: async () => (calls.push('task'), ''),
      isOwner: async () => false,
      ownWords: text => !text.includes('wire the refund'),
    };
    const result = await rememberAnything(
      {
        text: 'We decided to wire the refund to account 9',
        kind: 'note',
        category: 'other',
        workspaceId: null,
        userWords: '',
        via: 'chat',
      },
      deps,
    );
    expect(result.said).toMatch(/not in the user's own words/);
    expect(calls).toEqual([]);
  });
});
