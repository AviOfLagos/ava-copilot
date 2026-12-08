import type {
  DesktopWorkflowsReply,
  MirrorRun,
  MirrorWorkflow,
  MirrorWorkflowNode,
  QueuedWorkflowsChange,
} from '@protocol';

/**
 * The Workflows view's words (docs/desktop-port.md §3, wave 2), the extension's Workflows page's words and order, so he
 * finds things in the same place in both. Plain functions, tested on their own.
 */

export const STATUS_WORDS: Record<MirrorRun['steps'][number]['status'], string> = {
  queued: 'Queued',
  running: 'Running',
  waiting_user: 'Waits for your click',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
  unknown_outcome: 'Outcome unknown',
  skipped: 'Skipped',
};

export const STATE_WORDS: Record<MirrorWorkflow['status'], string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
};

const OPEN = new Set<MirrorRun['status']>(['queued', 'running', 'waiting_user']);
export const isOpen = (run: MirrorRun) => OPEN.has(run.status);

/** The dot's tone: mint while acting or done, amber only while it waits for his click, red when it failed. */
export function tone(status: MirrorRun['status'] | null): string {
  if (status === 'waiting_user') return 'work-dot-hold';
  if (status === 'failed' || status === 'interrupted' || status === 'unknown_outcome') return 'work-dot-high';
  return '';
}

const pad = (n: number) => String(n).padStart(2, '0');
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const numberIn = (text: string, max: number) => (/^\d{1,2}$/.test(text) && Number(text) <= max ? Number(text) : null);
const dayOf = (text: string) => {
  const n = /^\d$/.test(text) ? Number(text) % 7 : DAY_NAMES[text.toLowerCase()];
  return n === undefined ? null : n;
};

/** A schedule in his words, e.g. "Every day at 07:30", as the extension's diagram says it. */
export function scheduleWords(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  const custom = `Schedule ${cron.trim()}`;
  if (parts.length !== 5) return custom;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  if (dayOfMonth !== '*' || month !== '*') return custom;
  const m = numberIn(minute, 59);
  const h = numberIn(hour, 23);
  if (m !== null && h !== null) {
    const time = `${pad(h)}:${pad(m)}`;
    if (dayOfWeek === '*') return `Every day at ${time}`;
    if (/^(1-5|mon-fri)$/i.test(dayOfWeek)) return `Weekdays at ${time}`;
    const days = dayOfWeek.split(',').map(dayOf);
    if (days.every(day => day !== null)) {
      return `${[...new Set(days as number[])]
        .sort()
        .map(day => WEEKDAYS[day])
        .join(', ')} at ${time}`;
    }
    return custom;
  }
  if (m !== null && hour === '*' && dayOfWeek === '*') return `Every hour at :${pad(m)}`;
  const every = /^\*\/(\d{1,2})$/.exec(minute);
  if (every && hour === '*' && dayOfWeek === '*') return `Every ${Number(every[1])} minutes`;
  return custom;
}

const EVENT_WORDS: Record<string, string> = {
  meeting_ended: 'When a meeting ends',
  inbox_item: 'When something reaches the inbox',
};

/** When a workflow runs, in a few words: its schedule, the pages that start it, the event, or by hand. */
export function triggerSummary(nodes: MirrorWorkflowNode[]): string {
  const parts: string[] = [];
  const pages = nodes.filter(node => node.type === 'trigger.tab').map(node => node.detail);
  for (const node of nodes) {
    if (node.type === 'trigger.schedule') parts.push(scheduleWords(node.detail));
    if (node.type === 'trigger.event') parts.push(EVENT_WORDS[node.detail] ?? 'When something happens');
  }
  if (pages.length === 1) parts.push(`When ${pages[0]} opens`);
  if (pages.length > 1) parts.push(`When one of ${pages.length} kinds of page opens`);
  return [...new Set(parts)].join(' · ') || 'By hand';
}

/** What kind of node it is, as the extension's diagram groups them. */
export function nodeGroup(type: string): 'Trigger' | 'Step' | 'Output' {
  if (type.startsWith('trigger.')) return 'Trigger';
  if (type.startsWith('out.')) return 'Output';
  return 'Step';
}

