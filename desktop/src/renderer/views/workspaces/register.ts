import { registerView } from '../registry';
import { WorkspacesView } from './WorkspacesView';

// The extension's Workspaces (docs/desktop-port.md §3, wave 2). A stack of folders
const ICON = 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6zm2 4v7h14v-7H5z';

registerView({ id: 'workspaces', title: 'Workspaces', icon: ICON, order: 45, Component: WorkspacesView });
