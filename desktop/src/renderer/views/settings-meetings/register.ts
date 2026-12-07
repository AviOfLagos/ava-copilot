import { registerSettingsSection } from '../registry';
import { MeetingsSettings, RoundsSettings } from './Meetings';
import './meetings-settings.css';

// After General (20); the extension has Rounds on its General page and Meetings after Memory
registerSettingsSection({ id: 'rounds', title: 'Rounds and check-ins', order: 25, Component: RoundsSettings });
registerSettingsSection({ id: 'meetings', title: 'Meetings', order: 55, Component: MeetingsSettings });
