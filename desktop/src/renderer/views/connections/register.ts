import { Plug } from 'lucide-react';
import { registerView } from '../registry';
import { ConnectionsView } from './ConnectionsView';

// The Connections page as in the extension (docs/desktop-port.md §3, connections)
registerView({
  id: 'connections',
  title: 'Connections',
  icon: Plug,
  order: 75,
  Component: ConnectionsView,
});
