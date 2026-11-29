import { registerSettingsSection } from '../registry';
import { PrivacySettings } from './Privacy';

registerSettingsSection({ id: 'privacy', title: 'Privacy & safety', order: 60, Component: PrivacySettings });
