import { afterEach, describe, expect, it } from 'vitest';
import { Inbox } from 'lucide-react';
import { isViewPath } from '../../main/brain';
import { railItems } from '../rail';
import { clearRegistry, listSettingsSections, registerSettingsSection, registerView } from '../views/registry';

const Nothing = () => null;

describe('feature views', () => {
  afterEach(clearRegistry);

  it('puts a feature in the rail by its order, Chat first and Settings last', () => {
    registerView({ id: 'inbox', title: 'Inbox', icon: Inbox, order: 10, Component: Nothing });
    registerView({ id: 'growth', title: 'Growth', icon: Inbox, order: 95, Component: Nothing });
    expect(railItems().map(item => item.id)).toEqual(['chat', 'inbox', 'keys', 'agents', 'growth', 'settings']);
  });

  it('refuses a view or section registered twice, or one taking a built-in id', () => {
    registerView({ id: 'tasks', title: 'Tasks', icon: Inbox, order: 1, Component: Nothing });
    expect(() => registerView({ id: 'tasks', title: 'Tasks', icon: Inbox, order: 1, Component: Nothing })).toThrow();
    expect(() => registerView({ id: 'settings', title: 'Mine', icon: Inbox, order: 1, Component: Nothing })).toThrow();
    registerSettingsSection({ id: 'voice', title: 'Voice', order: 30, Component: Nothing });
    registerSettingsSection({ id: 'general', title: 'General', order: 20, Component: Nothing });
    expect(listSettingsSections().map(section => section.id)).toEqual(['general', 'voice']);
  });

  it('lets a view reach only its own Ava Brain routes', () => {
    expect(isViewPath('/desktop/v1/inbox/list')).toBe(true);
    expect(isViewPath('/desktop/v1/settings')).toBe(true);
    for (const path of [
      '/v1/data/import',
      '/desktop/v1/../v1/pair',
      '/desktop/v1/x?y=1',
      '/desktop/v1/A',
      '/desktop/v1/model/set',
      '/desktop/v1/keys/answer',
      '/desktop/v1/agents/command',
      '/desktop/v1/status',
      'desktop/v1/x',
      42,
    ]) {
      expect(isViewPath(path)).toBe(false);
    }
  });
});
