import { registerSettingsSection } from '../registry';
import { PermissionsSettings } from './Permissions';

// After Memory (50), before Privacy & safety (60)
registerSettingsSection({ id: 'permissions', title: 'Permissions', order: 55, Component: PermissionsSettings });
