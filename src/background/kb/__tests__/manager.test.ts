import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AviCopilotDb, createKbStore, createMeetingStore, createThreadStore, newMeeting } from '@extension/storage';
import type { KbSettingsConfig, KbStore, MeetingNote, MeetingStore, ThreadStore } from '@extension/storage';
import type * as StorageModule from '@extension/storage';
import type { Embedder } from '../embedder';
import { memoryScope } from '../scope';
import { normalize } from '../search';

const AVA = memoryScope.ava(null);

const settings: KbSettingsConfig = {
  indexChats: true,
  indexMeetings: true,
  buildGraph: false,
  retentionDays: 0,
  staleDays: 90,
  embedModel: 'fake-embed',
  embedDimensions: 32,
  embedSource: 'auto',
  localEmbedModel: 'nomic-embed-text',
};
vi.mock('@extension/storage', async original => ({
  ...(await original<typeof StorageModule>()),
  kbSettingsStore: { getSettings: async () => settings },
}));

const answers: string[] = [];
const prompts: string[] = [];
vi.mock('../../llm/generate', () => ({
  generatePlainText: async ({ messages }: { messages: { content: string }[] }) => {
    prompts.push(String(messages.at(-1)?.content));
    return answers.shift() ?? 'No answer';
  },
}));

// The real factory pulls in the browser automation, which needs an extension
vi.mock('../../threads/factory', () => ({ resolveModels: async () => ({}) }));

const { KnowledgeBase } = await import('../manager');

/** Words hashed into buckets: texts that share words point the same way. */
function fakeEmbedder(): Embedder & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    model: 'fake-embed',
    calls,
    async embed(texts) {
      calls.push(texts);
      return texts.map(text => {
        const vector = new Array(32).fill(0);
        for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
          let hash = 0;
          for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
          vector[hash % 32] += 1;
        }
        return normalize(vector);
      });
    },
  };
}

const note: MeetingNote = {
  title: 'Stage 2 sync',
  tldr: ['Stage 2 moves to Friday'],
  decisions: ['The Stage 2 deadline is Friday 10 October'],
  actionItems: [{ owner: 'Ada', task: 'Email the mentors about Stage 2', due: 'Thursday' }],
  openQuestions: [],
  participants: ['Ada'],
};

let db: AviCopilotDb;
let store: KbStore;
let threads: ThreadStore;
let meetings: MeetingStore;
let embedder: ReturnType<typeof fakeEmbedder>;
let overCap: boolean;
let kb: InstanceType<typeof KnowledgeBase>;

