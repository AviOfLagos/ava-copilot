// Registers Settings › Connections › Chat watcher; see ../registry.ts
import { registerSettingsSection } from '../registry';
import ChatWatcherSettings from './ChatWatcherSettings';

registerSettingsSection({
  id: 'chat-watcher',
  label: 'chatw_title',
  page: 'connections',
  order: 32,
  keywords: ['whatsapp', 'slack', 'group', 'reply', 'watch', 'chat', 'allowlist', 'kill switch'],
  Component: ChatWatcherSettings,
});
