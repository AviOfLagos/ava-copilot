import { describe, expect, it } from 'vitest';
import { railItems } from '../rail';
import { HUBS, IN_SETTINGS, hubTabs, inTree, placeOf, settingsPaneFor } from '../shell/places';
import { listSettingsSections, listViews } from '../views/registry';
import '../views/register';
import { settingsGroups, settingsPanes } from '../views/settings-page/panes';

// Where each page lives after the tidy-up: the tree for every day, Knowledge's tabs, and Settings with Labs
describe('places', () => {
  it('keeps only the everyday places in the tree, Help and Settings at its foot', () => {
    expect(railItems().map(item => item.id)).toEqual([
      'home',
      'chat',
      'inbox',
      'tasks',
      'knowledge',
      'help',
      'settings',
    ]);
  });

  it('removes no page: each registered one is in the tree, a tab, in Settings, or reached from another page', () => {
    const tree = new Set(railItems().map(item => item.id));
    for (const view of listViews()) {
      const reached =
        tree.has(view.id) ||
        tree.has(placeOf(view.id)) ||
        Boolean(settingsPaneFor(view.id)) ||
        view.inTree === false ||
        view.id === 'today';
      expect(reached, view.id).toBe(true);
    }
  });

  it('shows Knowledge’s pages as its tabs, and marks Knowledge in the tree on each', () => {
    for (const id of ['knowledge', 'memory', 'people', 'meetings']) {
      expect(placeOf(id)).toBe('knowledge');
      expect(hubTabs(id)).toBe(HUBS.knowledge);
    }
    expect(hubTabs('inbox')).toBeNull();
    expect(inTree('memory')).toBe(false);
    expect(inTree('knowledge')).toBe(true);
  });

  it('opens a page that moved into Settings as its pane there, so old links and notifications still land', () => {
    expect(settingsPaneFor('models')).toBe('models');
    expect(settingsPaneFor('twin')).toBe('twin');
    expect(settingsPaneFor('keys')).toBe('keys');
    expect(settingsPaneFor('inbox')).toBeNull();
    expect(settingsPaneFor('knowledge')).toBeNull();
  });

  it('gives each moved page a pane of its own that no settings section uses', () => {
    const taken = new Set(['general', 'model', 'mac', 'advanced', ...listSettingsSections().map(item => item.id)]);
    const registered = new Set(['keys', 'agents', ...listViews().map(view => view.id)]);
    for (const [view, place] of Object.entries(IN_SETTINGS)) {
      expect(taken.has(place.pane), place.pane).toBe(false);
      expect(registered.has(view), view).toBe(true);
    }
  });

  it('puts the preview features under Labs, each with one line on how far along it is', () => {
    const panes = settingsPanes(listSettingsSections(), Object.keys(IN_SETTINGS));
    const labs = settingsGroups(panes).find(group => group.title === 'Labs');
    expect(labs?.panes.map(pane => pane.label)).toEqual(['Twin', 'Agent team', 'Numbers']);
    for (const pane of labs!.panes) expect(pane.status).toMatch(/^Preview\. .+\.$/);
    // Only Labs says so
    expect(panes.filter(pane => pane.status).length).toBe(3);
    expect(settingsGroups(panes).map(group => group.title)).toEqual([
      'You',
      'Ava',
      'Workspaces',
      'Connections',
      'Safety',
      'Labs',
      'System',
    ]);
  });
});
