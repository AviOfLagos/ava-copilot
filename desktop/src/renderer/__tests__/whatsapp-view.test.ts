import { describe, expect, it } from 'vitest';
import { codeLine, groupLine, groupWorkspaceLine, guestLine, ownerNumber } from '../views/whatsapp/whatsapp-text';

describe('WhatsApp settings words', () => {
  it('reads his other number as digits, or says why not', () => {
    expect(ownerNumber('')).toEqual({ number: null });
    expect(ownerNumber('+49 151 1234-5678')).toEqual({ number: '4915112345678' });
    expect(ownerNumber('0151 123')).toHaveProperty('problem');
    expect(ownerNumber('abc')).toHaveProperty('problem');
  });

  it('says how long a code works and how often it was used', () => {
    expect(codeLine({ code: 'X', until: null, singleUse: false, uses: 0 })).toBe('Until revoked');
    expect(codeLine({ code: 'X', until: null, singleUse: true, uses: 2 })).toBe('Until revoked · One use · used 2×');
    expect(codeLine({ code: 'X', until: Date.UTC(2026, 11, 9), singleUse: false, uses: 0 })).toMatch(/^Until /);
  });

  it('says whether a guest is paused', () => {
    const guest = {
      id: 'g_0123456789abcdef',
      name: 'Guest',
      joinedAt: Date.UTC(2026, 11, 1),
      paused: false,
      lastInAt: null,
    };
    expect(guestLine(guest)).toMatch(/^Joined /);
    expect(guestLine({ ...guest, paused: true })).toMatch(/^Paused · joined /);
  });

  it('counts a group’s week only when Ava is on in it', () => {
    const group = {
      id: 'w_0123456789abcdef',
      name: 'Team',
      size: 12,
      on: false,
      lastInAt: null,
      days: [],
      mode: 'quiet' as const,
      workspaceId: null,
      workspaceConfirmed: false,
      repliesPerHour: 6,
      quietStart: null,
      quietEnd: null,
    };
    expect(groupLine(group)).toBe('12 people · off');
    expect(groupLine({ ...group, on: true })).toBe('On · quiet · nothing yet');
    const day = {
      day: '2026-12-01',
      messages: 5,
      active: 3,
      questions: 1,
      mentions: 2,
      answered: 2,
      joins: 0,
      leaves: 0,
      hours: Array(24).fill(0),
    };
    expect(groupLine({ ...group, on: true, days: [day, { ...day, active: 4 }] })).toBe(
      'On · quiet · 7 days: 10 messages, up to 4 people a day, asked Ava 4, answered 4',
    );
  });

  it('says how a group answers, when it is silent, and its workspace', () => {
    const workspaces = [{ id: 'ws-solar', name: 'Solar' }];
    const group = {
      id: 'w_0123456789abcdef',
      name: 'Solar Team',
      size: 9,
      on: true,
      lastInAt: null,
      days: [],
      mode: 'answer' as const,
      workspaceId: 'ws-solar',
      workspaceConfirmed: false,
      repliesPerHour: 4,
      quietStart: '22:00',
      quietEnd: '07:00',
    };
    expect(groupWorkspaceLine(group, workspaces)).toBe('General (suggested: Solar)');
    expect(groupWorkspaceLine({ ...group, workspaceConfirmed: true }, workspaces)).toBe('Solar');
    expect(groupWorkspaceLine({ ...group, workspaceId: null }, workspaces)).toBe('General');
    expect(groupLine(group, 'Solar')).toBe(
      'On · answers anyone (4 an hour) · silent 22:00–07:00 · Solar · nothing yet',
    );
  });
});
