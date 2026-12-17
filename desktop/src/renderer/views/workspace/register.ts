import { BookOpen, Brain, CalendarDays, Inbox, LayoutDashboard, ListChecks, Users } from 'lucide-react';
import { registerView } from '../registry';
import { GeneralView } from './GeneralView';
import { WorkspaceKnowledgeView } from './WorkspaceKnowledgeView';
import { WorkspaceMeetingsView } from './WorkspaceMeetingsView';
import { WorkspaceMemoryView } from './WorkspaceMemoryView';
import { WorkspacePeopleView } from './WorkspacePeopleView';
import { WorkspaceTasksView } from './WorkspaceTasksView';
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
for (const [order, id, title, icon, Component] of [
  [44.2, 'ws-tasks', 'Tasks', ListChecks, WorkspaceTasksView],
  [44.3, 'ws-meetings', 'Meetings', CalendarDays, WorkspaceMeetingsView],
  [44.4, 'ws-knowledge', 'Knowledge', BookOpen, WorkspaceKnowledgeView],
  [44.45, 'ws-memory', 'Memory', Brain, WorkspaceMemoryView],
] as const) {
  registerView({ id, title, icon, order, Component, inTree: false });
}
