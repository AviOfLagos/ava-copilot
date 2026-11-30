import { registerView } from '../registry';
import { WorkflowsView } from './WorkflowsView';

// The Workflows page as in the extension (docs/desktop-port.md §3, wave 2)
registerView({
  id: 'workflows',
  title: 'Workflows',
  // Three nodes wired in a line
  icon: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm6-8h4v2h-4zM7 10h2v4H7zm10 0v3a3 3 0 0 1-3 3h-4v-2h4a1 1 0 0 0 1-1v-3z',
  order: 50,
  Component: WorkflowsView,
});
