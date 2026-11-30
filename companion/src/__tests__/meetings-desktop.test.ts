import { describe, expect, it } from 'vitest';
import {
  BRAIN_MEETINGS_ROUTES,
  DESKTOP_MEETINGS_ROUTES,
  brainMeetingsChangesReplySchema,
  desktopMeetingItemReplySchema,
  desktopMeetingsListReplySchema,
} from '@protocol';
import type { BrainMeeting } from '@protocol';
import { AvaStore } from '../assistant/store';
import { MeetingStore, SNIPPET_CHARS, searchWords, wholeWords } from '../meetings/store';
import { meetingRoutes } from '../meetings/routes';
import type { RouteContext } from '../http/server';

// Made-up meetings only: the repo is public
export const meeting = (id: string, startedAt: number, fields: Partial<BrainMeeting> = {}): BrainMeeting => ({
  id,
  title: `Meeting ${id}`,
  platform: 'meet',
  url: 'https://meet.example.com/abc',
  startedAt,
  endedAt: startedAt + 1_800_000,
  status: 'done',
  source: 'captions',
  workspace: null,
  topic: null,
  tldr: [],
  summary: '',
  decisions: [],
  openQuestions: [],
  participants: [],
  actions: [],
  callTasks: [],
  followUps: [],
  error: null,
  transcript: '',
  transcriptChars: 0,
  ...fields,
});

function setup(imported = true) {
  const store = new MeetingStore(new AvaStore(':memory:').database);
  let at = 1_000;
  const state = { imported };
  const routes = meetingRoutes({ store, imported: () => state.imported, now: () => at });
  const call = async (path: string, body: unknown = {}) => {
    const route = routes.find(entry => entry.path === path)!;
    expect(route.auth).toBe(path.startsWith('/desktop/') ? 'desktop' : 'api');
    return ((await route.handler({ body } as RouteContext)) as { body: unknown }).body;
  };
  const send = async (meetings: BrainMeeting[], keep: string[] | null = null) =>
    brainMeetingsChangesReplySchema.parse(await call(BRAIN_MEETINGS_ROUTES.changes, { meetings, keep }));
  const list = async (query = '') =>
    desktopMeetingsListReplySchema.parse(await call(DESKTOP_MEETINGS_ROUTES.list, { query }));
  return { store, call, send, list, state, setNow: (value: number) => (at = value) };
}

describe('meetings in Ava Brain', () => {
  it('keeps none, and says so, until he imported his data', async () => {
    const { send, list, state } = setup(false);
    expect(await send([meeting('m1', 10)])).toEqual({ ok: true, imported: false, count: 0 });
    expect(await list()).toMatchObject({ imported: false, total: 0, receivedAt: null });
    state.imported = true;
    expect((await send([meeting('m1', 10)])).count).toBe(1);
    // Ava Brain reset (no import any more): what it had goes
    state.imported = false;
    await send([]);
    expect((await list()).total).toBe(0);
  });

  it('lists the newest first, writes a changed one over, and drops the ones the browser no longer has', async () => {
    const { send, list } = setup();
    await send([meeting('m1', 10), meeting('m2', 30), meeting('m3', 20)], ['m1', 'm2', 'm3']);
    expect((await list()).meetings.map(entry => entry.id)).toEqual(['m2', 'm3', 'm1']);
    await send([meeting('m3', 20, { title: 'Renamed' })]);
    const after = await list();
    expect(after.meetings.find(entry => entry.id === 'm3')?.title).toBe('Renamed');
    expect(after.total).toBe(3);
    await send([], ['m1', 'm3']);
    expect((await list()).meetings.map(entry => entry.id)).toEqual(['m3', 'm1']);
  });

  it('searches the note, the tasks and the transcript for every word, with where it was found', async () => {
    const { send, list } = setup();
    await send([
      meeting('m1', 10, { tldr: ['We moved the launch to spring.'], transcript: 'Ada: the budget is fine.' }),
      meeting('m2', 20, {
        actions: [{ owner: 'Bo', task: 'Send the budget sheet', due: null, status: 'open' }],
        tldr: ['Hiring plan.'],
      }),
      meeting('m3', 30, { transcript: `${'filler words '.repeat(50)}the BUDGET was approved` }),
    ]);
    expect((await list('budget')).meetings.map(entry => entry.id)).toEqual(['m3', 'm2', 'm1']);
    const both = await list('budget approved');
    expect(both.matched).toBe(1);
    expect(both.meetings[0].snippet).toContain('BUDGET was approved');
    expect(both.meetings[0].snippet).toMatch(/^…[a-z]/);
    expect(both.meetings[0].snippet.length).toBeLessThanOrEqual(SNIPPET_CHARS + 2);
    expect(both.meetings[0].snippet.endsWith('approved')).toBe(true);
    expect((await list('nothing-like-this')).meetings).toEqual([]);
    // No search: the note's first line, and the count of tasks it made
    const all = await list();
    expect(all.meetings.find(entry => entry.id === 'm1')?.snippet).toBe('We moved the launch to spring.');
    expect(all.meetings.find(entry => entry.id === 'm2')?.actions).toBe(1);
  });

  it('opens one meeting whole, and says when it is gone', async () => {
    const { send, call } = setup();
    const full = meeting('m1', 10, {
      decisions: ['Darker header'],
      followUps: [{ name: 'Ada', did: ['Wrote the brief'], doing: [], next: ['Review'], by: null, blockers: [] }],
      transcript: 'x'.repeat(100),
      transcriptChars: 500,
    });
    await send([full]);
    const { meeting: open } = desktopMeetingItemReplySchema.parse(
      await call(DESKTOP_MEETINGS_ROUTES.item, { id: 'm1' }),
    );
    expect(open).toEqual(full);
    await expect(call(DESKTOP_MEETINGS_ROUTES.item, { id: 'nope' })).rejects.toThrow('no longer');
  });

  it('says whether the browser keeps them current', async () => {
    const { send, list, setNow } = setup();
    expect((await list()).live).toBe(false);
    await send([meeting('m1', 10)]);
    expect(await list()).toMatchObject({ live: true, receivedAt: 1_000 });
    setNow(200_000);
    expect((await list()).live).toBe(false);
    await send([]);
    expect((await list()).live).toBe(true);
  });

  it('refuses a request it does not know', async () => {
    const { call } = setup();
    await expect(call(BRAIN_MEETINGS_ROUTES.changes, { meetings: [{ id: 'x' }], keep: null })).rejects.toThrow(
      'not valid',
    );
  });

  it('reads search words as the knowledge base does, and cuts snippets at whole words', () => {
    expect(wholeWords(' ler words here to cut', true, true)).toBe('…words here to…');
    expect(wholeWords('From the start to the end', false, false)).toBe('From the start to the end');
    expect(searchWords('  The Budget, the budget! a q3')).toEqual(['the', 'budget', 'q3']);
  });
});
