import { registerView } from '../registry';
import { ConnectionsView } from './ConnectionsView';

// The Connections page as in the extension (docs/desktop-port.md §3, connections)
registerView({
  id: 'connections',
  title: 'Connections',
  // A plug
  icon: 'M9 2v5H7v4a5 5 0 0 0 4 4.9V22h2v-6.1A5 5 0 0 0 17 11V7h-2V2h-2v5h-2V2H9zm0 7h6v2a3 3 0 0 1-6 0V9z',
  order: 75,
  Component: ConnectionsView,
});
