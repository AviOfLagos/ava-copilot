import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_APPEARANCE_SETTINGS } from '@appearance';
import { listSettingsSections } from '../views/registry';
import '../views/register';
import { assistantNameProblem } from '../views/settings-general/General';
import { lookStep } from '../views/settings-look/look';
import { goalsOf, insightsOf } from '../views/memory/about';
import { settingsPanes } from '../views/settings-page/panes';
import { SettingsPage } from '../views/settings-page/SettingsPage';
import { listPersonalities } from '../views/settings-personalities/Personalities';

// The Settings sections shared with the extension (docs/desktop-port.md §3, stage "settings")
describe('settings sections', () => {
  const panes = settingsPanes(listSettingsSections());
  const page = (pane: string) =>
    renderToStaticMarkup(
      createElement(SettingsPage, {
        pane,
        onPane: () => undefined,
        look: DEFAULT_APPEARANCE_SETTINGS,
        onLook: () => undefined,
        brain: null,
        model: null,
        onModelChanged: () => undefined,
      }),
    );

  it('lists them in the side index in plain words, Advanced last', () => {
    expect(panes.map(pane => pane.label)).toEqual([
      'General',
      'Model',
      'Get Ava ready',
      'Rounds and check-ins',
      'Voice',
      'Personalities and agents',
      'Meetings',
      'Permissions & safety',
      'Reports to Ava’s team',
      'Privacy and safety',
      'Advanced',
    ]);
  });

  it('keeps the technical sections under Advanced, and no second Memory or Look', () => {
    const sections = listSettingsSections();
    expect(sections.filter(section => section.advanced).map(section => section.id)).toEqual([
      'runs',
      'diagnostics',
      'browser-limits',
    ]);
    expect(sections.some(section => section.id === 'memory')).toBe(false);
    const general = page('general');
    for (const label of ['Text size', 'Theme', 'Spacing']) expect(general.split(`>${label}</span>`)).toHaveLength(2);
    expect(general).not.toContain('Browser agent limits');
  });

  it('shows one part at a time and marks it in the index', () => {
    expect(page('privacy')).toMatch(/aria-current="page"[^>]*>Privacy and safety</);
    expect(page('privacy')).not.toContain('Text size');
    // A part that is gone (an old link) opens General
    expect(page('memory')).toContain('Text size');
  });

  it('keeps Advanced closed, with nothing of it drawn until he opens it', () => {
    const advanced = page('advanced');
    expect(advanced).toContain('<details class="settings-advanced">');
    expect(advanced).toContain('Show advanced options');
    expect(advanced).not.toContain('Browser agent limits');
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

describe('goals on the Memory page', () => {
  it('reads goals and what Ava noticed from the record, leaving out what is not one', () => {
    const value = { goals: [{ id: 'g', text: 'Ship it', source: 'user' }, { id: 7 }, null], insights: 'none' };
    expect(goalsOf(value).map(goal => goal.id)).toEqual(['g']);
    expect(insightsOf(value)).toEqual([]);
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
