// Registers Settings › Connections' "Connection check" section (see ../registry.ts, #174).
import { registerSettingsSection } from '../registry';
import SelfTestSettings from './SelfTestSettings';

registerSettingsSection({
  id: 'connections-selftest',
  label: 'selftest_settings_title',
  page: 'connections',
  order: 5,
  keywords: ['connection', 'check', 'test', 'health', 'whatsapp', 'drive', 'slack', 'meet', 'last worked'],
  Component: SelfTestSettings,
});
