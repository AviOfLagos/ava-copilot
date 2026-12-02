import { ListChecks } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopTasksReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { TasksView, keepTasksCount, tasksCount } from './TasksView';

registerView({ id: 'tasks', title: 'Tasks', icon: ListChecks, order: 20, Component: TasksView, count: tasksCount });

// The rail's badge (tasks due), read slowly while the view is not open
const COUNT_MS = 60_000;
const readCount = () =>
  callView(DESKTOP_WORK_ROUTES.tasksList, {}, desktopTasksReplySchema)
    .then(reply => keepTasksCount(reply.tasks))
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);
