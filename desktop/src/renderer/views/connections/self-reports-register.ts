import { createElement } from 'react';
import { registerSettingsSection } from '../registry';
import { SelfReports } from './SelfReports';

// Settings › Connections, after Permissions (58): GitHub for Ava's reports (docs/self-reports.md)
registerSettingsSection({
  id: 'self-reports',
  title: 'Reports to Ava’s team',
  order: 59,
  Component: () => createElement(SelfReports, { active: true }),
});
