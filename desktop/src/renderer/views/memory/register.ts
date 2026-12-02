import { registerView } from '../registry';
import { MemoryView } from './MemoryView';

// A head with a spark: what Ava remembers about him
const ICON =
  'M12 3a7 7 0 0 0-7 7c0 2.4 1.2 4.5 3 5.8V19a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-3.2c1.8-1.3 3-3.4 3-5.8a7 7 0 0 0-7-7zm-1 6V6h2v3h3v2h-3v3h-2v-3H8V9z';

registerView({ id: 'memory', title: 'Memory', icon: ICON, order: 41, Component: MemoryView });
