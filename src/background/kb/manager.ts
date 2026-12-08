import { t } from '@extension/i18n';
import { kbItemId, kbSettingsStore, kbStore, meetingStore, threadStore } from '@extension/storage';
import type {
  KbExport,
  KbSettingsConfig,
  AmbientSession,
  AmbientUtterance,
  KbStore,
  KnowledgeChunk,
  KnowledgeItem,
  KnowledgeSourceType,
  MeetingStore,
  ThreadStore,
  WorkspaceSetBy,
} from '@extension/storage';
import { generatePlainText } from '../llm/generate';
import { systemMessage, userMessage } from '../llm/messages';
import type { ChatModel } from '../llm/types';
import { createLogger } from '../log';
import { isOverDailyBudget } from '../usage/budget';
import { resolveModels } from '../threads/factory';
import { readPageText } from '../reader/probes';
import { ANSWER_INSTRUCTIONS, citationsIn, questionPrompt } from './answer';
import type { KbAnswer } from './answer';
import { chunkAmbient, chunkMeeting, chunkNote, chunkPage, chunkThread, hashText } from './chunker';
import type { DraftChunk } from './chunker';
import { createEmbedder } from './embedder';
import type { Embedder } from './embedder';
import { canSee, itemIdFor } from './scope';
import type { MemoryScope } from './scope';
import { KbIndex } from './search';
import type { SearchHit } from './search';

const logger = createLogger('KnowledgeBase');

// Usage of the knowledge base (embeddings and answers) is counted under this session
export const KB_SESSION = 'knowledge-base';
// Chunks embedded per pass
const EMBED_PASS = 100;
// The most characters of a page that are saved
const MAX_PAGE_CHARS = 200_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Query parameters that only track where a click came from: the page is the same without them
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/i;

/**
 * A page's address without tracking parameters, a trailing slash or a #fragment that only points inside the page,
 * so one page has one id. A fragment that is a route (`#inbox/<id>`, `#/settings`, `#!/x`) names the page: kept.
 */
export function sameDocumentUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const fragment = parsed.hash.slice(1);
    if (!/^[/!]|\//.test(fragment)) parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) if (TRACKING.test(key)) parsed.searchParams.delete(key);
    const text = parsed.toString();
    return parsed.pathname !== '/' && text.endsWith('/') ? text.slice(0, -1) : text;
  } catch {
    return url;
  }
}

/** Text compared for sameness: case, spacing and punctuation do not count. */
export const comparableText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// A change to the knowledge base: one item put or removed, all of it wiped, or many changed at once
export type KbChange = { type: 'put' | 'remove'; itemId: string } | { type: 'wipe' } | { type: 'sync' };

export interface KbDeps {
  store: KbStore;
  threads: ThreadStore;
  meetings: MeetingStore;
  embedder: (settings: KbSettingsConfig) => Promise<Embedder | null>;
  answerModel: () => Promise<ChatModel>;
  overCap: () => Promise<boolean>;
  readTab: (tabId: number) => Promise<{ title: string; url: string; text: string }>;
}

async function overDailyCap(): Promise<boolean> {
  // The cost cap, and the token cap when models with no known price are in use
  return isOverDailyBudget();
}

/** Reads the text a tab shows, the same way the agent's read_page_text does. */
async function readTab(tabId: number): Promise<{ title: string; url: string; text: string }> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !/^https?:|^file:/.test(tab.url)) {
    throw new Error(t('kb_pageUnreadable'));
  }
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: readPageText,
    args: [{ offset: 0, max: MAX_PAGE_CHARS }],
  });
  const text = (result?.result as { text?: string } | undefined)?.text ?? '';
  return { title: tab.title || tab.url, url: tab.url, text };
}

const defaultDeps: KbDeps = {
  store: kbStore,
  threads: threadStore,
  meetings: meetingStore,
  embedder: settings => createEmbedder(settings, KB_SESSION),
  answerModel: async () => (await resolveModels(null, { sessionId: KB_SESSION, notify: () => {} })).planner,
  overCap: overDailyCap,
  readTab,
};

/**
 * The knowledge base: past chats, meeting notes and transcripts, and saved pages, searched by
 * meaning and by keyword, answering with citations. All writes go through one queue, so indexing a
 * chat while a page is saved never interleaves.
 */
