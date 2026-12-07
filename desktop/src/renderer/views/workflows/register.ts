import { Workflow } from 'lucide-react';
import { registerView } from '../registry';
import { WorkflowsView } from './WorkflowsView';

// The Workflows page as in the extension (docs/desktop-port.md §3, wave 2)
registerView({
  id: 'workflows',
  title: 'Workflows',
  // Three nodes wired in a line
  icon: Workflow,
  order: 50,
  Component: WorkflowsView,
});
