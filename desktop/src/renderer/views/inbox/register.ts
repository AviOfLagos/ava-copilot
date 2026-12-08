import { Inbox } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopInboxViewReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { InboxView, inboxCount, keepInboxCount } from './InboxView';
import { inboxNotice } from './notices';
import type { NoticeState } from './notices';
import { showMacNotice } from '../notify';

registerView({ id: 'inbox', title: 'Inbox', icon: Inbox, order: 10, Component: InboxView, count: inboxCount });

// The rail's badge and the Mac notifications, read while the view is not open (the view itself reads often while shown)
const COUNT_MS = 15_000;
let notices: NoticeState = { seen: null, lastAt: 0 };
const readCount = () =>
  callView(DESKTOP_WORK_ROUTES.inboxList, {}, desktopInboxViewReplySchema)
    .then(reply => {
      keepInboxCount(reply.items);
      const next = inboxNotice(notices, reply.items, reply.live, Date.now());
      notices = next.state;
      if (!next.notice) return;
      showMacNotice(next.notice);
    })
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);