export class KnowledgeBase {
  private readonly deps: KbDeps;
  private index: KbIndex | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private embedding: Promise<number> | null = null;
  private readonly listeners = new Set<(change: KbChange) => void>();

  constructor(deps: Partial<KbDeps> = {}) {
    this.deps = { ...defaultDeps, ...deps };
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  private changed(change?: KbChange): void {
    this.index = null;
    if (change) for (const listener of this.listeners) listener(change);
  }

  /** Hears every item added, changed or removed, e.g. to keep the knowledge graph in step. */
  onChange(listener: (change: KbChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Stores a source's chunks. A chunk whose text did not change keeps its embedding, so indexing a
   * long chat again only embeds the new turns.
   */
  private async write(
    fields: Pick<
      KnowledgeItem,
      | 'sourceType'
      | 'sourceId'
      | 'title'
      | 'url'
      | 'sourceDate'
      | 'sourceUpdatedAt'
      | 'workspaceId'
      | 'agentId'
      | 'origin'
      | 'scope'
    >,
    drafts: DraftChunk[],
  ): Promise<KnowledgeItem | null> {
    const id = itemIdFor(fields);
    if (drafts.length === 0) {
      await this.deps.store.remove(id);
      this.changed({ type: 'remove', itemId: id });
      return null;
    }
    const previous = await this.deps.store.item(id);
    const old = new Map((await this.deps.store.chunks(id)).map(chunk => [chunk.hash, chunk]));
    const now = Date.now();
    const chunks: KnowledgeChunk[] = drafts.map((draft, index) => {
      const hash = hashText(draft.text);
      const kept = old.get(hash);
      return {
        id: `${id}#${index}`,
        itemId: id,
        index,
        text: draft.text,
        label: draft.label,
        anchor: draft.anchor,
        hash,
        vector: kept?.vector ?? null,
        embedModel: kept?.embedModel ?? null,
      };
    });
    // An explicit scope wins; else the item keeps the one it had under the same owner; else an agent's own
    // work is private to it, and the user's has none (every agent reads it)
    const scope =
      fields.scope ??
      (previous && (previous.agentId ?? null) === (fields.agentId ?? null)
        ? previous.scope
        : fields.agentId
          ? 'private'
          : undefined);
    // A saved page or note placed again keeps the workspace Avi gave it (docs/pm-desk.md, Part 3); what follows a chat
    // or meeting takes its source's
    const follows = fields.sourceType === 'thread' || fields.sourceType === 'meeting';
    const placed = !follows && previous?.workspaceSetBy ? previous : null;
    const item: KnowledgeItem = {
      ...fields,
      ...(placed
        ? {
            workspaceSetBy: placed.workspaceSetBy,
            ...(placed.workspaceSetBy === 'avi' ? { workspaceId: placed.workspaceId } : {}),
          }
        : {}),
      id,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      chunkCount: chunks.length,
      unembedded: 0,
    };
    if (scope) item.scope = scope;
    else delete item.scope;
    await this.deps.store.put(item, chunks);
    this.changed({ type: 'put', itemId: item.id });
    return item;
  }

  /** Adds or refreshes a chat. Meeting threads are skipped: their meeting is indexed instead. */
  indexThread(threadId: string, force = false): Promise<KnowledgeItem | null> {
    return this.serial(async () => {
      const settings = await kbSettingsStore.getSettings();
      const thread = await this.deps.threads.db.threads.get(threadId);
      if (!thread) {
        await this.deps.store.remove(kbItemId('thread', threadId));
        this.changed({ type: 'remove', itemId: kbItemId('thread', threadId) });
        return null;
      }
      if ((!settings.indexChats && !force) || thread.meetingId) {
        return null;
      }
      const messages = await this.deps.threads.messages(threadId);
      return this.write(
        {
          sourceType: 'thread',
          sourceId: threadId,
          title: thread.title || t('threads_untitled'),
          url: '',
          sourceDate: thread.createdAt,
          sourceUpdatedAt: thread.updatedAt,
          workspaceId: thread.workspaceId ?? null,
          // Chats from an agent's runs are filed under that agent
          agentId: thread.agentId ?? null,
        },
        chunkThread(threadId, messages),
      );
    });
  }

  /** Adds or refreshes a finished meeting: its note and its transcript. */
  indexMeeting(meetingId: string, force = false): Promise<KnowledgeItem | null> {
    return this.serial(async () => {
      const settings = await kbSettingsStore.getSettings();
      const meeting = await this.deps.meetings.get(meetingId);
      if (!meeting || meeting.status !== 'done' || (!settings.indexMeetings && !force)) {
        return null;
      }
      const segments = await this.deps.meetings.segments(meetingId);
      return this.write(
        {
          sourceType: 'meeting',
          sourceId: meetingId,
          title: meeting.note?.title || meeting.title || t('meeting_untitled'),
          url: meeting.url,
          sourceDate: meeting.startedAt,
          sourceUpdatedAt: meeting.endedAt ?? meeting.startedAt,
          workspaceId: meeting.workspaceId ?? null,
        },
        chunkMeeting(meeting, segments),
      );
    });
  }

  /**
   * Adds or refreshes an ambient session (what Ava heard while only listening). Only called while the user lets
   * the cloud model use what Ava hears (src/background/ambient): items here are embedded and read like any other.
   */
  indexAmbient(
    session: Pick<AmbientSession, 'id' | 'startedAt' | 'endedAt' | 'workspaceId'>,
    utterances: Pick<AmbientUtterance, 'startedAt' | 'speaker' | 'text'>[],
  ): Promise<KnowledgeItem | null> {
    return this.serial(() =>
      this.write(
        {
          sourceType: 'ambient',
          sourceId: session.id,
          title: t('ambient_kb_title', [
            new Date(session.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
          ]),
          url: '',
          sourceDate: session.startedAt,
          sourceUpdatedAt: session.endedAt,
          workspaceId: session.workspaceId ?? null,
        },
        chunkAmbient(session.id, utterances),
      ),
    );
  }

  /** Saves the page a tab shows. An agent's save is private to it unless `scope` says 'team'. */
  async savePage(
    tabId: number,
    workspaceId: string | null = null,
    agentId: string | null = null,
    scope?: KnowledgeItem['scope'],
  ): Promise<KnowledgeItem> {
    const page = await this.deps.readTab(tabId);
    if (!page.text.trim()) {
      throw new Error(t('kb_pageEmpty'));
    }
    const item = await this.serial(async () => {
      const now = Date.now();
      // A page saved before addresses were tidied is under its raw address: the new save replaces it
      const sourceId = sameDocumentUrl(page.url);
      if (sourceId !== page.url) {
        const oldId = itemIdFor({ sourceType: 'page', sourceId: page.url, agentId });
        if (oldId !== itemIdFor({ sourceType: 'page', sourceId, agentId }) && (await this.deps.store.item(oldId))) {
          await this.deps.store.remove(oldId);
          this.changed({ type: 'remove', itemId: oldId });
        }
      }
      return this.write(
        {
          sourceType: 'page',
          // The same page saved again replaces the first, whatever tracking bits its address carried
          sourceId,
          title: page.title,
          url: page.url,
          sourceDate: now,
          sourceUpdatedAt: now,
          workspaceId,
          agentId,
          scope,
        },
        chunkPage(page.url, page.text),
      );
    });
    void this.embedPending();
    return item!;
  }

  /**
   * Keeps or refreshes a document read somewhere other than a tab's page, under its own source id (e.g.
   * `drive:<fileId>` for a Google Drive file), with the link that opens it. Saving it again replaces it.
   */
  async saveDocument(doc: {
    sourceId: string;
    title: string;
    url: string;
    text: string;
    workspaceId: string | null;
    agentId?: string | null;
    scope?: KnowledgeItem['scope'];
  }): Promise<KnowledgeItem> {
    const text = doc.text.trim().slice(0, MAX_PAGE_CHARS);
    if (!text) throw new Error(t('kb_pageEmpty'));
    const item = await this.serial(async () => {
      const now = Date.now();
      return this.write(
        {
          sourceType: 'page',
          sourceId: doc.sourceId,
          title: doc.title,
          url: doc.url,
          sourceDate: now,
          sourceUpdatedAt: now,
          workspaceId: doc.workspaceId,
          agentId: doc.agentId ?? null,
          scope: doc.scope,
        },
        chunkPage(doc.url, text),
      );
    });
    void this.embedPending();
    return item!;
  }

  /**
   * Keeps something the user asked to remember: a fact, a decision, text from a page. `owner` files it under
   * an agent (private to it unless its scope is 'team'); without one it is the user's own.
   */
  async saveNote(
    text: string,
    title?: string,
    workspaceId: string | null = null,
    owner: { agentId?: string | null; scope?: KnowledgeItem['scope'] } = {},
  ): Promise<KnowledgeItem> {
    const body = text.trim();
    if (!body) throw new Error(t('kb_noteEmpty'));
    const item = await this.serial(async () => {
      const now = Date.now();
      // The same note kept twice is one note: saving it again only says it is still true
      const same = await this.sameNote(body, workspaceId, owner.agentId ?? null);
      if (same) {
        const refreshed = { ...same, updatedAt: now, checkedAt: now };
        await this.deps.store.db.kbItems.update(same.id, { updatedAt: now, checkedAt: now });
        this.changed({ type: 'put', itemId: same.id });
        return refreshed;
      }
      const sourceId = crypto.randomUUID();
      return this.write(
        {
          sourceType: 'note',
          sourceId,
          title: title?.trim() || body.split('\n')[0].slice(0, 60),
          url: '',
          sourceDate: now,
          sourceUpdatedAt: now,
          workspaceId,
          agentId: owner.agentId ?? null,
          scope: owner.scope,
        },
        chunkNote(kbItemId('note', sourceId), body),
      );
    });
    void this.embedPending();
    return item!;
  }

  /** Keeps or refreshes the user's own notes from their Obsidian vault, by path. */
  async saveVaultNotes(
    notes: { path: string; title: string; text: string; workspaceId: string | null; modified: number }[],
  ): Promise<number> {
    let saved = 0;
    for (const note of notes) {
      const sourceId = `vault:${note.path}`;
      await this.serial(() =>
        this.write(
          {
            sourceType: 'note',
            sourceId,
            title: note.title,
            url: '',
            sourceDate: note.modified,
            sourceUpdatedAt: note.modified,
            workspaceId: note.workspaceId,
          },
          chunkNote(kbItemId('note', sourceId), note.text),
        ),
      );
      saved++;
    }
    void this.embedPending();
    return saved;
  }

  /**
   * Keeps or refreshes conversations brought in from other AI tools (`src/background/history`), already
   * redacted and routed. Returns the items written.
   */
  async saveSessions(
    sessions: {
      sourceId: string;
      title: string;
      sourceDate: number;
      sourceUpdatedAt: number;
      workspaceId: string | null;
      origin: NonNullable<KnowledgeItem['origin']>;
      chunks: DraftChunk[];
    }[],
  ): Promise<KnowledgeItem[]> {
    const saved: KnowledgeItem[] = [];
    for (const session of sessions) {
      const { chunks, ...fields } = session;
      const item = await this.serial(() =>
        this.write({ ...fields, sourceType: 'ai-session', url: '', agentId: null }, chunks),
      );
      if (item) saved.push(item);
    }
    void this.embedPending();
    return saved;
  }

  /**
   * Moves items to another workspace (or none), e.g. when the user maps an imported project folder. `setBy` records who
   * placed them (docs/pm-desk.md, Part 3): Avi's own click by default; `null` for an item that follows its chat or
   * meeting and so has no placement of its own.
   */
  setWorkspace(
    itemIds: string[],
    workspaceId: string | null,
    setBy: WorkspaceSetBy | null = 'avi',
    // When given, an item that is not still where it was and placed by whom it was read is left alone (checked here, in
    // the same step as the write, so a rule never overwrites the user's own placing made a moment before)
    unchanged?: { workspaceId: string | null; setBy: WorkspaceSetBy | null },
  ): Promise<number> {
    return this.serial(async () => {
      const now = Date.now();
      let moved = 0;
      for (const id of itemIds) {
        const item = await this.deps.store.item(id);
        if (!item) continue;
        if (
          unchanged &&
          ((item.workspaceId ?? null) !== unchanged.workspaceId || (item.workspaceSetBy ?? null) !== unchanged.setBy)
        ) {
          continue;
        }
        if ((item.workspaceId ?? null) === workspaceId && (item.workspaceSetBy ?? null) === setBy) continue;
        await this.deps.store.db.kbItems.update(id, {
          workspaceId,
          workspaceSetBy: setBy ?? undefined,
          updatedAt: now,
        });
        this.changed({ type: 'put', itemId: id });
        moved++;
      }
      return moved;
    });
  }

  /** A note already kept with the same words, in the same workspace and for the same owner. */
  private async sameNote(body: string, workspaceId: string | null, agentId: string | null) {
    // Compared as the chunks it would be stored as, so a long note's overlapping parts compare too
    const pieces = chunkNote('', body);
    const wanted = comparableText(pieces.map(piece => piece.text).join(' '));
    for (const item of await this.deps.store.items()) {
      if (item.sourceType !== 'note' || item.chunkCount !== pieces.length) continue;
      if ((item.workspaceId ?? null) !== workspaceId || (item.agentId ?? null) !== agentId) continue;
      const text = (await this.deps.store.chunks(item.id)).map(chunk => chunk.text).join(' ');
      if (comparableText(text) === wanted) return item;
    }
    return undefined;
  }

  /** The user said a saved page or note is still true: it is not asked about again for a while. */
  markChecked(itemId: string, now = Date.now()): Promise<boolean> {
    return this.serial(async () => {
      const item = await this.deps.store.item(itemId);
      if (!item) return false;
      await this.deps.store.db.kbItems.update(itemId, { checkedAt: now });
      this.changed({ type: 'put', itemId });
      return true;
    });
  }

  /**
   * Moves an item between an agent's private memory and the team's, by the user's click or an agent sharing
   * its own. Only an agent's item can be private: the user's own items are every agent's already. Returns
   * whether it changed.
   */
  setScope(itemId: string, scope: 'private' | 'team'): Promise<boolean> {
    return this.serial(async () => {
      const item = await this.deps.store.item(itemId);
      if (!item || (scope === 'private' && !item.agentId)) return false;
      if ((item.scope ?? (item.agentId ? 'private' : undefined)) === scope) return false;
      await this.deps.store.db.kbItems.update(itemId, { scope, updatedAt: Date.now() });
      this.changed({ type: 'put', itemId });
      return true;
    });
  }

  /** Every item the caller may see, newest first. */
  async items(scope: MemoryScope): Promise<KnowledgeItem[]> {
    return (await this.deps.store.items()).filter(item => canSee(scope, item));
  }

  /** One item by id, only when the caller may see it: a crafted id never reveals another agent's memory. */
  async item(itemId: string, scope: MemoryScope): Promise<KnowledgeItem | undefined> {
    const item = await this.deps.store.item(itemId);
    return item && canSee(scope, item) ? item : undefined;
  }

  /** Lets go of vault notes the user deleted or moved. */
  async removeVaultNotes(paths: string[]): Promise<void> {
    for (const path of paths) await this.remove(kbItemId('note', `vault:${path}`));
  }

  remove(itemId: string): Promise<void> {
    return this.serial(async () => {
      await this.deps.store.remove(itemId);
      this.changed({ type: 'remove', itemId });
    });
  }

  /** Removes a source's item, e.g. when its chat is deleted. */
  forget(sourceType: KnowledgeSourceType, sourceId: string): Promise<void> {
    return this.remove(kbItemId(sourceType, sourceId));
  }

  wipe(): Promise<void> {
    return this.serial(async () => {
      await this.deps.store.wipe();
      this.changed({ type: 'wipe' });
    });
  }

  exportAll(): Promise<KbExport> {
    return this.deps.store.exportAll();
  }

  async importAll(data: KbExport): Promise<number> {
    const count = await this.serial(async () => {
      const added = await this.deps.store.importAll(data);
      this.changed({ type: 'sync' });
      return added;
    });
    void this.embedPending();
    return count;
  }

  /** Drops items older than the retention setting. */
  async applyRetention(now = Date.now()): Promise<number> {
    const { retentionDays } = await kbSettingsStore.getSettings();
    if (retentionDays <= 0) return 0;
    return this.serial(async () => {
      const removed = await this.deps.store.removeOlderThan(now - retentionDays * DAY_MS);
      if (removed > 0) this.changed({ type: 'sync' });
      return removed;
    });
  }

  /**
   * Brings the knowledge base up to date: applies retention, indexes chats and meetings that
   * changed since they were last indexed, and embeds whatever is still missing an embedding.
   */
  async sweep(): Promise<void> {
    const settings = await kbSettingsStore.getSettings();
    await this.applyRetention();
    const cutoff = settings.retentionDays > 0 ? Date.now() - settings.retentionDays * DAY_MS : 0;
    const indexed = new Map((await this.deps.store.items()).map(item => [item.id, item]));

    if (settings.indexChats) {
      for (const thread of await this.deps.threads.db.threads.toArray()) {
        const item = indexed.get(kbItemId('thread', thread.id));
        const settled = thread.status === 'idle' || thread.status === 'error';
        if (
          settled &&
          !thread.meetingId &&
          thread.createdAt >= cutoff &&
          (!item || item.sourceUpdatedAt < thread.updatedAt)
        ) {
          await this.indexThread(thread.id);
        }
      }
    }
    if (settings.indexMeetings) {
      for (const meeting of await this.deps.meetings.db.meetings.where('status').equals('done').toArray()) {
        if (!indexed.has(kbItemId('meeting', meeting.id)) && meeting.startedAt >= cutoff) {
          await this.indexMeeting(meeting.id);
        }
      }
    }
    await this.embedPending();
  }

  /** Runs a sweep a little later, once, however many times it is asked for meanwhile. */
  scheduleSweep(delayMs = 3000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.sweep().catch(error => logger.error('Knowledge base sweep failed', error));
    }, delayMs);
  }

  /** Embeds chunks that have no embedding yet. Failures leave them for the next sweep. */
  embedPending(): Promise<number> {
    // One pass at a time, so no chunk is paid for twice
    this.embedding ??= this.embedAll().finally(() => {
      this.embedding = null;
    });
    return this.embedding;
  }

  private async embedAll(): Promise<number> {
    const settings = await kbSettingsStore.getSettings();
    const embedder = await this.deps.embedder(settings);
    if (!embedder) return 0;
    let done = 0;
    for (;;) {
      if (await this.deps.overCap()) break;
      const pending = await this.deps.store.needingEmbedding(embedder.model, EMBED_PASS);
      if (pending.length === 0) break;
      try {
        const titles = await Promise.all(
          pending.map(async chunk => (await this.deps.store.item(chunk.itemId))?.title ?? ''),
        );
        const vectors = await embedder.embed(
          pending.map(chunk => chunk.text),
          'document',
          titles,
        );
        if (vectors.length !== pending.length) {
          throw new Error(`Expected ${pending.length} embeddings, got ${vectors.length}`);
        }
        await this.serial(async () => {
          await this.deps.store.setVectors(
            pending.map((chunk, index) => ({ id: chunk.id, vector: vectors[index], embedModel: embedder.model })),
          );
          this.changed();
        });
        done += pending.length;
      } catch (error) {
        logger.error('Embedding failed', error);
        break;
      }
    }
    return done;
  }

  private async loadIndex(): Promise<KbIndex> {
    if (!this.index) {
      this.index = new KbIndex(await this.deps.store.items(), await this.deps.store.chunks());
    }
    return this.index;
  }

  /**
   * The passages that best match a query, by meaning when embeddings are available and by keyword, among the
   * items the caller's scope may see (`memoryScopeFor` in ./scope).
   */
  async search(query: string, limit: number, scope: MemoryScope): Promise<SearchHit[]> {
    const index = await this.loadIndex();
    if (index.size === 0) return [];
    const settings = await kbSettingsStore.getSettings();
    let vector: number[] | null = null;
    const embedder = (await this.deps.overCap()) ? null : await this.deps.embedder(settings);
    if (embedder) {
      try {
        [vector] = await embedder.embed([query], 'query');
      } catch (error) {
        // Keyword search still answers
        logger.error('Could not embed the query', error);
      }
    }
    return index.search(query, vector, {
      limit,
      embedModel: embedder?.model ?? null,
      visible: item => canSee(scope, item),
    });
  }

  /** Answers a question from the knowledge base, citing the sources it used. */
  async ask(question: string, scope: MemoryScope): Promise<KbAnswer> {
    if (await this.deps.overCap()) {
      throw new Error(t('usage_capReached_short'));
    }
    const hits = await this.search(question, 8, scope);
    if (hits.length === 0) {
      return { answer: t('kb_answer_nothing'), citations: [] };
    }
    const answer = (
      await generatePlainText({
        chatModel: await this.deps.answerModel(),
        messages: [
          systemMessage(ANSWER_INSTRUCTIONS),
          userMessage(questionPrompt(question, hits, Date.now(), (await kbSettingsStore.getSettings()).staleDays)),
        ],
      })
    ).trim();
    return { answer, citations: citationsIn(answer, hits) };
  }
}
