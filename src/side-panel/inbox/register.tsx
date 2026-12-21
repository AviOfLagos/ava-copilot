// The inbox stream registers its places and settings sections here (see ../registry.ts).
import { lazy } from 'react';
import { Inbox } from 'lucide-react';
import { registerPlace, registerSettingsSection } from '../registry';
// Loaded when the place is first opened, not with the panel (see SidePanel.tsx's Suspense)
const InboxPlace = lazy(() => import('./InboxPlace'));
import InboxSettingsSection from './InboxSettingsSection';

registerPlace({
  id: 'inbox',
  label: 'inbox_title',
  icon: Inbox,
  group: 'top',
  order: 10,
  Component: InboxPlace,
});

registerSettingsSection({
  id: 'inbox',
  label: 'inbox_settings_title',
  page: 'meetings',
  order: 20,
  keywords: ['inbox', 'approvals', 'whatsapp', 'watch'],
  Component: InboxSettingsSection,
});
