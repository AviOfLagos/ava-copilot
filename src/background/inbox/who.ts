import type { InboxItem } from '@extension/storage';

/**
 * Who needs him and what he is asked to do, in plain words: the same answer for the on-screen alert and the spoken
 * line, so "an approval is waiting" always comes with who asks and where to click. Pure. Only the item's title (a
 * short label Ava wrote) is used, never its body.
 */
type Asked = Pick<InboxItem, 'source' | 'title' | 'approval' | 'agentId'>;

/** Who asks: the agent by name when it is known, a routine, else Ava. */
export function whoAsks(item: Pick<InboxItem, 'source' | 'agentId'>, agentName: string | null = null): string {
  const name = agentName?.trim();
  if (name) return name;
  if (item.agentId || item.source.startsWith('agent:')) return 'An agent';
  if (item.source.startsWith('workflow:')) return 'A routine';
  return 'Ava';
}

/** Whether the item stands for a chat that waits on him (a sign-in, a code, a stuck task), not a yes or no. */
export function waitsInChat(item: Pick<InboxItem, 'approval'>): boolean {
  return item.approval?.action === 'open_thread';
}

const TITLE_MAX = 160;
const short = (title: string) => title.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);

/** The on-screen alert: who needs him as its title, what to do as its message. */
export function approvalAlert(item: Asked, agentName: string | null = null): { title: string; message: string } {
  const who = whoAsks(item, agentName);
  if (waitsInChat(item)) {
    return { title: `${who} needs you in a chat`, message: `${short(item.title)}\nClick to open the chat and answer.` };
  }
  const choices = item.approval?.always ? 'Allow once, allow every time, or decline' : 'Approve or decline';
  return { title: `${who} needs your OK`, message: `${short(item.title)}\nClick to open it: ${choices}.` };
}

/** The spoken line: who, what, and where to click. `named` when a voice already says the agent's name first. */
export function approvalLine(item: Asked, agentName: string | null = null, named = false): string {
  const who = named ? 'I' : whoAsks(item, agentName);
  const verb = who === 'I' ? 'need' : 'needs';
  const title = short(item.title).replace(/[.?!]+$/, '');
  if (waitsInChat(item)) return `${who} ${verb} you in a chat: ${title}. Click the alert on your screen to open it.`;
  return `${who} ${verb} your OK: ${title}. Click the alert on your screen to answer.`;
}
