import type { DatabaseSync } from 'node:sqlite';
import type { AskRecorder } from '../assistant/approvals';
import { askCardSchema, questionSchema } from '@protocol';
import type { AskCardView, InteractionView, QuestionView } from '@protocol';

/**
 * Everything that waits for his click, kept (docs/agent-ui/spec.md §3.1): an approval today, a question or a
 * hand-over later. One row per request, in ava.db beside the chats, so a card shows what became of it after the
 * window reloads. Only his click in the window or his typed code settles a row: nothing a model writes can.
 */

export type InteractionStatus = InteractionView['status'];
export type InteractionVia = 'window' | 'typed-code' | 'panel';

export interface OpenedInteraction {
  id: string;
  chatId: string;
  action: string;
  code: string;
  canAlways: boolean;
  canJob?: boolean;
  alwaysScope?: string | null;
  card?: AskCardView | null;
  origin?: { kind: 'helper'; id: string; title: string } | null;
  createdAt: number;
  expiresAt: number;
}

// A chat's cards the window is sent: the newest, from the last day (older ones are history he can scroll past)
export const SHOWN_MAX = 30;

export interface WaitingInteraction {
  id: string;
  chatId: string;
  kind: 'approval' | 'question' | 'handover';
  title: string;
  createdAt: number;
  expiresAt: number;
  // A question whose turn ended before he answered (#434): it still waits, and his answer carries the chat on
  parked?: boolean;
}
export const SHOWN_MS = 24 * 60 * 60_000;
// Kept this long after they closed, then dropped
const KEPT_MS = 30 * 24 * 60 * 60_000;

interface Row {
  id: string;
  chat_id: string;
  kind: string;
  status: string;
  action: string;
  code: string;
  can_always: number;
  created_at: number;
  expires_at: number;
  settled_at: number | null;
  via: string | null;
  choice: string | null;
  card: string | null;
  can_job: number | null;
  always_scope: string | null;
  note: string | null;
  question: string | null;
  origin_id: string | null;
  origin_title: string | null;
  browser: string | null;
  parked: number | null;
}

/** A kept question card, or none when the row has none or it no longer reads as one. */
function questionOf(kept: string | null): QuestionView | null {
  if (!kept) return null;
  try {
    const question = questionSchema.safeParse(JSON.parse(kept));
    return question.success ? question.data : null;
  } catch {
    return null;
  }
}

/** A kept card's words, or none when the row has none or they no longer read as a card. */
function cardOf(kept: string | null): { card?: AskCardView } {
  if (!kept) return {};
  try {
    const card = askCardSchema.safeParse(JSON.parse(kept));
    return card.success ? { card: card.data } : {};
  } catch {
    return {};
  }
}

