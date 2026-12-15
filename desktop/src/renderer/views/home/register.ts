import { House } from 'lucide-react';
import { registerView } from '../registry';
import { HomeView } from './HomeView';

// First in the tree, and the page the window opens on (direction B, #417)
registerView({ id: 'home', title: 'Home', icon: House, order: -10, Component: HomeView });
