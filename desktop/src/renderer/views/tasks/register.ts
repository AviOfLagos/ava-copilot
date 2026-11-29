import { DESKTOP_WORK_ROUTES, desktopTasksReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { TasksView, keepTasksCount, tasksCount } from './TasksView';

// A checklist
const ICON = 'M4 5h3v3H4zM9 5.5h11v2H9zM4 10.5h3v3H4zM9 11h11v2H9zM4 16h3v3H4zM9 16.5h11v2H9z';

registerView({ id: 'tasks', title: 'Tasks', icon: ICON, order: 20, Component: TasksView, count: tasksCount });

// The rail's badge (tasks due), read slowly while the view is not open
const COUNT_MS = 60_000;
const readCount = () =>
  callView(DESKTOP_WORK_ROUTES.tasksList, {}, desktopTasksReplySchema)
    .then(reply => keepTasksCount(reply.tasks))
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);
