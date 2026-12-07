import { Sun } from 'lucide-react';
import { registerView } from '../registry';
import { TodayView } from './TodayView';

registerView({ id: 'today', title: 'Today', icon: Sun, order: 5, Component: TodayView });
