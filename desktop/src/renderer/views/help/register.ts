import { registerView } from '../registry';
import { HelpView } from './HelpView';

// The extension's Help page (docs/desktop-port.md §3, Help): low in the rail, after Agents (90), just above Settings
registerView({
  id: 'help',
  title: 'Help',
  // A question mark in a ring
  icon: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16zm0 11.6a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM12 6a3.6 3.6 0 0 0-3.6 3.6h2a1.6 1.6 0 1 1 2.4 1.4c-.9.6-1.8 1.3-1.8 2.8v.4h2v-.3c0-.7.4-1 1-1.5A3.6 3.6 0 0 0 12 6z',
  order: 95,
  Component: HelpView,
});
