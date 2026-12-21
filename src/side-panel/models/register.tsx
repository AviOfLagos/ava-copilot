// The models stream registers its place here (see ../registry.ts). The lead imports this file from
// ../registers.ts.
import { lazy } from 'react';
import { Cpu } from 'lucide-react';
import { registerPlace } from '../registry';
// Loaded when the place is first opened, not with the panel (see SidePanel.tsx's Suspense)
const ModelsPage = lazy(() => import('./ModelsPage'));

registerPlace({
  id: 'models',
  group: 'profile',
  order: 40,
  label: 'models_title',
  icon: Cpu,
  Component: ModelsPage,
});
