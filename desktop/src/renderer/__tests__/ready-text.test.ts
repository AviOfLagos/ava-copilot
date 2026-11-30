import { describe, expect, it } from 'vitest';
import { readyRows } from '../ready-text';
import type { BrainView } from '../../shared/ipc';

const on = (changes: Partial<Extract<BrainView, { state: 'on' }>> = {}): BrainView => ({
  state: 'on',
  version: '0.1.0',
  browserOpen: false,
  whatsapp: 'off',
  queued: 0,
  assistantReady: false,
  ...changes,
});

describe('Get Ava ready', () => {
  it('asks macOS only for what is not decided, and says where to turn on what he turned off', () => {
    const rows = readyRows({ brain: on(), microphone: 'not-determined', calendar: 'denied' });
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    expect(byId.brain).toMatchObject({ state: 'done' });
    expect(byId.microphone).toMatchObject({ state: 'todo', askable: true });
    expect(byId.calendar).toMatchObject({ state: 'off', askable: false });
    expect(byId.calendar.line).toContain('Privacy & Security › Calendars');
    expect(byId.model).toMatchObject({ state: 'todo' });
    expect(byId.extension).toMatchObject({ state: 'todo' });
  });

  it('is all done once Ava Brain runs with a model, Chrome is connected and both are allowed', () => {
    const rows = readyRows({
      brain: on({ assistantReady: true, browserOpen: true }),
      microphone: 'granted',
      calendar: 'granted',
    });
    expect(rows.every(row => row.state === 'done' && !row.askable)).toBe(true);
  });

  it('waits for Ava Brain before asking for Calendar', () => {
    const rows = readyRows({
      brain: { state: 'off', message: 'Ava Brain is not running on this Mac.' },
      microphone: 'granted',
      calendar: null,
    });
    expect(rows.find(row => row.id === 'calendar')).toMatchObject({ askable: false, state: 'todo' });
    expect(rows.find(row => row.id === 'brain')?.line).toContain('Starting');
  });
});
