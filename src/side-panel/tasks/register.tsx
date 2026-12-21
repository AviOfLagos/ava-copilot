// The task board's place in the drawer (docs/pm-desk.md, Part 2.4; see ../registry.ts).
import { lazy } from 'react';
import { ListChecks } from 'lucide-react';
import { registerPlace } from '../registry';
// Loaded when the place is first opened, not with the panel (see SidePanel.tsx's Suspense)
const TasksPlace = lazy(() => import('./TasksPlace'));

registerPlace({
  id: 'tasks',
  label: 'tasks_title',
  icon: ListChecks,
  group: 'top',
  order: 15,
  Component: TasksPlace,
});
