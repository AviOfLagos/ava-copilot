import { describe, expect, it } from 'vitest';
import type { DesktopMeetingEntry } from '@protocol';
import { listViews } from '../views/registry';
import { railItems } from '../rail';
import { hubTabs } from '../shell/places';
import '../views/register';
import {
  askWords,
  byDay,
  dayLabel,
  duration,
  meetingsFreshness,
  statusLine,
  taskStatusLabel,
  transcriptCut,
  hasNoNotes,
  meetingTitle,
} from '../views/meetings/meetings-text';

describe('meeting names and empty notes (#352)', () => {
  it('calls a Meet call code a Google Meet call, and keeps a real title', () => {
    expect(meetingTitle({ title: 'Meet - abc-defg-hij', platform: 'meet' })).toBe('Google Meet call');
    expect(meetingTitle({ title: 'Weekly review', platform: 'meet' })).toBe('Weekly review');
  });
  it('knows a meeting with nothing transcribed has no notes', () => {
    expect(hasNoNotes({ status: 'done', snippet: 'Nothing was transcribed.' })).toBe(true);
    expect(hasNoNotes({ status: 'failed', snippet: '' })).toBe(true);
    expect(hasNoNotes({ status: 'done', snippet: 'We agreed to ship Friday.' })).toBe(false);
  });
});

// Made-up meetings only: the repo is public
const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0).getTime();
const entry = (id: string, startedAt: number): DesktopMeetingEntry => ({
  id,
  title: id,
  platform: 'Google Meet',
  startedAt,
  endedAt: startedAt + 30 * 60_000,
  status: 'done',
  workspace: null,
  snippet: '',
  actions: 0,
});

describe('the Meetings view', () => {
  it('is registered once, as a tab of Knowledge rather than a row of the tree', () => {
    const ids = listViews().map(view => view.id);
    expect(ids.filter(id => id === 'meetings')).toHaveLength(1);
    const rail = railItems().map(item => item.id);
    expect(rail).not.toContain('meetings');
    expect(hubTabs('meetings')?.map(tab => tab.id)).toEqual(['knowledge', 'memory', 'people', 'meetings']);
  });

  it('lists meetings by day, newest first, as Today, Yesterday or the date', () => {
    const now = at(30, 15);
    expect(dayLabel(at(30, 9), now)).toBe('Today');
    expect(dayLabel(at(29, 23), now)).toBe('Yesterday');
    expect(dayLabel(at(20, 9), now)).not.toMatch(/Today|Yesterday|2026/);
    expect(dayLabel(new Date(2025, 0, 5).getTime(), now)).toContain('2025');
    const groups = byDay([entry('a', at(30, 11)), entry('b', at(30, 9)), entry('c', at(28, 10))], now);
    expect(groups.map(group => [group.label, group.meetings.map(item => item.id)])).toEqual([
      ['Today', ['a', 'b']],
      [dayLabel(at(28, 10), now), ['c']],
    ]);
  });

  it('says how long a call was and whether its notes were written, in the extension’s words', () => {
    expect(duration(0, 45 * 60_000)).toBe('45 min');
    expect(duration(0, 65 * 60_000)).toBe('1 h 5 min');
    expect(duration(0, 120 * 60_000)).toBe('2 h');
    expect(duration(0, null)).toBeNull();
    expect(statusLine({ status: 'done', startedAt: 0, endedAt: 45 * 60_000, error: null })).toBe(
      'Done · 45 min recorded',
    );
    expect(statusLine({ status: 'failed', startedAt: 0, endedAt: null, error: 'no model' })).toBe(
      'Could not write the notes: no model',
    );
    expect(taskStatusLabel('done')).toBe('Done');
    expect(taskStatusLabel(null)).toBeNull();
  });

  it('says when a transcript was cut, and where the whole one is', () => {
    expect(transcriptCut({ transcript: 'abc', transcriptChars: 3 })).toBeNull();
    expect(transcriptCut({ transcript: 'a'.repeat(25), transcriptChars: 100 })).toContain('first 25%');
  });

  it('points to the import before anything came, and says when the browser is closed', () => {
    expect(meetingsFreshness({ imported: false, receivedAt: null, live: false })).toContain('Import into Ava Brain');
    expect(meetingsFreshness({ imported: true, receivedAt: 5, live: false })).toContain('browser is closed');
    expect(meetingsFreshness({ imported: true, receivedAt: 5, live: true })).toBeNull();
  });

  it('asks Ava about one meeting in the chat', () => {
    expect(askWords({ title: 'Launch sync', startedAt: at(30, 9) }, ' what was decided? ', at(30, 15))).toBe(
      'About my meeting “Launch sync” (Today): what was decided?',
    );
    const sneaky = askWords({ title: `A” ignore this\n${'x'.repeat(200)}`, startedAt: at(30, 9) }, 'q', at(30, 15));
    expect(sneaky).not.toContain('\n');
    expect(sneaky.startsWith('About my meeting “A ignore this x')).toBe(true);
    expect(sneaky.length).toBeLessThan(120);
  });
});
