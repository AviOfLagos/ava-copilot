import { describe, expect, it } from 'vitest';
import { listSettingsSections } from '../views/registry';
import { searchPanes, settingsGroups, settingsPanes } from '../views/settings-page/panes';

describe('Settings, grouped and searchable (#423)', () => {
  it('puts every pane in exactly one group, in its own order', async () => {
    await import('../views/register');
    const panes = settingsPanes(listSettingsSections());
    const groups = settingsGroups(panes);
    expect(groups.map(group => group.title)).toEqual(['You', 'Ava', 'Connections', 'Safety', 'System']);
    const grouped = groups.flatMap(group => group.panes.map(pane => pane.id));
    expect([...grouped].sort()).toEqual(panes.map(pane => pane.id).sort());
    for (const group of groups) {
      const order = group.panes.map(pane => panes.findIndex(other => other.id === pane.id));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
    expect(groups[0].panes[0].id).toBe('general');
    expect(groups.at(-1)?.panes.at(-1)?.id).toBe('advanced');
  });

  it('sends a pane nobody grouped to System', () => {
    expect(settingsGroups([{ id: 'new-thing', label: 'New thing' }])).toEqual([
      { title: 'System', panes: [{ id: 'new-thing', label: 'New thing' }] },
    ]);
  });

  it('finds a setting by its title, or one inside the window’s own panes', async () => {
    await import('../views/register');
    const panes = settingsPanes(listSettingsSections());
    expect(searchPanes(panes, 'voice').map(pane => pane.id)).toEqual(['voice']);
    expect(searchPanes(panes, 'PRIVACY safety').map(pane => pane.id)).toEqual(['privacy']);
    expect(searchPanes(panes, 'text size').map(pane => pane.id)).toEqual(['general']);
    expect(searchPanes(panes, 'api key').map(pane => pane.id)).toEqual(['model']);
    expect(searchPanes(panes, 'nothing like this')).toEqual([]);
    expect(searchPanes(panes, '  ')).toEqual(panes);
  });
});
