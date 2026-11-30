import { registerView } from '../registry';
import { ProductsView } from './ProductsView';

// Each workspace's product profile (docs/desktop-port.md §3, wave 2). A box
const ICON =
  'M12 2 3 6.5v11L12 22l9-4.5v-11L12 2zm0 2.2 6.6 3.3L12 10.8 5.4 7.5 12 4.2zM5 9.1l6 3v7.6l-6-3V9.1zm8 10.6v-7.6l6-3v7.6l-6 3z';

registerView({ id: 'products', title: 'Product', icon: ICON, order: 46, Component: ProductsView });
