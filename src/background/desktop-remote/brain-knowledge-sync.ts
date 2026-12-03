import { BRAIN_OWN_KNOWLEDGE_TEXT_MAX } from '@src/shared/lib/protocol/companion';
import type { BrainOwnDoc, BrainOwnKnowledgeReply } from '@src/shared/lib/protocol/companion';

/**
 * The files and links he added in the Ava app, taken into the extension's own knowledge base on the paired tick
 * (docs/desktop-knowledge-memory.md, piece 3), so Ava in the browser answers from them too and keeps them when Ava
 * Brain is gone. Each one is a document with sourceId `brain:<key>`; those are never sent back to Ava Brain
 * (`isFromBrain`). A document is read again when its version changed, and dropped when Ava Brain no longer lists it
 * (only when the list was complete).
 */

export const BRAIN_KNOWLEDGE_SYNC_MS = 60_000;
export const BRAIN_SOURCE_PREFIX = 'brain:';

/** A knowledge item that came from Ava Brain: never sent back to it. */
export const isFromBrain = (item: { sourceId?: string | null }) =>
  typeof item.sourceId === 'string' && item.sourceId.startsWith(BRAIN_SOURCE_PREFIX);

export interface BrainKnowledgeSyncState {
  // What the extension holds of each document: its version when it was taken
  kept: Record<string, string>;
}

export const DEFAULT_BRAIN_KNOWLEDGE_SYNC: BrainKnowledgeSyncState = { kept: {} };

export interface BrainKnowledgeDoc extends BrainOwnDoc {
  text: string;
}

export interface BrainKnowledgeSyncDeps {
  getState: () => Promise<BrainKnowledgeSyncState>;
  setState: (state: BrainKnowledgeSyncState) => Promise<unknown>;
  fetch: (keys: string[]) => Promise<BrainOwnKnowledgeReply>;
  save: (doc: BrainKnowledgeDoc) => Promise<unknown>;
  remove: (key: string) => Promise<unknown>;
  // Of these documents, the ones no longer in the knowledge base (he deleted one, or wiped it): taken again
  missing: (keys: string[]) => Promise<Set<string>>;
  now: () => number;
  warn?: (message: string) => void;
}

export class BrainKnowledgeSync {
  private lastAt = 0;
  // More was left to take: the next tick goes on at once
  private again = false;
  private running: Promise<void> | null = null;

  constructor(private readonly deps: BrainKnowledgeSyncDeps) {}

  /** One round, at most every BRAIN_KNOWLEDGE_SYNC_MS (`force`: now). Throws when Ava Brain did not answer. */
  tick(force = false): Promise<void> {
    if (this.running) return this.running;
    if (!force && !this.again && this.deps.now() - this.lastAt < BRAIN_KNOWLEDGE_SYNC_MS) return Promise.resolve();
    this.lastAt = this.deps.now();
    this.again = false;
    this.running = this.round().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(): Promise<void> {
    const state = await this.deps.getState();
    const kept = { ...state.kept };
    const listed = await this.deps.fetch([]);
    const gone = await this.deps.missing(listed.docs.filter(doc => kept[doc.key] === doc.version).map(doc => doc.key));
    for (const key of gone) delete kept[key];
    const failed = new Set<string>();
    const stale = listed.docs.filter(doc => kept[doc.key] !== doc.version).slice(0, BRAIN_OWN_KNOWLEDGE_TEXT_MAX);
    if (stale.length) {
      const reply = await this.deps.fetch(stale.map(doc => doc.key));
      const texts = new Map(reply.texts.map(entry => [entry.key, entry.text]));
      for (const doc of stale) {
        const text = texts.get(doc.key);
        // Gone between the two calls: the next round sees it missing
        if (text === undefined) continue;
        try {
          if (text.trim()) await this.deps.save({ ...doc, text });
          else if (kept[doc.key] !== undefined) await this.deps.remove(doc.key);
          kept[doc.key] = doc.version;
        } catch (error) {
          // Tried again at the next version or the next tick; the others go on
          this.deps.warn?.(`A document from the Ava app was not kept: ${(error as Error).message}`);
          failed.add(doc.key);
        }
      }
      // More left to take (not counting ones that just failed): the next tick goes on at once
      this.again = listed.docs.some(doc => kept[doc.key] !== doc.version && !failed.has(doc.key));
    }
    if (listed.complete) {
      const listedKeys = new Set(listed.docs.map(doc => doc.key));
      for (const key of Object.keys(kept)) {
        if (listedKeys.has(key)) continue;
        await this.deps.remove(key);
        delete kept[key];
      }
    }
    await this.deps.setState({ kept });
  }
}
