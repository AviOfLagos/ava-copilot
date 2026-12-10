import type { HelperView } from '@protocol';
import { describe, expect, it } from 'vitest';
import { chatRows, groupHelperRows } from '../chat';
import type { ChatLine } from '../chat';
import {
  helperName,
  helperNotices,
  helpersLine,
  helperState,
  noticeMemory,
  noticeWords,
  REMIND_MS,
} from '../chat/helpers-text';

const helper = (over: Partial<HelperView> = {}): HelperView => ({
  id: 'hp_00000001',
  title: 'Find a dentist',
  status: 'working',
  can: 'can read a web page',
  cant: 'can’t send, book or pay',
  startedAt: 1,
  endedAt: null,
  needsYou: false,
  askedAt: null,
  ...over,
});

describe('A helper in the window’s words (docs/agent-ui/spec.md §3.4)', () => {
  it('names it in fixed words with its title in quotes, so it never reads as Ava or a bank', () => {
    expect(helperName(helper({ title: 'Your bank' }))).toBe('Helper “Your bank”');
  });

  it('says its state; amber only while it waits for his click', () => {
    expect(helperState(helper())).toEqual({ words: 'Working', tone: 'working' });
    expect(helperState(helper({ needsYou: true, askedAt: 5 }))).toEqual({ words: 'Needs your OK', tone: 'hold' });
    expect(helperState(helper({ status: 'queued' })).words).toBe('Waiting its turn');
    for (const status of ['done', 'failed', 'stopped', 'expired', 'interrupted'] as const)
      expect(helperState(helper({ status, endedAt: 9 })).tone).toBe('done');
    expect(helperState(helper({ status: 'expired' })).words).toMatch(/24 h/);
  });

  it('counts them in one line', () => {
    expect(helpersLine([helper()])).toBe('1 helper · 1 working');
    expect(
      helpersLine([helper(), helper({ id: 'b', needsYou: true, askedAt: 1 }), helper({ id: 'c', status: 'done' })]),
    ).toBe('3 helpers · 1 working · 1 needs you');
  });
});

describe('What he is told about helpers', () => {
  const list = (helpers: HelperView[], id = 'dc_aaaaaaaa01') => [{ id, helpers }];

  it('says nothing on the first read, then a new request once, one reminder after an hour, and an end', () => {
    const memory = noticeMemory();
    const asking = helper({ needsYou: true, askedAt: 1000 });
    expect(helperNotices(list([asking]), memory, 2000, null)).toEqual([]);
    expect(helperNotices(list([asking]), memory, 3000, null)).toEqual([]);
    // Waited an hour: one reminder, never a second
    expect(helperNotices(list([asking]), memory, 1000 + REMIND_MS, null).map(item => item.kind)).toEqual(['reminder']);
    expect(helperNotices(list([asking]), memory, 1000 + 3 * REMIND_MS, null)).toEqual([]);
    // A new request from the same helper is news again
    const again = helper({ needsYou: true, askedAt: 9_000_000 });
    expect(helperNotices(list([again]), memory, 9_000_100, null).map(item => item.kind)).toEqual(['asks']);
    const ended = helper({ status: 'done', endedAt: 9_000_200 });
    expect(helperNotices(list([ended]), memory, 9_000_300, null).map(item => item.kind)).toEqual(['ended']);
    expect(helperNotices(list([ended]), memory, 9_000_400, null)).toEqual([]);
  });

  it('does not announce what he is looking at, except the reminder', () => {
    const memory = noticeMemory();
    helperNotices(list([helper()]), memory, 0, null);
    const asking = helper({ needsYou: true, askedAt: 100 });
    expect(helperNotices(list([asking]), memory, 200, 'dc_aaaaaaaa01')).toEqual([]);
    expect(helperNotices(list([asking]), memory, 100 + REMIND_MS, 'dc_aaaaaaaa01')).toHaveLength(1);
    expect(helperNotices(list([helper({ status: 'done', endedAt: 5 })]), memory, 300, 'dc_aaaaaaaa01')).toEqual([]);
  });

  it('never reminds again for a request it already reminded for, after the window restarts', () => {
    const memory = noticeMemory([['hp_00000001', 1000]]);
    const asking = helper({ needsYou: true, askedAt: 1000 });
    helperNotices(list([asking]), memory, 2000, null);
    expect(helperNotices(list([asking]), memory, 1000 + 2 * REMIND_MS, null)).toEqual([]);
  });

  it('uses fixed words with nothing a model wrote', () => {
    for (const kind of ['asks', 'reminder', 'ended'] as const) {
      const words = noticeWords(kind);
      expect(`${words.title} ${words.body}`).not.toMatch(/dentist|“/);
    }
  });
});

describe('Helper messages in a chat', () => {
  const note = (id: string, at: number): ChatLine => ({
    id,
    role: 'note',
    tone: 'info',
    text: 'found',
    at,
    helper: 'Find a dentist',
  });
  const you = (at: number): ChatLine => ({ id: `y${at}`, role: 'you', text: 'hi', at });

  it('folds two or more in a row under one row, and leaves one alone', () => {
    const rows = groupHelperRows(chatRows([you(1), note('a', 2), note('b', 3), you(4), note('c', 5)], null));
    expect(rows.map(row => (row.kind === 'helpers' ? `helpers:${row.rows.length}` : row.kind))).toEqual([
      'line',
      'helpers:2',
      'line',
      'line',
    ]);
  });
});
