import { ListChecks } from 'lucide-react';
import { DESKTOP_JOB_ROUTES, DESKTOP_WORK_ROUTES, desktopJobsReplySchema, desktopTasksReplySchema } from '@protocol';
import { registerView } from '../registry';
import { callView } from '../ui';
import { jobEvents, jobsNeedingHim, signsOf } from './jobs-text';
import { TasksView, keepTasksCount, tasksCount } from './TasksView';

// The rail's badge: his tasks due, plus what of Ava's needs him (a task to start, a failure, a click in Brave)
let needing = 0;
registerView({
  id: 'tasks',
  title: 'Tasks',
  icon: ListChecks,
  order: 20,
  Component: TasksView,
  count: () => (tasksCount() ?? 0) + needing || null,
});

// His tasks due, read slowly while the view is not open
const COUNT_MS = 60_000;
const readCount = () =>
  callView(DESKTOP_WORK_ROUTES.tasksList, {}, desktopTasksReplySchema)
    .then(reply => keepTasksCount(reply.tasks))
    .catch(() => undefined);
void readCount();
setInterval(() => void readCount(), COUNT_MS);

// Ava's tasks, read whether or not the page is open, so a Mac notification says when one finishes, fails or needs
// his click (docs/desktop-tasks-browser.md, part 2)
const JOBS_MS = 10_000;
let signs: Map<string, string> | null = null;
const readJobs = () =>
  callView(DESKTOP_JOB_ROUTES.list, {}, desktopJobsReplySchema)
    .then(reply => {
      needing = jobsNeedingHim(reply.jobs);
      for (const event of jobEvents(signs, reply.jobs)) {
        try {
          const shown = new Notification(event.title, { body: event.body, tag: event.job.id, silent: false });
          shown.onclick = () => window.focus();
        } catch {
          // Notifications off for the app: the badge and the page still say it
        }
      }
      signs = signsOf(reply.jobs);
    })
    .catch(() => undefined);
void readJobs();
setInterval(() => void readJobs(), JOBS_MS);
