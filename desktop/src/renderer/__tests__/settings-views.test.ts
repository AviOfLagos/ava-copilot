import { describe, expect, it } from 'vitest';
import { DEFAULT_APPEARANCE_SETTINGS } from '@appearance';
import { listSettingsSections } from '../views/registry';
import '../views/register';
import { assistantNameProblem } from '../views/settings-general/General';
import { lookStep } from '../views/settings-look/look';
import { addFact, confirmFact, removeFact } from '../views/settings-memory/facts';
import type { Fact } from '../views/settings-memory/facts';
import { listPersonalities } from '../views/settings-personalities/Personalities';

// The Settings sections shared with the extension (docs/desktop-port.md §3, stage "settings")
describe('settings sections', () => {
  it('registers the settings sections in the extension’s page order', () => {
    expect(listSettingsSections().map(section => section.title)).toEqual([
      'General',
      'Rounds and check-ins',
      'Voice',
      'Personalities & agents',
      'Memory',
      'Meetings',
      'Permissions',
      'Privacy & safety',
      // The app's own: every model run on this Mac (#179)
      'Runs',
      // The app's own: what failed quietly in Ava Brain (#177)
      'Diagnostics',
    ]);
  });

  it('checks the assistant’s name as the extension does', () => {
    expect(assistantNameProblem(' Nova ')).toBeNull();
    expect(assistantNameProblem('')).toMatch(/name/);
    expect(assistantNameProblem('R2-D2')).toMatch(/Letters/);
    expect(assistantNameProblem('A'.repeat(25))).toMatch(/24/);
  });

  it('lists the built-in personalities first, then his own', () => {
    const listed = listPersonalities({ custom: [{ id: 'mine', name: 'Coach', description: '', icon: '' }, { id: 7 }] });
    expect(listed[0]).toMatchObject({ id: 'default', builtIn: true });
    expect(listed.at(-1)).toEqual({ id: 'mine', name: 'Coach', description: '', icon: '💬', builtIn: false });
  });
});

describe('the shared look', () => {
  const light = { ...DEFAULT_APPEARANCE_SETTINGS, theme: 'light' as const };
  const dark = DEFAULT_APPEARANCE_SETTINGS;
  const text = (look: object) => JSON.stringify(look);

  it('takes Chrome’s look when the window’s copy is unchanged since it was shared, or never was', () => {
    expect(lookStep(dark, light, text(dark))).toBe('take');
    expect(lookStep(dark, light, null)).toBe('take');
  });

  it('sends the window’s change from the header’s menu, and does nothing when they agree or none is shared', () => {
    expect(lookStep(light, dark, text(dark))).toBe('send');
    expect(lookStep(light, light, text(dark))).toBe('none');
    expect(lookStep(light, null, null)).toBe('none');
  });
});

describe('About you', () => {
  const fact = (id: string, over: Partial<Fact> = {}): Fact => ({
    id,
    text: `Fact ${id}`,
    category: 'other',
    workspaceId: null,
    source: 'said',
    status: 'active',
    via: 'chat',
    createdAt: 1,
    updatedAt: 1,
    previous: [],
    ...over,
  });

  it('adds a fact as active from here, and refreshes the same words instead of adding them twice', () => {
    const added = addFact([fact('a')], '  Likes  short answers ', 'preference', 9, 'b')!;
    expect(added.at(-1)).toMatchObject({ id: 'b', text: 'Likes short answers', status: 'active', source: 'settings' });
    expect(addFact(added, 'likes short answers!', 'other', 10, 'c')).toHaveLength(2);
    expect(addFact(added, '   ', 'other', 10, 'd')).toBeNull();
  });

  it('confirms a proposed fact and deletes one', () => {
    const facts = [fact('a', { status: 'proposed', source: 'said' }), fact('b')];
    expect(confirmFact(facts, 'a', 5)[0]).toMatchObject({ status: 'active', source: 'confirmed', updatedAt: 5 });
    expect(removeFact(facts, 'a').map(item => item.id)).toEqual(['b']);
  });
});

describe('Meetings settings times', () => {
  it('reads and writes times of day as the extension stores them', async () => {
    const { clock, fromClock, minutesOf, timeOrNull } = await import('../views/settings-meetings/time');
    expect(clock(8, 0)).toBe('08:00');
    expect(clock(24, 0)).toBeNull();
    expect(clock('8', 0)).toBeNull();
    expect(fromClock('07:30')).toEqual({ hour: 7, minute: 30 });
    expect(fromClock('7:30')).toBeNull();
    expect(timeOrNull('22:00')).toBe('22:00');
    expect(timeOrNull(null)).toBeNull();
    expect(minutesOf(150, 1)).toBe(2.5);
    expect(minutesOf(undefined, 2.5)).toBe(2.5);
  });
});
