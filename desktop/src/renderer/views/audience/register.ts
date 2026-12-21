import { Users } from 'lucide-react';
import { registerView } from '../registry';
import { AudienceView } from './AudienceView';

// The audience builder per workspace (docs/audience-builder.md)
registerView({ id: 'audience', title: 'Audience', icon: Users, order: 48, Component: AudienceView });
