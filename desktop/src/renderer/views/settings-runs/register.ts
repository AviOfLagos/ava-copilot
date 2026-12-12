import { registerSettingsSection } from '../registry';
import { RunsSettings } from './Runs';

// Every model run on this Mac, content-free (#179)
registerSettingsSection({ id: 'runs', title: 'Runs', order: 65, advanced: true, Component: RunsSettings });
