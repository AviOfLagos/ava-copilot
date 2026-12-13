import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MeetingRecord } from '@extension/storage';
import { meetingData } from '../../../agents/triggers';
import { clockLine } from '../clock';

// Sunday 13 December 2026, 05:00 in Lagos (UTC+1), the morning Ava said it was 4 a.m.
const SUNDAY_5AM_LAGOS = Date.UTC(2026, 11, 13, 4, 0);

let savedTz: string | undefined;
beforeAll(() => {
  savedTz = process.env.TZ;
  process.env.TZ = 'Africa/Lagos';
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

describe('the time the planner and navigator are told', () => {
  it('is the user’s clock with the zone named, not UTC', () => {
    expect(clockLine(SUNDAY_5AM_LAGOS)).toBe('Sunday, 13 December 2026, 05:00 (Africa/Lagos, UTC+01:00)');
    expect(clockLine(SUNDAY_5AM_LAGOS)).not.toMatch(/04:00/);
  });

  it('takes a zone it is given, and falls back for an unknown one', () => {
    expect(clockLine(SUNDAY_5AM_LAGOS, 'UTC')).toBe('Sunday, 13 December 2026, 04:00 (UTC, UTC)');
    expect(clockLine(SUNDAY_5AM_LAGOS, 'Not/AZone')).toMatch(/05:00 \(Africa\/Lagos, UTC\+01:00\)$/);
  });

  it('puts the date on his side of midnight', () => {
    // 00:30 Monday in Lagos is still Sunday in UTC
    expect(clockLine(Date.UTC(2026, 11, 13, 23, 30))).toBe('Monday, 14 December 2026, 00:30 (Africa/Lagos, UTC+01:00)');
  });
});

describe('the meeting time an agent run is given', () => {
  it('is on the user’s clock with the zone named', () => {
    const meeting = {
      title: 'Weekly sync',
      note: null,
      markdown: '',
      startedAt: Date.UTC(2026, 11, 14, 15, 24),
      endedAt: Date.UTC(2026, 11, 14, 16, 0),
      url: 'https://meet.example.com/abc',
    } as unknown as MeetingRecord;
    expect(meetingData(meeting)).toContain(
      'A meeting ended: "Weekly sync" (Monday, 14 December 2026, 16:24 (Africa/Lagos, UTC+01:00)).',
    );
  });
});