beforeEach(() => {
  vi.stubGlobal('chrome', {
    i18n: { getMessage: (key: string, subs?: string | string[]) => [key, ...[subs ?? []].flat()].join(':') },
  });
  db = new AviCopilotDb(`test-${crypto.randomUUID()}`);
  store = createKbStore(db);
  threads = createThreadStore(db);
  meetings = createMeetingStore(db);
  embedder = fakeEmbedder();
  overCap = false;
  Object.assign(settings, { indexChats: true, indexMeetings: true, retentionDays: 0 });
  answers.length = 0;
  prompts.length = 0;
  kb = new KnowledgeBase({
    store,
    threads,
    meetings,
    embedder: async () => embedder,
    answerModel: async () => ({}) as never,
    overCap: async () => overCap,
    readTab: async () => ({
      title: 'Handbook',
      url: 'https://example.com/handbook',
      text: 'Mentors review every Stage 2 submission within two days.',
    }),
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

async function chat(title: string, turns: [string, string][]) {
  const thread = await threads.create({ title });
  for (const [question, answer] of turns) {
    await threads.addMessage(thread.id, 'user', question);
    await threads.addMessage(thread.id, 'navigator', 'Clicking element 3');
    await threads.addMessage(thread.id, 'planner', answer);
  }
  return thread;
}

async function meeting(fields: Parameters<typeof newMeeting>[0] = {}) {
  const record = newMeeting({ title: 'Meet', status: 'done', note, endedAt: Date.now(), ...fields });
  await db.meetings.put(record);
  await meetings.addSegments([
    { meetingId: record.id, tStart: 724, tEnd: 730, speaker: 'Ada', text: 'Stage 2 closes on Friday.', chunkIndex: 0 },
  ]);
  return record;
}

describe('KnowledgeBase', () => {
  it('indexes a chat and embeds it', async () => {
    const thread = await chat('Deadlines', [['When is Stage 2 due?', 'Friday 10 October.']]);
    const item = await kb.indexThread(thread.id);
    await kb.embedPending();

    expect(item).toMatchObject({ id: `thread:${thread.id}`, sourceType: 'thread', title: 'Deadlines' });
    const chunks = await store.chunks(item!.id);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toBe('User: When is Stage 2 due?\nCopilot: Friday 10 October.');
    expect(chunks[0].vector).toHaveLength(32);
    expect((await store.item(item!.id))!.unembedded).toBe(0);
  });

  it('only embeds what changed when a chat is indexed again', async () => {
    const long = 'word '.repeat(300);
    const thread = await chat('Long', [
      [long, 'First answer'],
      [long, 'Second answer'],
    ]);
    await kb.indexThread(thread.id);
    await kb.embedPending();
    const before = embedder.calls.flat().length;

    await threads.addMessage(thread.id, 'user', 'And one more question');
    await kb.indexThread(thread.id);
    await kb.embedPending();
    // The earlier chunks kept their embeddings; only the changed last chunk was embedded
    expect(embedder.calls.flat().length - before).toBe(1);
  });

  it('skips meeting threads and respects the setting, unless forced', async () => {
    const meetingThread = await threads.create({ title: 'Meeting – x', meetingId: 'm1' });
    await threads.addMessage(meetingThread.id, 'user', 'hello');
    expect(await kb.indexThread(meetingThread.id)).toBeNull();

    settings.indexChats = false;
    const thread = await chat('Off', [['q', 'a']]);
    expect(await kb.indexThread(thread.id)).toBeNull();
    expect(await kb.indexThread(thread.id, true)).not.toBeNull();
  });

  it('indexes a finished meeting with its note and transcript', async () => {
    const record = await meeting();
    const item = await kb.indexMeeting(record.id);
    const chunks = await store.chunks(item!.id);
    expect(item!.title).toBe('Stage 2 sync');
    expect(chunks.map(chunk => chunk.label)).toEqual(['note', '12:04']);
    expect(await kb.indexMeeting((await meeting({ status: 'recording' })).id)).toBeNull();
  });

  it('answers with citations to the meeting and its timestamp', async () => {
    const record = await meeting({ startedAt: Date.now() - 2 * 24 * 60 * 60 * 1000 });
    await chat('Lunch', [['Where is lunch?', 'At the cafe.']]);
    await kb.sweep();

    answers.push('Stage 2 is due Friday 10 October [1], and it closes on Friday [2].');
    const result = await kb.ask('What did we decide about Stage 2 deadlines last week?', AVA);
    expect(prompts[0]).toContain('[1] Meeting "Stage 2 sync"');
    expect(result.citations.map(citation => citation.anchor)).toEqual(
      expect.arrayContaining([
        { kind: 'meeting', meetingId: record.id, t: -1 },
        { kind: 'meeting', meetingId: record.id, t: 724 },
      ]),
    );
  });

  it('says so instead of asking a model when nothing matches', async () => {
    const result = await kb.ask('anything?', AVA);
    expect(result).toEqual({ answer: 'kb_answer_nothing', citations: [] });
    expect(prompts).toEqual([]);
  });

  it('searches by keyword when there is no embedding model, and refuses past the daily cap', async () => {
    kb = new KnowledgeBase({
      store,
      threads,
      meetings,
      embedder: async () => null,
      overCap: async () => overCap,
    });
    const thread = await chat('Deadlines', [['When is Stage 2 due?', 'Friday.']]);
    await kb.indexThread(thread.id);
    expect((await kb.search('stage due', 8, AVA)).map(hit => hit.item.id)).toEqual([`thread:${thread.id}`]);

    overCap = true;
    await expect(kb.ask('stage?', AVA)).rejects.toThrow('usage_capReached_short');
  });

  it('saves a page and finds it', async () => {
    const item = await kb.savePage(1);
    expect(item).toMatchObject({ sourceType: 'page', url: 'https://example.com/handbook', title: 'Handbook' });
    const hits = await kb.search('who reviews submissions', 8, AVA);
    expect(hits[0].chunk.anchor).toEqual({ kind: 'page', url: 'https://example.com/handbook' });
  });

  it('records who placed an item: the user by default, a rule when told, and nobody for what follows its source', async () => {
    const page = await kb.savePage(1);
    expect(await kb.setWorkspace([page.id], 'ws-a')).toBe(1);
    expect(await store.item(page.id)).toMatchObject({ workspaceId: 'ws-a', workspaceSetBy: 'avi' });
    // The same placing again changes nothing
    expect(await kb.setWorkspace([page.id], 'ws-a')).toBe(0);
    expect(await kb.setWorkspace([page.id], 'ws-b', 'rule')).toBe(1);
    expect(await store.item(page.id)).toMatchObject({ workspaceId: 'ws-b', workspaceSetBy: 'rule' });
    expect(await kb.setWorkspace([page.id], 'ws-c', null)).toBe(1);
    expect((await store.item(page.id))?.workspaceSetBy).toBeUndefined();
    expect(await kb.setWorkspace(['page:gone'], 'ws-a')).toBe(0);
  });

  it('moves an item only when it is still as it was read, so a rule never overwrites the user’s own placing', async () => {
    const page = await kb.savePage(1);
    await kb.setWorkspace([page.id], 'ws-a', 'avi');
    // A rule read it as in no workspace and placed by no one; the user has placed it since
    expect(await kb.setWorkspace([page.id], 'ws-b', 'rule', { workspaceId: null, setBy: null })).toBe(0);
    expect(await store.item(page.id)).toMatchObject({ workspaceId: 'ws-a', workspaceSetBy: 'avi' });
    expect(await kb.setWorkspace([page.id], 'ws-b', 'avi', { workspaceId: 'ws-a', setBy: 'avi' })).toBe(1);
  });

  it('keeps the workspace the user gave a saved page when it is saved again, and a rule’s mark, but not for a chat', async () => {
    const page = await kb.savePage(1, 'ws-a');
    await kb.setWorkspace([page.id], 'ws-b');
    await kb.savePage(1, 'ws-a');
    expect(await store.item(page.id)).toMatchObject({ workspaceId: 'ws-b', workspaceSetBy: 'avi' });

    await kb.setWorkspace([page.id], 'ws-c', 'rule');
    await kb.savePage(1, 'ws-a');
    // A rule's placing gives way to the new one, and the mark stays a rule's
    expect(await store.item(page.id)).toMatchObject({ workspaceId: 'ws-a', workspaceSetBy: 'rule' });

    const thread = await chat('Deadlines', [['When is Stage 2 due?', 'Friday 10 October.']]);
    await kb.indexThread(thread.id);
    await db.kbItems.update(`thread:${thread.id}`, { workspaceSetBy: 'avi', workspaceId: 'ws-b' });
    await threads.update(thread.id, { workspaceId: 'ws-a' });
    await kb.indexThread(thread.id, true);
    // A chat's knowledge follows the chat
    expect((await store.item(`thread:${thread.id}`))?.workspaceId).toBe('ws-a');
  });

  it('keeps a document under its own source id, and saving it again replaces it', async () => {
    const link = 'https://docs.google.com/document/d/abc123def456/edit';
    const first = await kb.saveDocument({
      sourceId: 'drive:abc123def456',
      title: 'Q3 plan',
      url: link,
      text: 'Revenue grew twelve percent.',
      workspaceId: 'nexprove',
    });
    expect(first).toMatchObject({ id: 'page:drive:abc123def456', url: link, workspaceId: 'nexprove' });
    await kb.saveDocument({
      sourceId: 'drive:abc123def456',
      title: 'Q3 plan',
      url: link,
      text: 'Revenue grew fifteen percent.',
      workspaceId: 'nexprove',
    });
    expect((await store.items()).filter(item => item.sourceId === 'drive:abc123def456')).toHaveLength(1);
    const hits = await kb.search('revenue fifteen', 3, memoryScope.ava('nexprove'));
    expect(hits[0].chunk.text).toContain('fifteen');
    await expect(
      kb.saveDocument({ sourceId: 'drive:x', title: 'x', url: link, text: '  ', workspaceId: null }),
    ).rejects.toThrow('kb_pageEmpty');
  });

  it('sweeps settled chats and done meetings that changed, and nothing else', async () => {
    const settled = await chat('Settled', [['q1', 'a1']]);
    const running = await chat('Running', [['q2', 'a2']]);
    await threads.update(running.id, { status: 'running' });
    await meeting();

    await kb.sweep();
    const ids = (await store.items()).map(item => item.sourceId);
    expect(ids).toContain(settled.id);
    expect(ids).not.toContain(running.id);
    expect((await store.items()).filter(item => item.sourceType === 'meeting')).toHaveLength(1);
  });

  it('removes items past retention, and a deleted chat', async () => {
    const old = await chat('Old', [['q', 'a']]);
    await db.threads.update(old.id, { createdAt: Date.now() - 100 * 24 * 60 * 60 * 1000 });
    const recent = await chat('Recent', [['q', 'a']]);
    await kb.indexThread(old.id);
    await kb.indexThread(recent.id);

    settings.retentionDays = 30;
    expect(await kb.applyRetention()).toBe(1);
    // A sweep does not add it back
    await kb.sweep();
    expect((await store.items()).map(item => item.title)).toEqual(['Recent']);

    await kb.forget('thread', recent.id);
    expect(await store.items()).toEqual([]);
    expect(await store.chunks()).toEqual([]);
  });

  it('exports, wipes and imports back', async () => {
    await kb.indexMeeting((await meeting()).id);
    await kb.embedPending();
    const data = await kb.exportAll();
    expect(data.items).toHaveLength(1);

    await kb.wipe();
    expect(await store.items()).toEqual([]);
    expect(await kb.search('Stage 2', 8, AVA)).toEqual([]);

    expect(await kb.importAll(JSON.parse(JSON.stringify(data)))).toBe(1);
    expect((await store.chunks()).every(chunk => chunk.vector?.length === 32)).toBe(true);
    expect((await kb.search('mentors email', 8, AVA)).length).toBeGreaterThan(0);
  });

  it('keeps chunks for the next sweep when embedding fails', async () => {
    embedder.embed = async () => {
      throw new Error('quota');
    };
    const thread = await chat('Deadlines', [['q', 'a']]);
    await kb.indexThread(thread.id);
    expect(await kb.embedPending()).toBe(0);
    expect((await store.item(`thread:${thread.id}`))!.unembedded).toBe(1);
  });

  it('keeps one item for a page saved again under a tracking address or a #fragment (#269)', async () => {
    const urls = ['https://example.com/handbook?utm_source=x#part', 'https://example.com/handbook/'];
    const first = await kb.savePage(1);
    for (const url of urls) {
      (kb as unknown as { deps: { readTab: () => Promise<unknown> } }).deps.readTab = async () => ({
        title: 'Handbook',
        url,
        text: 'Mentors review every Stage 2 submission within two days.',
      });
      expect((await kb.savePage(1)).id).toBe(first.id);
    }
    expect(await store.items()).toHaveLength(1);
    await kb.embedPending();
  });

  it('keeps the same note once, and saving it again counts as checked (#269)', async () => {
    const first = await kb.saveNote('The starter plan costs 29 a month.', 'Pricing', 'ws-a');
    const again = await kb.saveNote('  the starter plan costs 29 a month ', 'Pricing again', 'ws-a');
    expect(again.id).toBe(first.id);
    expect((await store.item(first.id))?.checkedAt).toBeGreaterThan(0);
    // Another workspace, or other words, is another note
    expect((await kb.saveNote('The starter plan costs 29 a month.', 'Pricing', 'ws-b')).id).not.toBe(first.id);
    expect((await kb.saveNote('The starter plan costs 39 a month.', 'Pricing', 'ws-a')).id).not.toBe(first.id);
    expect(await store.items()).toHaveLength(3);
    await kb.embedPending();
  });

  it('marks a saved item as still true', async () => {
    const page = await kb.savePage(1);
    expect(await kb.markChecked(page.id, 123_456)).toBe(true);
    expect((await store.item(page.id))?.checkedAt).toBe(123_456);
    expect(await kb.markChecked('page:gone')).toBe(false);
    await kb.embedPending();
  });

  it('tells the answer model how old a saved page is and to name disagreements (#269)', async () => {
    const page = await kb.savePage(1);
    const old = Date.now() - 200 * 86_400_000;
    await db.kbItems.update(page.id, { updatedAt: old });
    answers.push('Mentors review within two days [1], as of then.');
    await kb.ask('who reviews submissions', AVA);
    expect(prompts.at(-1)).toMatch(/last saved or checked 200 days ago, may be out of date/);
  });

  it('keeps a #fragment that is a route and a ref parameter, so two emails stay two pages', async () => {
    const { sameDocumentUrl } = await import('../manager');
    expect(sameDocumentUrl('https://mail.example.com/mail/u/0/#inbox/abc')).toBe(
      'https://mail.example.com/mail/u/0/#inbox/abc',
    );
    expect(sameDocumentUrl('https://app.example.com/#/settings')).toBe('https://app.example.com/#/settings');
    expect(sameDocumentUrl('https://example.com/doc#section-2')).toBe('https://example.com/doc');
    expect(sameDocumentUrl('https://example.com/code?ref=v2')).toBe('https://example.com/code?ref=v2');
    expect(sameDocumentUrl('https://example.com/a/?utm_source=x')).toBe('https://example.com/a');
  });

  it('replaces a page saved before addresses were tidied instead of adding a second', async () => {
    const raw = 'https://example.com/handbook?utm_source=mail';
    const deps = (kb as unknown as { deps: { readTab: () => Promise<unknown> } }).deps;
    deps.readTab = async () => ({ title: 'Handbook', url: raw, text: 'Mentors review every Stage 2 submission.' });
    // As the old code saved it: under the raw address
    await store.put(
      {
        id: `page:${raw}`,
        sourceType: 'page',
        sourceId: raw,
        title: 'Handbook',
        url: raw,
        sourceDate: 1,
        sourceUpdatedAt: 1,
        createdAt: 1,
        updatedAt: 1,
        chunkCount: 0,
        unembedded: 0,
      },
      [],
    );
    const saved = await kb.savePage(1);
    expect((await store.items()).map(one => one.id)).toEqual([saved.id]);
    await kb.embedPending();
  });
});
