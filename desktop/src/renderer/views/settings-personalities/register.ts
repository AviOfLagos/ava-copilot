import { registerSettingsSection } from '../registry';
import { PersonalitiesSettings } from './Personalities';

registerSettingsSection({
  id: 'personalities',
  title: 'Personalities and agents',
  order: 40,
  Component: PersonalitiesSettings,
});
