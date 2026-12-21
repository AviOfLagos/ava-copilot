import type { AgentDmMessage, AgentDmThread } from '@protocol';

/**
 * The words of the Team section of the Inbox (#47): who wrote each message, how an agent is doing, and which of its
 * new messages go to the floor to be spoken. Plain code, tested without a window.
 */

/** Who a message is from, as its label shows it. */
export function fromLabel(message: Pick<AgentDmMessage, 'from'>, agentName: string): string {
  if (message.from === 'avi') return 'From you';
  if (message.from === 'ava') return 'From Ava';
  return `From ${agentName}`;
}

export function stateLabel(state: AgentDmThread['state']): string | null {
  if (state === 'working') return 'Answering…';
  if (state === 'waiting') return 'Waiting to answer';
  if (state === 'paused') return 'Paused';
  return null;
}

/** The thread's line in the list: its newest message, or what to do first. */
export function previewLine(thread: AgentDmThread, max = 90): string {
  const last = thread.last;
  if (!last) return `Write to ${thread.name}.`;
  const who = last.from === 'agent' ? '' : last.from === 'avi' ? 'You: ' : 'Ava: ';
  const line = last.text.replace(/\s+/g, ' ').trim();
  const words = `${who}${line}`;
  return words.length > max ? `${words.slice(0, max - 1)}…` : words;
}

export const teamUnread = (threads: readonly AgentDmThread[]) =>
  threads.reduce((sum, thread) => sum + thread.unread, 0);

/** What his reply box says, or why it cannot send. */
export function composerHint(thread: AgentDmThread): string {
  if (thread.state === 'paused') return `${thread.name} is paused. Turn it on in Agents to write to it.`;
  return `Write to ${thread.name}…`;
}

// The longest line spoken from a message; the whole is in the DM
const SPOKEN_MAX = 280;

export interface FloorSay {
  id: string;
  text: string;
  who: { id: string; name: string; avatar?: string };
  kind: 'answer' | 'update';
}

/**
 * The agents' new messages to speak, through the floor only (§1): its answer to his message is an answer, a report
 * from its schedule an update. `seen` is the newest message id per agent already handled; the first read only marks
 * what is there, so nothing old is spoken when the window opens. Returns what to say and the new marks.
 */
export function newAgentLines(
  threads: readonly AgentDmThread[],
  seen: ReadonlyMap<string, number> | null,
): { say: FloorSay[]; seen: Map<string, number> } {
  const next = new Map<string, number>();
  const say: FloorSay[] = [];
  for (const thread of threads) {
    const last = thread.last;
    const before = seen?.get(thread.agentId);
    next.set(thread.agentId, last?.id ?? before ?? 0);
    if (!seen || !last || last.from !== 'agent' || !last.unread) continue;
    if (before !== undefined && last.id <= before) continue;
    const words = last.text.replace(/\s+/g, ' ').trim();
    say.push({
      id: `dm:${last.id}`,
      text: `${thread.name}: ${words.length > SPOKEN_MAX ? `${words.slice(0, SPOKEN_MAX - 1)}…` : words}`,
      who: { id: `agent:${thread.agentId}`, name: thread.name, avatar: thread.avatar || undefined },
      kind: last.answering ? 'answer' : 'update',
    });
  }
  return { say, seen: next };
}
