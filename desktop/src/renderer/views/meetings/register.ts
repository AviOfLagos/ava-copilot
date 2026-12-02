import { Disc } from 'lucide-react';
import { registerView } from '../registry';
import { MeetingsView } from './MeetingsView';

// Read and search only: notes are taken in the browser (docs/desktop-port.md §1, "browser-only")
registerView({ id: 'meetings', title: 'Meetings', icon: Disc, order: 45, Component: MeetingsView });
