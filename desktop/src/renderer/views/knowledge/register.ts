import { BookOpen } from 'lucide-react';
import { registerView } from '../registry';
import { KnowledgeView } from './KnowledgeView';

registerView({ id: 'knowledge', title: 'Knowledge', icon: BookOpen, order: 40, Component: KnowledgeView });
