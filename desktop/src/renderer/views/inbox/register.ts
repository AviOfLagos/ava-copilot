import { DESKTOP_WORK_ROUTES, desktopInboxViewReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { InboxView, inboxCount, keepInboxCount } from './InboxView';

// An inbox tray
const ICON = 'M5 4h14l2 9h-5.5a3.5 3.5 0 0 1-7 0H3zM3 15h4.9a5.5 5.5 0 0 0 8.2 0H21v5H3z';

registerView({ id: 'inbox', title: 'Inbox', icon: ICON, order: 10, Component: InboxView, count: inboxCount });

// The rail's badge, read slowly while the view is not open (the view itself reads often while shown)
const COUNT_MS = 30_000;
const readCount = () =>
  callView(DESKTOP_WORK_ROUTES.inboxList, {}, desktopInboxViewReplySchema)
    .then(reply => keepInboxCount(reply.items))
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);
