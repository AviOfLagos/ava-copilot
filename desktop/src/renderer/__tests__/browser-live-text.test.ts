import { describe, expect, it } from 'vitest';
import type { DesktopBrowserTask } from '@protocol';
import { awayLine, ranFor, readEvery, shownSteps, statusLine } from '../browser-live-text';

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
