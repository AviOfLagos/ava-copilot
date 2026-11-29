// Settings › General › Look is shared with the extension (LookSection, shown in General); this keeps the window's
// own copy and the shared record the same while the window is open.
import { startLookSync } from './look';

if (typeof window !== 'undefined' && window.ava) startLookSync();
