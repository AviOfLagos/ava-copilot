import { Brain } from 'lucide-react';
import { registerView } from '../registry';
import { MemoryView } from './MemoryView';

registerView({ id: 'memory', title: 'Memory', icon: Brain, order: 41, Component: MemoryView });
