import { registerSettingsSection } from '../registry';
import { AboutYouSettings } from './AboutYou';

registerSettingsSection({ id: 'memory', title: 'Memory', order: 50, Component: AboutYouSettings });