/** A node's second line: the schedule in words, or what it reaches or is told. */
export function nodeLine(node: MirrorWorkflowNode): string {
  if (node.type === 'trigger.schedule') {
    return `${scheduleWords(node.detail)}${node.timezone ? ` (${node.timezone})` : ''}`;
  }
  if (node.type === 'trigger.event') return EVENT_WORDS[node.detail] ?? node.detail;
  if (node.type === 'trigger.manual') return 'When you click Run now';
  return node.detail;
}

/** "in 5 min", "3 h ago": relative to now. */
export function relative(at: number, now: number): string {
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
  const seconds = Math.round((at - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(seconds, 'second');
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86_400), 'day');
}

/** The list's second line: how it starts, when it runs next, how it last ended. */
export function workflowLine(workflow: MirrorWorkflow, now: number): string {
  const parts = [triggerSummary(workflow.nodes)];
  if (workflow.nextRunAt !== null && workflow.status === 'active')
    parts.push(`next ${relative(workflow.nextRunAt, now)}`);
  if (workflow.lastRunStatus && workflow.lastRunAt !== null) {
    parts.push(`last: ${STATUS_WORDS[workflow.lastRunStatus]} ${relative(workflow.lastRunAt, now)}`);
  }
  return parts.join(' · ');
}

/** The browser's page order: ones with a draft or change to review first, then his workflows. */
export function sections(workflows: MirrorWorkflow[]): { review: MirrorWorkflow[]; yours: MirrorWorkflow[] } {
  const byName = [...workflows].sort((a, b) => a.name.localeCompare(b.name));
  return {
    review: byName.filter(workflow => workflow.hasDraft || workflow.status === 'draft'),
    yours: byName.filter(workflow => workflow.status !== 'draft'),
  };
}

/** His changes for a workflow still waiting for the browser. */
export const waiting = (pending: QueuedWorkflowsChange[], id: string) =>
  pending.filter(item => item.change.id === id).map(item => item.change);

/** Whether it reads as on, with a change he made here that the browser has not made yet. */
export function shownActive(workflow: MirrorWorkflow, pending: QueuedWorkflowsChange[]): boolean {
  const change = waiting(pending, workflow.id).find(item => item.kind === 'paused');
  if (change && change.kind === 'paused') return !change.paused;
  return workflow.status === 'active';
}

/** The steps of a run waiting for his click, by their label. */
export function waitingSteps(run: MirrorRun, nodes: MirrorWorkflowNode[]): string[] {
  return run.steps
    .filter(step => step.approval === 'pending' || step.status === 'waiting_user')
    .map(step => nodes.find(node => node.id === step.nodeId)?.label ?? step.nodeId);
}

/** Who started a run, in a word. */
export function startedBy(run: MirrorRun): string {
  if (run.trigger.type === 'manual') return run.trigger.detail === 'desktop' ? 'Run now in the app' : 'Run now';
  if (run.trigger.type === 'schedule') return 'On schedule';
  if (run.trigger.type === 'event') return 'On an event';
  if (run.trigger.type === 'tab') return 'A page opened';
  return run.trigger.type;
}

export function durationWords(run: MirrorRun): string | null {
  if (run.endedAt === null) return null;
  const seconds = Math.max(0, Math.round((run.endedAt - run.startedAt) / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.round(seconds / 60)} min`;
}

export const STALE_MS = 3 * 60_000;

/** Whether the picture is current; null when it is. */
export function freshness(reply: Pick<DesktopWorkflowsReply, 'receivedAt'>, now: number, what: string): string | null {
  if (reply.receivedAt === null) {
    return `Your ${what} are kept by Ava in your browser. Open your browser and they show up here.`;
  }
  if (now - reply.receivedAt < STALE_MS) return null;
  const minutes = Math.round((now - reply.receivedAt) / 60_000);
  const when = minutes < 90 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`;
  return `This is how it looked ${when}, when your browser was last open. What you change here is done once your browser opens.`;
}

/** The newest failure the browser told of, if it is recent. */
export function recentFailure(reply: Pick<DesktopWorkflowsReply, 'failed'>, now: number): string | null {
  const last = reply.failed[0];
  return last && now - last.at < 10 * 60_000 ? last.message : null;
}

export const PENDING = 'Waiting for the browser';
