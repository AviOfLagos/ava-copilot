import { ChartColumn } from 'lucide-react';
import { registerView } from '../registry';
import { GrowthView } from './GrowthView';

// Each product's numbers, read only (docs/desktop-port.md §3, wave 2)
registerView({ id: 'growth', title: 'Numbers', icon: ChartColumn, order: 47, Component: GrowthView });
