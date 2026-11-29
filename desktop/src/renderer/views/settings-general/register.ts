import { registerSettingsSection } from '../registry';
import { GeneralSettings } from './General';

// After Look (0) and Ava's model (10), in the extension's page order: General, Voice, Personalities, Memory, Privacy
registerSettingsSection({ id: 'general', title: 'General', order: 20, Component: GeneralSettings });
