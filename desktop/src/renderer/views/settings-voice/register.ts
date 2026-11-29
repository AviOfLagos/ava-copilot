import { registerSettingsSection } from '../registry';
import { VoiceSettings } from './Voice';

registerSettingsSection({ id: 'voice', title: 'Voice', order: 30, Component: VoiceSettings });
