import { describe, expect, it } from 'vitest';
import type { DesktopBrowserTask } from '@protocol';
import {
  awayLine,
  endedLine,
  keepFrames,
  LIVE_FRESH_MS,
  pictureChip,
  pictureOf,
  ranFor,
  readEvery,
  shownSteps,
  statusLine,
  WATCH_READ_MS,
  watchable,
} from '../browser-live-text';
import { chatRows, withBrowserCards } from '../chat';
import type { ChatLine } from '../chat';

const task = (progress: Partial<NonNullable<DesktopBrowserTask['progress']>> | null): DesktopBrowserTask => ({
  id: 'bt_abcdefghij',
  task: 'Read the weather',
  startedAt: 0,
  progress: progress && { status: 'running', activity: '', steps: [], page: null, thumb: null, ...progress },
});

describe('the live browser card’s words', () => {
  it('says where the task is', () => {
    expect(statusLine(task(null))).toMatch(/Handing it/);
    expect(statusLine(task({ activity: 'Reading the page' }))).toBe('Reading the page');
    expect(statusLine(task({ status: 'paused' }))).toMatch(/Go on/);
    expect(statusLine(task({ status: 'waiting' }))).toMatch(/your click/);
    expect(statusLine(task({ status: 'retrying', activity: 'the click' }))).toBe('Trying again: the click');
  });

  it('shows the newest steps and counts the rest', () => {
    const steps = ['1', '2', '3', '4', '5', '6', '7'];
    expect(shownSteps(task({ steps }))).toEqual({ steps: ['3', '4', '5', '6', '7'], earlier: 2 });
    expect(ranFor(0, 12_400)).toBe('12 s');
    expect(ranFor(0, 185_000)).toBe('3 min');
  });

  it('offers to open Brave only when it is away and was needed', () => {
    expect(awayLine({ connected: true, needed: true, tasks: [] })).toBeNull();
    expect(awayLine({ connected: false, needed: false, tasks: [] })).toBeNull();
    expect(awayLine({ connected: false, needed: true, tasks: [] })).toMatch(/isn’t connected/);
    expect(awayLine({ connected: false, needed: false, tasks: [task(null)] })).toMatch(/waits for it/);
    expect(readEvery(null, false)).toBe(6000);
    expect(readEvery({ tasks: [task(null)] }, false)).toBe(1500);
  });
});

describe('the live card’s picture (docs/agent-ui/spec.md §3.5)', () => {
  const running = (over: Partial<DesktopBrowserTask> = {}): DesktopBrowserTask => ({
    id: 'bt_abcdefghij',
    task: 'Read the weather page',
    startedAt: 0,
    progress: {
      status: 'running',
      activity: '',
      steps: [],
      page: { title: 'W', site: 'w.example' },
      thumb: 'data:small',
    },
    ...over,
  });
  const paused = running({
    progress: { status: 'paused', activity: '', steps: [], page: null, thumb: null },
  });

  it('reads about once a second only while a running card is watched', () => {
    expect(readEvery({ tasks: [running()] }, true, true)).toBe(WATCH_READ_MS);
    expect(readEvery({ tasks: [running()] }, true, false)).toBe(1500);
    expect(readEvery({ tasks: [] }, false, true)).toBe(6000);
  });

  it('says it is watching only while Ava has control', () => {
    expect(watchable(running())).toBe(true);
    expect(watchable(paused)).toBe(false);
    expect(watchable(running({ progress: null }))).toBe(false);
  });

  it('keeps a frame Ava Brain does not send again, takes a newer one, and drops an ended task’s', () => {
    const first = keepFrames({}, [running({ frame: 'data:one', frameAt: 10 })]);
    expect(first).toEqual({ bt_abcdefghij: { frame: 'data:one', at: 10 } });
    expect(keepFrames(first, [running({ frameAt: 10 })])).toEqual(first);
    expect(keepFrames(first, [running({ frame: 'data:two', frameAt: 20 })]).bt_abcdefghij.frame).toBe('data:two');
    expect(keepFrames(first, [])).toEqual({});
  });

  it('shows the larger frame over the small picture', () => {
    expect(pictureOf(running(), { frame: 'data:large', at: 1 })).toBe('data:large');
    expect(pictureOf(running(), undefined)).toBe('data:small');
  });

  it('says Live only while fresh frames come, and that he has control while paused', () => {
    expect(pictureChip(running(), { at: 1000 }, 2000)).toEqual({ words: 'Live', tone: 'live' });
    expect(pictureChip(running(), { at: 1000 }, 1000 + LIVE_FRESH_MS + 1)?.tone).toBe('still');
    expect(pictureChip(running(), undefined, 0)).toBeNull();
    expect(pictureChip(paused, { at: 1000 }, 1001)).toEqual({ words: 'You have control', tone: 'hold' });
  });

  it('says how a task ended', () => {
    expect(endedLine({ outcome: 'finished', startedAt: 0, endedAt: 42_000 })).toBe('Finished after 42 s');
    expect(endedLine({ outcome: 'stopped', startedAt: 0, endedAt: 180_000 })).toBe('Stopped after 3 min');
  });
});

describe('ended browser cards in the chat', () => {
  it('sit where the task started: after what he asked, before the answer', () => {
    const you = (at: number): ChatLine => ({ id: `y${at}`, role: 'you', text: 'hi', at });
    const ended = {
      id: 'bt_abcdefghij',
      task: 't',
      startedAt: 150,
      endedAt: 190,
      outcome: 'finished' as const,
      site: null,
      frame: null,
    };
    const rows = withBrowserCards(chatRows([you(100), you(200)], null), [ended]);
    expect(rows.map(row => row.kind)).toEqual(['line', 'browser', 'line']);
    expect(withBrowserCards(chatRows([you(100)], null), [ended]).map(row => row.kind)).toEqual(['line', 'browser']);
  });
});
