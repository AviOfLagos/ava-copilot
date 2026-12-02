import { CircleHelp } from 'lucide-react';
import { registerView } from '../registry';
import { HelpView } from './HelpView';

// The extension's Help page (docs/desktop-port.md §3, Help): low in the rail, after Agents (90), just above Settings
registerView({
  id: 'help',
  title: 'Help',
  icon: CircleHelp,
  order: 95,
  Component: HelpView,
});
