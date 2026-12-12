import type { SettingsSection } from '../registry';

/**
 * The side index of Settings (#348): one pane at a time. General, the model and macOS's permissions are the window's
 * own; every registered section is a pane of its own, and the technical ones share Advanced, last.
 */
export interface SettingsPane {
  id: string;
  label: string;
}

export function settingsPanes(sections: SettingsSection[]): SettingsPane[] {
  return [
    { id: 'general', label: 'General' },
    { id: 'model', label: 'Model' },
    { id: 'mac', label: 'Get Ava ready' },
    ...sections
      .filter(section => !section.advanced && section.id !== 'general')
      .map(section => ({ id: section.id, label: section.title })),
    { id: 'advanced', label: 'Advanced' },
  ];
}
