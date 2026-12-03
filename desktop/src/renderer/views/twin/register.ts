import { Fingerprint } from 'lucide-react';
import { registerView } from '../registry';
import { TwinView } from './TwinView';

// After People (30): the twin is what Ava knows about how he writes to them
registerView({ id: 'twin', title: 'Twin', icon: Fingerprint, order: 35, Component: TwinView });
