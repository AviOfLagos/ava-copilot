import { registerView } from '../registry';
import { GrowthView } from './GrowthView';

// Each product's numbers, read only (docs/desktop-port.md §3, wave 2). Rising bars
const ICON = 'M4 20V10h3v10H4zm6.5 0V4h3v16h-3zM17 20v-7h3v7h-3z';

registerView({ id: 'growth', title: 'Numbers', icon: ICON, order: 47, Component: GrowthView });
