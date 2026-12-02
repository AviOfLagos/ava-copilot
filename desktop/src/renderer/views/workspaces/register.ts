import { Layers } from 'lucide-react';
import { registerView } from '../registry';
import { WorkspacesView } from './WorkspacesView';

// The extension's Workspaces (docs/desktop-port.md §3, wave 2)
registerView({ id: 'workspaces', title: 'Workspaces', icon: Layers, order: 45, Component: WorkspacesView });
