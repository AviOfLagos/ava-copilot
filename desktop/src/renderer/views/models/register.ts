import { Cpu } from 'lucide-react';
import { registerView } from '../registry';
import { ModelsView } from './ModelsView';

// Models and providers as in the extension (docs/desktop-port.md §3, models)
registerView({
  id: 'models',
  title: 'Models',
  icon: Cpu,
  order: 70,
  Component: ModelsView,
});
