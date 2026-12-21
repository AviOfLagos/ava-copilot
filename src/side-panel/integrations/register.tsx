// The integrations stream registers its places and settings sections here (see ../registry.ts).
import { lazy } from 'react';
import { Plug } from 'lucide-react';
import { registerPlace } from '../registry';
// Loaded when the place is first opened, not with the panel (see SidePanel.tsx's Suspense)
const ConnectorsPlace = lazy(() => import('./ConnectorsPlace'));

registerPlace({
  id: 'connectors',
  label: 'conn_place',
  icon: Plug,
  group: 'profile',
  order: 20,
  Component: ConnectorsPlace,
});
