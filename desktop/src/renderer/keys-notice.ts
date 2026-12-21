import type { KeysAsk } from '@protocol';
import type { MacNotice } from './views/notify';

/**
 * The alert for what an agent (Claude Code, Codex) asks him to do by hand (Ava Keys): who asks and what for, read
 * aloud when he is away, and its click opens Ava Keys where the steps and Done / I can't are. Pure: `told` holds the
 * asks already announced, so each is announced once.
 */
const short = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

export function keysNotice(ask: Pick<KeysAsk, 'id' | 'agent' | 'purpose'>): MacNotice {
  const agent = short(ask.agent, 40) || 'An agent';
  const purpose = short(ask.purpose, 120).replace(/[.?!]+$/, '');
  return {
    title: `${agent} needs you`,
    body: `${purpose}. Click to see the steps.`,
    tag: `keys-${ask.id}`,
    target: { view: 'keys', id: null },
    say: `${agent} needs you: ${purpose}. Click the alert on your screen to see the steps.`,
  };
}

/** The asks he has not been told about yet. With Ava Keys already on screen and in front, the card tells him. */
export function newKeysAsks<T extends Pick<KeysAsk, 'id'>>(
  asks: readonly T[],
  told: Set<string>,
  watching: boolean,
): T[] {
  const fresh = asks.filter(ask => !told.has(ask.id));
  for (const ask of fresh) told.add(ask.id);
  return watching ? [] : fresh;
}
