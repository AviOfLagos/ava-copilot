import type { AvaStore, MemoryNote } from '../assistant/store';
import type { SettingsStore } from '../settings/store';
import { fail } from '../errors';
import { FACTS_MAX, addFact, factsOf, findFacts, looksSecret, memoryPromptBlock, updateFact } from './facts';
import type { Fact, FactCategory } from './facts';

/**
 * What Ava remembers about him, in Ava Brain (docs/desktop-knowledge-memory.md): one memory with the extension's, the
 * `about-you` record the settings sync carries both ways. Ava's `remember` here adds a fact there, so the browser's
 * Ava knows it too, and the facts he keeps in the browser are in this chat's prompt.
 *
 * Until the extension has sent the record once, Ava Brain never makes one (the extension's own facts would lose to
 * it on the first sync): a note is kept on the side, as before, and folded into the record when it comes. A note kept
 * in a turn that read pages or messages comes in proposed, waiting for his OK.
 */

const RECORD = 'about-you';

/** One thing Ava remembers, as recall and the window list it. Notes kept before the record came have `note-<n>` ids. */
export interface Remembered {
  id: string;
  text: string;
  category: FactCategory | null;
  workspaceId: string | null;
  // proposed: waits for his OK, and is not used until then
  status: 'active' | 'proposed';
  at: number;
}

export type RememberResult = { kept: 'fact'; fact: Fact } | { kept: 'note'; note: MemoryNote };

const NOTE_ID = /^note-(\d+)$/;

export class MemoryBook {
  constructor(
    private readonly deps: {
      settings: SettingsStore;
      notes: Pick<AvaStore, 'remember' | 'recall' | 'forget'>;
      workspaceNames?: () => Record<string, string>;
      newId?: () => string;
      now: () => number;
    },
  ) {}

  /** Whether the shared memory is here (the extension sent it once). */
  shared(): boolean {
    return this.deps.settings.get(RECORD) !== null;
  }

  /**
   * Keeps something about him. Said in a clean turn: used from now on. In a turn that read pages or messages (the
   * words may not be his): proposed, until he keeps it in the Memory page.
   */
  remember(
    text: string,
    opts: { tainted: boolean; category?: FactCategory; workspaceId?: string | null; via: string; typed?: boolean },
  ): RememberResult {
    if (looksSecret(text)) fail('invalid', 'Ava does not keep keys, passwords or codes in her memory.');
    this.foldNotes();
    const record = this.deps.settings.get(RECORD);
    if (!record) return { kept: 'note', note: this.deps.notes.remember(text, this.deps.now(), opts.tainted) };
    const now = this.deps.now();
    const current = factsOf(record.value);
    if (opts.tainted && current.length >= FACTS_MAX && !current.some(fact => fact.status === 'proposed')) {
      // A guess never pushes out what he kept, and is not said to be kept when it was not
      fail('invalid', 'Ava’s memory is full: nothing was kept. He can delete old things in the Memory page.');
    }
    const added = addFact(
      current,
      {
        text,
        category: opts.category,
        workspaceId: opts.workspaceId ?? null,
        // Typed in the Memory page, as one added in the extension's Settings
        source: opts.typed ? 'settings' : 'said',
        status: opts.tainted ? 'proposed' : 'active',
        via: opts.via,
      },
      now,
      this.factId(),
    );
    if (!added) return { kept: 'note', note: this.deps.notes.remember(text, now, opts.tainted) };
    this.deps.settings.change(RECORD, { facts: added.facts }, record.updatedAt, now);
    return { kept: 'fact', fact: added.fact };
  }

