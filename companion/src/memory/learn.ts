import { MEMORY_CATEGORIES } from '@protocol';
import type { ChatsStore } from '../chats/store';
import type { MemoryBook } from './book';
import type { FactCategory } from './facts';
import { comparable, FACTS_MAX, looksSecret } from './facts';

/**
 * Ava learns on her own, with his control (docs/desktop-knowledge-memory.md): once a chat in the Ava app has gone
 * quiet, one short model call reads only what HE said there since the last time and proposes at most a few lasting
 * facts. They wait as `proposed` in the Memory page; nothing is used until he keeps it. He can turn this off there.
 * Words Ava or a page said are never read for this, so nothing someone else wrote becomes a fact about him.
 */

export const LEARN_TICK_MS = 5 * 60_000;
// A chat is read once it has been quiet this long, and only while it is this recent
export const LEARN_QUIET_MS = 10 * 60_000;
export const LEARN_WINDOW_MS = 2 * 24 * 60 * 60_000;
export const LEARN_FACTS_MAX = 3;
const LEARN_CHARS_MAX = 12_000;
// Less than this of his own words: nothing to learn from
const LEARN_CHARS_MIN = 40;
const FACT_CHARS_MAX = 200;
export const LEARN_SETTING = 'memory-learn';
/** Where the learner keeps how far it read a chat; it goes when the chat is deleted. */
export const learnedKey = (chatId: string) => `memory-learned:${chatId}`;
const UPTO = learnedKey;
// What the learner proposed before (newest last): one no longer in memory was turned down, and is not proposed again
const PROPOSED_SETTING = 'memory-learn-proposed';
const PROPOSED_KEPT = 200;
// A chat whose call failed (offline, no credit) waits this long before it is tried again
const RETRY_MS = 60 * 60_000;

export const LEARN_SYSTEM = [
  'You read what Avi typed to his assistant Ava and pick out lasting facts worth remembering about him: his role,',
  'company, the people he works with and who they are, his preferences for how things are done, and his ongoing',
  'goals or projects. Leave out one-off requests, passing moods, anything about today only, and anything already',
  'known. Never keep passwords, codes, keys, card or account numbers, or health details.',
  `Answer with at most ${LEARN_FACTS_MAX} lines, each "category: fact", category one of: ${MEMORY_CATEGORIES.join(', ')}.`,
  'Write each fact as a short sentence about Avi in the third person. Answer NONE when there is nothing lasting.',
].join('\n');

export function learnPrompt(said: string[], known: string[]): string {
  const words = said.join('\n---\n').slice(-LEARN_CHARS_MAX);
  return [
    known.length
      ? `Already known or turned down (do not repeat):\n${known.map(fact => `- ${fact}`).join('\n')}`
      : 'Nothing is known yet.',
    `What Avi typed (his words only):\n${words}`,
  ].join('\n\n');
}

/** The model's lines as facts: known categories only, short, no secrets, at most LEARN_FACTS_MAX. */
export function parseLearned(answer: string): { text: string; category: FactCategory }[] {
  const out: { text: string; category: FactCategory }[] = [];
  for (const line of answer.split('\n')) {
    const match = /^\s*[-*]?\s*([a-z]+)\s*:\s*(.+?)\s*$/i.exec(line);
    if (!match) continue;
    const category = match[1].toLowerCase() as FactCategory;
    if (!(MEMORY_CATEGORIES as readonly string[]).includes(category)) continue;
    const text = match[2].replace(/^["']|["']$/g, '').trim();
    if (text.length < 4 || text.length > FACT_CHARS_MAX || looksSecret(text)) continue;
    out.push({ text, category });
    if (out.length >= LEARN_FACTS_MAX) break;
  }
  return out;
}

export interface ChatLearnerDeps {
  chats: Pick<ChatsStore, 'list' | 'messages'>;
  settings: { setting: (key: string) => string | null; setSetting: (key: string, value: string | null) => void };
  memory: Pick<MemoryBook, 'remember' | 'all'>;
  // False when no model is set: nothing is learned
  ready: () => boolean;
  generate: (system: string, user: string) => Promise<string>;
  now: () => number;
  warn?: (message: string) => void;
}

export class ChatLearner {
  private running = false;
  private readonly retryAt = new Map<string, number>();

  constructor(private readonly deps: ChatLearnerDeps) {}

  /** On unless he turned it off in the Memory page. */
  enabled(): boolean {
    return this.deps.settings.setting(LEARN_SETTING) !== 'off';
  }

  setEnabled(on: boolean): void {
    this.deps.settings.setSetting(LEARN_SETTING, on ? null : 'off');
  }

  /** Reads one quiet chat, if one waits. Returns how many facts were proposed. Never throws. */
  async tick(): Promise<number> {
    if (this.running || !this.enabled() || !this.deps.ready()) return 0;
    this.running = true;
    try {
      return await this.learnOne();
    } catch (error) {
      this.deps.warn?.(`Nothing learned from a chat: ${(error as Error).message}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async learnOne(): Promise<number> {
    const now = this.deps.now();
    const remembered = this.deps.memory.all();
    // Memory full: a guess would push out one he has not looked at yet
    if (remembered.length >= FACTS_MAX) return 0;
    for (const chat of this.deps.chats.list('', false)) {
      if (chat.updatedAt > now - LEARN_QUIET_MS || chat.updatedAt < now - LEARN_WINDOW_MS) continue;
      if ((this.retryAt.get(chat.id) ?? 0) > now) continue;
      const upto = Number(this.deps.settings.setting(UPTO(chat.id)) ?? 0);
      const messages = this.deps.chats.messages(chat.id);
      const last = messages.at(-1)?.id ?? 0;
      if (last <= upto) continue;
      const said = messages
        .filter(message => message.role === 'user' && !message.from && message.id > upto)
        .map(message => message.text);
      if (said.join('').trim().length < LEARN_CHARS_MIN) {
        this.deps.settings.setSetting(UPTO(chat.id), String(last));
        continue;
      }
      const present = new Set(remembered.map(fact => comparable(fact.text)));
      const before = this.proposedBefore();
      const declined = before.filter(text => !present.has(comparable(text)));
      let answer: string;
      try {
        answer = await this.deps.generate(
          LEARN_SYSTEM,
          learnPrompt(said, [...remembered.map(fact => fact.text), ...declined]),
        );
      } catch (error) {
        this.retryAt.set(chat.id, now + RETRY_MS);
        throw error;
      }
      this.deps.settings.setSetting(UPTO(chat.id), String(last));
      const skip = new Set([...present, ...declined.map(comparable)]);
      let proposed = 0;
      const added: string[] = [];
      for (const fact of parseLearned(answer)) {
        if (skip.has(comparable(fact.text))) continue;
        try {
          // Proposed, never active: he keeps it or not in the Memory page
          this.deps.memory.remember(fact.text, { tainted: true, category: fact.category, via: 'learned' });
          added.push(fact.text);
          proposed += 1;
        } catch {
          // Memory full, or words that look like a secret: left out
        }
      }
      if (added.length) {
        this.deps.settings.setSetting(PROPOSED_SETTING, JSON.stringify([...before, ...added].slice(-PROPOSED_KEPT)));
      }
      return proposed;
    }
    return 0;
  }

  private proposedBefore(): string[] {
    try {
      const parsed = JSON.parse(this.deps.settings.setting(PROPOSED_SETTING) ?? '[]') as unknown;
      return Array.isArray(parsed) ? parsed.filter((text): text is string => typeof text === 'string') : [];
    } catch {
      return [];
    }
  }
}
