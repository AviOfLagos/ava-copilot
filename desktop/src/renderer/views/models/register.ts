import { registerView } from '../registry';
import { ModelsView } from './ModelsView';

// Models and providers as in the extension (docs/desktop-port.md §3, models)
registerView({
  id: 'models',
  title: 'Models',
  // A chip
  icon: 'M9 3h2v2h2V3h2v2h2a2 2 0 0 1 2 2v2h2v2h-2v2h2v2h-2v2a2 2 0 0 1-2 2h-2v2h-2v-2h-2v2H9v-2H7a2 2 0 0 1-2-2v-2H3v-2h2v-2H3V9h2V7a2 2 0 0 1 2-2h2V3zm-2 4v10h10V7H7zm2 2h6v6H9V9z',
  order: 70,
  Component: ModelsView,
});
