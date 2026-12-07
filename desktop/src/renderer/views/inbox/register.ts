import { Inbox } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopInboxViewReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { InboxView, inboxCount, keepInboxCount } from './InboxView';
import { inboxNotice } from './notices';
import type { NoticeState } from './notices';
import { OPEN_VIEW_EVENT } from '../registry';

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
      try {
        const shown = new Notification(next.notice.title, { body: next.notice.body, tag: next.notice.tag });
        shown.onclick = () => {
          window.focus();
          window.dispatchEvent(new CustomEvent(OPEN_VIEW_EVENT, { detail: 'inbox' }));
        };
      } catch {
        // Notifications off for the app: the badge and the page still say it
      }
    })
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);
