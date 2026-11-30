import { registerView } from '../registry';
import { SkillsView } from './SkillsView';

// The Skills page as in the extension (docs/desktop-port.md §3, wave 2)
registerView({
  id: 'skills',
  title: 'Skills',
  // A page with lines
  icon: 'M6 2h9l5 5v15H6zm8 1.5V8h4.5zM9 11h8v2H9zm0 4h8v2H9zm0-8h4v2H9z',
  order: 55,
  Component: SkillsView,
});
