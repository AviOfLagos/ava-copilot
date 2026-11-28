import { DESKTOP_AGENTS_FRESH_MS } from '@protocol';
import type { DesktopAgent, DesktopAgentsView } from '@protocol';

/** The Agents screen's plain logic (#38): the team's shape and the words, kept apart from React so it is tested. */

export const STATE_TEXT: Record<DesktopAgent['state'], string> = {
  draft: 'Draft',
  paused: 'Paused',
  running: 'Working',
  waiting: 'Waits for you',
  idle: 'On',
};

export const STATE_TONE: Record<DesktopAgent['state'], 'hold' | 'ok' | 'muted' | 'live'> = {
  draft: 'muted',
  paused: 'muted',
  running: 'live',
  // Amber is only for what waits for his click
  waiting: 'hold',
  idle: 'ok',
};

export interface Handoff {
  from: string;
  to: string;
  topic: string;
}

export interface TeamShape {
  // Leads first, by workspace; then everyone else who owns an area; then those who own none
  leads: DesktopAgent[];
  owners: DesktopAgent[];
  others: DesktopAgent[];
  // Who passes work to whom: one agent posts a topic another listens for
  handoffs: Handoff[];
}

/** The team as a structure. Drafts are left out: they are not on the team until he keeps them. */
export function teamShape(agents: readonly DesktopAgent[]): TeamShape {
  const team = agents.filter(agent => agent.state !== 'draft');
  const leads = team.filter(agent => agent.lead);
  const owners = team.filter(agent => !agent.lead && agent.owns.length > 0);
  const others = team.filter(agent => !agent.lead && agent.owns.length === 0);
  const handoffs: Handoff[] = [];
  for (const from of team) {
    for (const topic of from.publishes) {
      for (const to of team) {
        if (to.id !== from.id && to.subscribes.includes(topic)) handoffs.push({ from: from.name, to: to.name, topic });
      }
    }
  }
  return { leads, owners, others, handoffs };
}

/** What waits for him, first: drafts to keep, changes to apply, runs that need him. */
export function waitingFirst(agents: readonly DesktopAgent[]): DesktopAgent[] {
  return agents.filter(agent => agent.waiting);
}

/** Whether the picture is too old to act on: the browser (where the agents live) is closed. */
export function stale(view: Pick<DesktopAgentsView, 'at'> | null, now: number): boolean {
  return !view || view.at === 0 || now - view.at > DESKTOP_AGENTS_FRESH_MS;
}

export function when(at: number, now: number): string {
  const minutes = Math.round((at - now) / 60_000);
  if (Math.abs(minutes) < 1) return 'now';
  const span =
    Math.abs(minutes) < 60
      ? `${Math.abs(minutes)} min`
      : Math.abs(minutes) < 48 * 60
        ? `${Math.round(Math.abs(minutes) / 60)} h`
        : `${Math.round(Math.abs(minutes) / 1440)} days`;
  return minutes > 0 ? `in ${span}` : `${span} ago`;
}

export const usd = (amount: number): string => `$${amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2)}`;

/** The sentence a draft's clash shows, in place, with the action that settles it. */
export function clashText(clash: NonNullable<DesktopAgent['clash']>): { text: string; action: string } {
  return {
    text: `${clash.owner} already owns “${clash.area}”. Two agents cannot own the same area.`,
    action: `Leave “${clash.area}” to ${clash.owner}`,
  };
}

/** The words sent to Ava for "create from words": she drafts it, and it shows here to keep or discard. */
export function describeRequest(words: string): string {
  return `Draft a new agent for me (don't switch it on; I'll keep or discard it on the Agents screen): ${words.trim()}`;
}
