import { registerView } from '../registry';
import { MeetingsView } from './MeetingsView';

// A video camera
const ICON =
  'M3 6.5A1.5 1.5 0 0 1 4.5 5h10A1.5 1.5 0 0 1 16 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 3 17.5zM17 10l4-2.5v9L17 14z';

// Read and search only: notes are taken in the browser (docs/desktop-port.md §1, "browser-only")
registerView({ id: 'meetings', title: 'Meetings', icon: ICON, order: 45, Component: MeetingsView });
