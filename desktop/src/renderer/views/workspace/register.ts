import { Inbox, LayoutDashboard, Users } from 'lucide-react';
import { registerView } from '../registry';
import { GeneralView } from './GeneralView';
import { WorkspacePeopleView } from './WorkspacePeopleView';
import { WorkspaceView } from './WorkspaceView';

// Direction B (#420): reached from the workspace rail's squares, so not listed in the tree
registerView({
  id: 'workspace',
  title: 'Overview',
  icon: LayoutDashboard,
  order: 44,
  Component: WorkspaceView,
  inTree: false,
});
registerView({ id: 'general', title: 'General', icon: Inbox, order: 44.5, Component: GeneralView, inTree: false });
// A workspace's own pages (#421, #422): reached from the row of tabs under its name
registerView({
  id: 'ws-people',
  title: 'People',
  icon: Users,
  order: 44.1,
  Component: WorkspacePeopleView,
  inTree: false,
});
