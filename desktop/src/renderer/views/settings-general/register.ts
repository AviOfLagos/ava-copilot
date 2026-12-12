import { registerSettingsSection } from '../registry';
import { BrowserAgentSettings, GeneralSettings } from './General';

// General's own part (the page puts Look, Updates and Startup with it), and the browser agent's limits under Advanced
registerSettingsSection({ id: 'general', title: 'General', order: 20, Component: GeneralSettings });
registerSettingsSection({
  id: 'browser-limits',
  title: 'Browser agent limits',
  order: 90,
  advanced: true,
  Component: BrowserAgentSettings,
});
