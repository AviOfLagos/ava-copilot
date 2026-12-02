import { Inbox } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopInboxViewReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { InboxView, inboxCount, keepInboxCount } from './InboxView';

registerView({ id: 'inbox', title: 'Inbox', icon: Inbox, order: 10, Component: InboxView, count: inboxCount });

// The rail's badge, read slowly while the view is not open (the view itself reads often while shown)
const COUNT_MS = 30_000;
const readCount = () =>
  callView(DESKTOP_WORK_ROUTES.inboxList, {}, desktopInboxViewReplySchema)
    .then(reply => keepInboxCount(reply.items))
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);
