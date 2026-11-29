import { registerView } from '../registry';
import { KnowledgeView } from './KnowledgeView';

// An open book
const ICON =
  'M3 5.5C5.5 4.3 8.5 4.3 11 5.8V20c-2.5-1.4-5.5-1.4-8-.3zM13 5.8c2.5-1.5 5.5-1.5 8-.3v14.2c-2.5-1.1-5.5-1.1-8 .3z';

registerView({ id: 'knowledge', title: 'Knowledge', icon: ICON, order: 40, Component: KnowledgeView });