  /**
   * His change in the Memory page: new words, a category, a workspace (null: everywhere), or his OK on a proposed one
   * (status 'active'). False when it is gone or the words are empty.
   */
  change(
    id: string,
    changes: { text?: string; category?: FactCategory; workspaceId?: string | null; status?: 'active' },
  ): boolean {
    if (changes.text && looksSecret(changes.text))
      fail('invalid', 'Ava does not keep keys, passwords or codes in her memory.');
    this.foldNotes();
    const record = this.deps.settings.get(RECORD);
    if (!record) return false;
    const now = this.deps.now();
    const facts = updateFact(factsOf(record.value), id, changes, now);
    if (!facts) return false;
    this.deps.settings.change(RECORD, { facts }, record.updatedAt, now);
    return true;
  }

  /** What matches the query (every fact, both kinds, notes on the side too), the best first. */
  recall(query: string, limit = 10): Remembered[] {
    this.foldNotes();
    const record = this.deps.settings.get(RECORD);
    const facts = record ? findFacts(factsOf(record.value), query, limit).map(toRemembered) : [];
    const notes = this.deps.notes.recall(query, limit).map(noteRemembered);
    return [...facts, ...notes].slice(0, limit);
  }

  /** Every fact and side note, the newest first (the window's list). */
  all(): Remembered[] {
    this.foldNotes();
    const record = this.deps.settings.get(RECORD);
    const facts = record ? factsOf(record.value).map(toRemembered) : [];
    const notes = this.deps.notes.recall('', 500).map(noteRemembered);
    return [...facts, ...notes].sort((a, b) => b.at - a.at);
  }

  /** Forgets one thing by its id from recall. False when it was already gone. */
  forget(id: string): boolean {
    this.foldNotes();
    const note = NOTE_ID.exec(id);
    if (note) return this.deps.notes.forget(Number(note[1]));
    const record = this.deps.settings.get(RECORD);
    if (!record) return false;
    const facts = factsOf(record.value);
    if (!facts.some(fact => fact.id === id)) return false;
    this.deps.settings.change(
      RECORD,
      { facts: facts.filter(fact => fact.id !== id) },
      record.updatedAt,
      this.deps.now(),
    );
    return true;
  }

  /** His memory as a block of the chat's system prompt; empty when there is none yet. */
  prompt(): string {
    this.foldNotes();
    const record = this.deps.settings.get(RECORD);
    return memoryPromptBlock(record?.value ?? null, this.deps.workspaceNames?.() ?? {});
  }

  /**
   * Once the record is here, the side notes go into it as facts (a tainted one proposed) and leave the side list.
   * Returns how many were folded in. Safe to call often: with no notes or no record it does nothing.
   */
  foldNotes(): number {
    const record = this.deps.settings.get(RECORD);
    if (!record) return 0;
    // A note that looks like a key stays on the side; only as many as there is room for go in
    const notes = this.deps.notes.recall('', 500).filter(note => !looksSecret(note.text));
    if (!notes.length) return 0;
    let facts = factsOf(record.value);
    const moved: number[] = [];
    // Oldest first, so the newest note is the newest fact
    for (const note of [...notes].reverse()) {
      if (facts.length >= FACTS_MAX) break;
      const added = addFact(
        facts,
        { text: note.text, source: 'said', status: note.tainted ? 'proposed' : 'active', via: 'ava-brain' },
        note.at,
        this.factId(),
      );
      if (added) facts = added.facts;
      moved.push(note.id);
    }
    if (!moved.length) return 0;
    this.deps.settings.change(RECORD, { facts }, record.updatedAt, this.deps.now());
    for (const id of moved) this.deps.notes.forget(id);
    return moved.length;
  }

  private factId(): string {
    return `fact-${this.deps.newId ? this.deps.newId() : crypto.randomUUID()}`;
  }
}

const toRemembered = (fact: Fact): Remembered => ({
  id: fact.id,
  text: fact.text,
  category: fact.category,
  workspaceId: fact.workspaceId,
  status: fact.status,
  at: fact.updatedAt,
});

const noteRemembered = (note: MemoryNote): Remembered => ({
  id: `note-${note.id}`,
  text: note.text,
  category: null,
  workspaceId: null,
  status: note.tainted ? 'proposed' : 'active',
  at: note.at,
});
