import type { DesktopTodayReply } from '@protocol';

const HOUR = 60 * 60_000;

export interface DayInput {
  // Messages of every conversation in the day: the app's chats ("dc_…") and WhatsApp ("wa:…")
  messages: { conversation: string; role: string; at: number; tools: { name: string }[] }[];
  runs: { startedAt: number; status: string }[];
  meetings: { startedAt: number; endedAt: number | null }[];
  waiting: { approvals: number; tasks: number };
  dayStart: number;
  now: number;
}

/** Tools past the first few, as one "other" share. */
const TOOLS_SHOWN = 5;

/** Today in numbers, from what Ava Brain keeps (docs/desktop-parity.md). Pure, so it is tested without a database. */
export function summarizeDay(input: DayInput): Omit<DesktopTodayReply, 'ok' | 'model' | 'done'> {
  const { dayStart, now } = input;
  const hours = Array.from({ length: 24 }, () => ({ asks: 0, steps: 0, call: false }));
  const hourOf = (at: number) => Math.min(23, Math.max(0, Math.floor((at - dayStart) / HOUR)));
  const asks = { app: 0, whatsapp: 0 };
  let answers = 0;
  let steps = 0;
  const toolCounts = new Map<string, number>();
  for (const message of input.messages) {
    if (message.at < dayStart || message.at > now) continue;
    // His chats in the app ("dc_…") and on WhatsApp ("wa:…"); a task's own run ("job:…") is Ava's prompt, not his ask
    const his = message.conversation.startsWith('dc_') || message.conversation.startsWith('wa:');
    if (message.role === 'user') {
      if (!his) continue;
      if (message.conversation.startsWith('wa:')) asks.whatsapp += 1;
      else asks.app += 1;
      hours[hourOf(message.at)].asks += 1;
      continue;
    }
    // Steps count wherever Ava took them for him, her tasks included; answers only to him
    if (his) answers += 1;
    steps += message.tools.length;
    hours[hourOf(message.at)].steps += message.tools.length;
    for (const tool of message.tools) toolCounts.set(tool.name, (toolCounts.get(tool.name) ?? 0) + 1);
  }
  const sorted = [...toolCounts.entries()].sort((a, b) => b[1] - a[1]);
  const share = (count: number) => (steps ? count / steps : 0);
  const tools = sorted.slice(0, TOOLS_SHOWN).map(([name, count]) => ({ name, share: share(count) }));
  if (sorted.length > TOOLS_SHOWN) {
    tools.push({ name: 'other', share: share(sorted.slice(TOOLS_SHOWN).reduce((sum, [, count]) => sum + count, 0)) });
  }

  const runs = { done: 0, failed: 0, other: 0 };
  for (const run of input.runs) {
    if (run.startedAt < dayStart || run.startedAt > now) continue;
    if (run.status === 'done') runs.done += 1;
    else if (run.status === 'failed') runs.failed += 1;
    else runs.other += 1;
  }

  let calls = 0;
  let callMs = 0;
  for (const meeting of input.meetings) {
    const end = Math.min(meeting.endedAt ?? now, now);
    if (end < dayStart || meeting.startedAt > now) continue;
    calls += 1;
    const from = Math.max(meeting.startedAt, dayStart);
    callMs += Math.max(0, end - from);
    for (let hour = hourOf(from); hour <= hourOf(end); hour++) hours[hour].call = true;
  }

  return {
    hours,
    asks,
    answers,
    steps,
    tools,
    runs,
    calls,
    callMinutes: Math.round(callMs / 60_000),
    waiting: input.waiting,
  };
}
