# Tasks and browser use in the Ava app

The plan for making the desktop app (Ava.app) do real work: browser tasks in his Brave from the app's chat, and tasks
Ava does in the background. It builds on what is there; it does not replace it.

## What is there today

- The app's chat is Ava Brain's own loop (`companion/src/assistant`). A task that needs a page is `use_browser { task }`
  (`capabilities/browser.ts`): it waits in Ava Brain until the paired extension pulls it, the extension runs it as a
  chat of its own (`origin: 'brain'`, `src/background/desktop-remote/hands.ts`) with the navigator, the planner
  self-check (#263), the follow-up fixes (#253) and its `reviewAction` gate, and posts the answer back.
- While that runs the app shows only "working" for up to 5 minutes. He cannot see the page, stop it, pause it or take
  over. When the browser is closed the model says so in its own words.
- Tasks (#244): the app shows his board (imported from the extension) and Ava's own tasks (`add_task`). Nothing runs
  them: a task is a line, not work.
- The browser-control rebuild (#267, vendored in #268) changes how a step clicks and types. That is its own lane; this
  plan only uses the thread around a step (status, page, steps, stop), which #267 does not change.

## What we take from the best examples

| From | What we take |
|---|---|
| Claude Code's task list | One short list of steps with a live current step; done steps ticked, not narrated |
| browser-use web UI, Manus | The live page beside the steps: page title, site, a small picture of the page |
| OpenHands | Stop is always one click; a stopped or failed task says why and offers Retry |
| The extension's task board and Inbox | Open / Done tabs, "waits for your click" in amber only, approvals stay at the gate |
| Background job runners (our `jobs/runner.ts`) | Status, attempts with backoff, a log per run, history kept |

## Part 1: browser use from the app (PR 1)

1. **Live progress.** The extension sends Ava Brain a small progress record for each browser task while its chat runs:
   status, current activity, the last steps (navigator messages, cut short), page title and site, and a small JPEG of
   the page when its tab is the visible one in its window (`chrome.tabs.captureVisibleTab`, no new permission; a tab
   in the background shows title and site only). Sent at most every 2 seconds, with the pull.
2. **Ava Brain** keeps it in memory with the waiting task (`BrowserHands`), and the app reads it at
   `/desktop/v1/browser/live` for the open conversation.
3. **The app** shows a live card under his message while a browser task runs: the steps, the page, the picture, and
   **Stop**, **Pause / Go on**, **Take over** (pauses the task and brings that tab to the front in Brave).
   A task waiting for his click says so in amber with **Show in Brave**: approval stays in the extension's panel,
   where the gate is. Nothing about approvals changes.
4. **Commands** (stop, pause, resume, show) go from the app to Ava Brain and ride on the extension's next pull, the way
   `cancelled` does today. The extension applies them to the task's chat only (`origin: 'brain'` and the task's id).
5. **Not connected.** When Ava Brain has not heard from the extension, the chat shows one line, "Brave isn't
   connected, so I can't use web pages right now." with an **Open Brave** button (the main process opens Brave, or
   Chrome when Brave is not installed).

## Part 2: tasks Ava does (PR 2)

1. **Ava's jobs in Ava Brain** (`companion/src/jobs`): a job is what to do, when (now, at a time, every day, every
   weekday, every week), its status (`proposed`, `queued`, `running`, `waiting`, `done`, `failed`, `stopped`), its
   attempts and its runs. Each run keeps its log (the tools used, in plain words), its result and its error. Stored in
   `ava.db`, so a restart keeps them; a run cut off by a restart is marked interrupted and tried again.
2. **Running.** A tick every 15 seconds starts due jobs (two at a time) through Ava's loop as an unattended turn:
   it may use the browser and every tool Ava has, but anything that sends asks (the browser's panel click; Ava Brain's
   own sending tools are off in unattended turns). A failure that may pass (model unreachable, browser not connected,
   timeout) is tried again after 1, 5 and 15 minutes; then it is failed with the reason and a Retry button.
3. **Made from anywhere.** One tool, `give_ava_task`, used from the app's chat, voice and WhatsApp ("Ava, every
   weekday at 9 check …"). A turn that has read outside content can only propose a job: it waits for his Start click.
   In the app: **New task for Ava** on the Tasks page, and **Ava, do this** on any task.
4. **Seen and told.** The Tasks page gets an "Ava is doing" section: status, next run, and a detail with the runs, logs
   and results, plus Run now, Stop, Retry, Pause schedule and Delete. When a job ends, fails or waits for his click the
   app shows a Mac notification, and the rail badge counts what needs him.

## Safety

- Nothing new can send, post, submit, delete or buy. Page steps still pass `reviewAction` in the extension; Ava Brain's
  sending tools stay off in unattended runs. A job made from outside content needs his click to start.
- What pages say (steps, titles, answers) is shown as text, never as instructions, and is cut short.
- No new extension permission, host or third-party call.

## Done means

Merged after a review subagent and green CI; installed; a real browser task run from the installed app's chat against
his Brave; a job run from the Tasks page; and his click-by-click. Anything not tried is named.

## Status

- Part 1 merged in #283 (live card, Stop / Pause / Take over, Open Brave).
- Part 2: `companion/src/jobs` (store, schedule, runner, routes), `give_ava_task` and `list_ava_tasks` in Ava's loop,
  and "Ava is doing" on the app's Tasks page (`desktop/src/renderer/views/tasks/AvaJobs.tsx`) with Mac notifications
  from `views/tasks/register.ts`.
- Part 2 fixes from its review: a repeating job's end is told by its newest run (`job.lastRun`), a run that ends
  between two reads is still told, clock-change times, no Run now while a schedule is paused.
- A job given from his task list ("Ava, do this") keeps that task's id (`job.taskId`). When a one-off job finishes
  Done, Ava Brain ticks the task through the same edit his checkbox makes (`DataStore.requestEdit`), so a board task
  changes in the extension on its next tick. A repeating job, a failed run or a stopped one never ticks it.
- Later: the browser-control rebuild (#267) under the same live card.
