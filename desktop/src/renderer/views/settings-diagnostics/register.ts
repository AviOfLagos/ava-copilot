import { registerSettingsSection } from '../registry';
import { DiagnosticsSettings } from './Diagnostics';

// What failed quietly in Ava Brain (#177)
registerSettingsSection({
  id: 'diagnostics',
  title: 'Diagnostics',
  order: 66,
  advanced: true,
  Component: DiagnosticsSettings,
});
