import { Package } from 'lucide-react';
import { registerView } from '../registry';
import { ProductsView } from './ProductsView';

// Each workspace's product profile (docs/desktop-port.md §3, wave 2)
registerView({ id: 'products', title: 'Product', icon: Package, order: 46, Component: ProductsView });
