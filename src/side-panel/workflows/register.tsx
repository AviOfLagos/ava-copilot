// The workflows stream registers its places and settings sections here (see ../registry.ts).
import { lazy } from 'react';
import { Workflow } from 'lucide-react';
import { registerPlace } from '../registry';
// Loaded when the place is first opened, not with the panel (see SidePanel.tsx's Suspense)
const WorkflowsPlace = lazy(() => import('./WorkflowsPlace'));

registerPlace({
  id: 'workflows',
  label: 'flow_place',
  icon: Workflow,
  group: 'top',
  order: 40,
  Component: WorkflowsPlace,
});
