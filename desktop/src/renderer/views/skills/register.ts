import { ScrollText } from 'lucide-react';
import { registerView } from '../registry';
import { SkillsView } from './SkillsView';

// The Skills page as in the extension (docs/desktop-port.md §3, wave 2)
registerView({
  id: 'skills',
  title: 'Skills',
  icon: ScrollText,
  order: 55,
  Component: SkillsView,
});