export class InteractionsStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS interactions (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        action TEXT NOT NULL,
        code TEXT NOT NULL,
        can_always INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        settled_at INTEGER,
        via TEXT,
        choice TEXT
      );
      CREATE INDEX IF NOT EXISTS interactions_chat ON interactions (chat_id, created_at);
    `);
    // The card's words came later (§3.2): a database from before has no column for them
    const columns = db.prepare('PRAGMA table_info(interactions)').all() as unknown as { name: string }[];
    for (const [name, type] of [
      ['card', 'TEXT'],
      ['can_job', 'INTEGER'],
      ['always_scope', 'TEXT'],
      ['note', 'TEXT'],
      ['question', 'TEXT'],
      ['origin_id', 'TEXT'],
      ['origin_title', 'TEXT'],
      ['browser', 'TEXT'],
      ['parked', 'INTEGER'],
    ]) {
      if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE interactions ADD COLUMN ${name} ${type}`);
    }
    // Ava Brain started again: the turns that asked are gone, so nothing can be allowed under their cards. A parked
    // question (#434) has no turn waiting on it: it stays his to answer until its time is up
    for (const open of db
      .prepare(
        "SELECT id FROM interactions WHERE status = 'open' AND NOT (kind = 'question' AND COALESCE(parked, 0) = 1 AND expires_at > ?)",
      )
      .all(this.now()) as { id: string }[])
      this.settled(open.id, 'withdrawn', null, null);
    db.prepare("DELETE FROM interactions WHERE status != 'open' AND created_at < ?").run(this.now() - KEPT_MS);
  }

  opened(item: OpenedInteraction): void {
    this.db
      .prepare(
        `INSERT INTO interactions
           (id, chat_id, kind, status, action, code, can_always, created_at, expires_at, card, can_job, always_scope,
            origin_id, origin_title)
         VALUES (?, ?, 'approval', 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.chatId,
        item.action,
        item.code,
        item.canAlways ? 1 : 0,
        item.createdAt,
        item.expiresAt,
        item.card ? JSON.stringify(item.card) : null,
        item.canJob ? 1 : 0,
        item.alwaysScope ?? null,
        item.origin?.id ?? null,
        item.origin?.title ?? null,
      );
  }

  /** A browser step's request (§3.5), mirrored from the extension that owns it. No typed code, never Always. */
  openedBrowser(item: {
    id: string;
    chatId: string;
    handover: boolean;
    canAnswer: boolean;
    action: string;
    card: AskCardView;
    createdAt: number;
    expiresAt: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO interactions
           (id, chat_id, kind, status, action, code, can_always, created_at, expires_at, card, browser)
         VALUES (?, ?, ?, 'open', ?, '', 0, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.chatId,
        item.handover ? 'handover' : 'approval',
        item.action,
        item.createdAt,
        item.expiresAt,
        JSON.stringify(item.card),
        JSON.stringify({ handover: item.handover, canAnswer: item.canAnswer }),
      );
  }

  /** Every browser request still open is closed: Ava Brain started again and no longer knows their tasks. */
  withdrawBrowser(): void {
    this.db
      .prepare(
        "UPDATE interactions SET status = 'withdrawn', settled_at = ? WHERE status = 'open' AND browser IS NOT NULL",
      )
      .run(this.now());
  }

  /** A question card (§3.3), waiting for his click. */
  openedQuestion(item: {
    id: string;
    chatId: string;
    questions: QuestionView['questions'];
    fromOutside: boolean;
    createdAt: number;
    expiresAt: number;
  }): void {
    const question: QuestionView = { questions: item.questions, ...(item.fromOutside ? { fromOutside: true } : {}) };
    this.db
      .prepare(
        `INSERT INTO interactions (id, chat_id, kind, status, action, code, can_always, created_at, expires_at, question)
         VALUES (?, ?, 'question', 'open', '', '', 0, ?, ?, ?)`,
      )
      .run(item.id, item.chatId, item.createdAt, item.expiresAt, JSON.stringify(question));
  }

  /** The question's turn ended before he answered (#434): it stays open until `expiresAt`, and survives a restart. */
  parkedQuestion(id: string, expiresAt: number): void {
    this.db
      .prepare(
        "UPDATE interactions SET parked = 1, expires_at = ? WHERE id = ? AND kind = 'question' AND status = 'open'",
      )
      .run(expiresAt, id);
  }

  /** Parked questions still open, for Ava Brain starting again. */
  parkedQuestions(): { id: string; chatId: string; question: QuestionView; expiresAt: number }[] {
    const rows = this.db
      .prepare("SELECT * FROM interactions WHERE kind = 'question' AND status = 'open' AND parked = 1")
      .all() as unknown as Row[];
    return rows.flatMap(row => {
      const question = questionOf(row.question);
      return question ? [{ id: row.id, chatId: row.chat_id, question, expiresAt: row.expires_at }] : [];
    });
  }

  /** Closes an open question with what he picked, his skip, or its end. */
  settledQuestion(
    id: string,
    outcome:
      | { status: 'answered'; answers: NonNullable<QuestionView['answers']> }
      | { status: 'skipped' | 'expired' | 'withdrawn' },
  ): void {
    const row = this.db
      .prepare("SELECT question FROM interactions WHERE id = ? AND kind = 'question' AND status = 'open'")
      .get(id) as { question: string | null } | undefined;
    const question = row && questionOf(row.question);
    if (!question) return;
    const mine = outcome.status === 'answered' || outcome.status === 'skipped';
    this.db
      .prepare(
        "UPDATE interactions SET status = ?, settled_at = ?, via = ?, choice = ?, question = ? WHERE id = ? AND status = 'open'",
      )
      .run(
        outcome.status,
        this.now(),
        mine ? 'window' : null,
        mine ? outcome.status : null,
        JSON.stringify(outcome.status === 'answered' ? { ...question, answers: outcome.answers } : question),
        id,
      );
  }

  /** Closes an open row; a row already closed keeps its first outcome. */
  settled(
    id: string,
    status: Exclude<InteractionStatus, 'open'>,
    via: InteractionVia | null,
    choice: string | null,
    // His own words with the answer ("Add note")
    note: string | null = null,
  ): void {
    // Once closed, the card keeps its sentence but not the inputs: his notes and messages are not kept a second time
    const row = this.db.prepare("SELECT card FROM interactions WHERE id = ? AND status = 'open'").get(id) as
      { card: string | null } | undefined;
    if (!row) return;
    const { card } = cardOf(row.card);
    this.db
      .prepare(
        `UPDATE interactions SET status = ?, settled_at = ?, via = ?, choice = ?, card = ?, note = ?
         WHERE id = ? AND status = 'open'`,
      )
      .run(status, this.now(), via, choice, card ? JSON.stringify({ ...card, payload: '' }) : null, note, id);
  }

  /** A chat's cards, oldest first: what waits, and what became of the recent ones. */
  forChat(chatId: string): InteractionView[] {
    const rows = this.db
      .prepare(
        // A card still open is shown however old it is (a parked question waits up to a week, #434)
        "SELECT * FROM interactions WHERE chat_id = ? AND (created_at >= ? OR status = 'open') ORDER BY created_at DESC, rowid DESC LIMIT ?",
      )
      .all(chatId, this.now() - SHOWN_MS, SHOWN_MAX) as unknown as Row[];
    return rows.reverse().flatMap((row): InteractionView[] => {
      const base = {
        id: row.id,
        origin: row.origin_id
          ? { kind: 'helper' as const, id: row.origin_id, title: (row.origin_title ?? '').slice(0, 40) }
          : { kind: 'chat' as const },
        status: row.status as InteractionStatus,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        settledAt: row.settled_at,
        answer:
          row.via && row.choice && row.settled_at !== null
            ? {
                via: row.via as InteractionVia,
                choice: row.choice,
                at: row.settled_at,
                ...(row.note ? { note: row.note } : {}),
              }
            : null,
      };
      if (row.kind === 'question') {
        const question = questionOf(row.question);
        return question ? [{ ...base, kind: 'question', question }] : [];
      }
      const browser = browserOf(row.browser);
      if (browser)
        return [{ ...base, kind: browser.handover ? 'handover' : 'approval', approval: approvalOf(row), browser }];
      return [{ ...base, kind: 'approval', approval: approvalOf(row) }];
    });
  }

  /**
   * What waits for his click in any chat, newest first (Home, #418): open and not past its time. Only to show where it
   * waits; it is answered in its chat.
   */
  waiting(limit: number): { total: number; items: WaitingInteraction[] } {
    const at = this.now();
    const open = "status = 'open' AND expires_at > ?";
    const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM interactions WHERE ${open}`).get(at) as {
      count: number;
    };
    const rows = this.db
      .prepare(`SELECT * FROM interactions WHERE ${open} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(at, limit) as unknown as Row[];
    const items = rows.map((row): WaitingInteraction => {
      const browser = browserOf(row.browser);
      const question = row.kind === 'question' ? questionOf(row.question) : null;
      const said = question?.questions[0]?.question ?? cardOf(row.card).card?.ask ?? row.action;
      return {
        id: row.id,
        chatId: row.chat_id,
        kind: row.kind === 'question' ? 'question' : browser?.handover ? 'handover' : 'approval',
        title: said.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Ava asks before she goes on',
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        ...(row.parked === 1 ? { parked: true } : {}),
      };
    });
    return { total: count, items };
  }

  deleteChat(chatId: string): void {
    this.db.prepare('DELETE FROM interactions WHERE chat_id = ?').run(chatId);
  }
}

function approvalOf(row: Row): NonNullable<InteractionView['approval']> {
  return {
    ...{
      action: row.action,
      // The code is for typing, so only while it can still be typed
      code: row.status === 'open' && row.code ? row.code : null,
      canAlways: row.can_always === 1,
      canJob: row.can_job === 1,
      ...(row.always_scope ? { alwaysScope: row.always_scope } : {}),
      ...cardOf(row.card),
    },
  };
}

/** What `Approvals` writes through: only a window chat's asks are kept (a WhatsApp ask has no card). */
function browserOf(raw: string | null | undefined): { handover: boolean; canAnswer: boolean } | null {
  if (!raw) return null;
  try {
    const kept = JSON.parse(raw) as { handover?: unknown; canAnswer?: unknown };
    return { handover: kept.handover === true, canAnswer: kept.canAnswer === true };
  } catch {
    return null;
  }
}

export function askRecorder(interactions: Pick<InteractionsStore, 'opened' | 'settled'>): AskRecorder {
  return {
    opened: ask => {
      if (!/^dc_/.test(ask.conversation)) return;
      interactions.opened({
        id: ask.id,
        chatId: ask.conversation,
        action: ask.action,
        code: ask.code,
        canAlways: ask.canAlways,
        canJob: ask.canJob,
        alwaysScope: ask.alwaysScope,
        card: ask.card,
        origin: ask.origin,
        createdAt: ask.createdAt,
        expiresAt: ask.expiresAt,
      });
    },
    settled: (id, outcome) =>
      interactions.settled(
        id,
        outcome.status,
        'via' in outcome ? outcome.via : null,
        'choice' in outcome ? outcome.choice : null,
        'note' in outcome ? (outcome.note ?? null) : null,
      ),
  };
}
