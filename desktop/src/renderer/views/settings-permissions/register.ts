import { registerSettingsSection } from '../registry';
import { PermissionsSettings } from './Permissions';

// After Memory (50) and Meetings (55), before Privacy & safety (60)
registerSettingsSection({
  id: 'permissions',
  title: 'Permissions & safety',
  order: 58,
  Component: PermissionsSettings,
});
