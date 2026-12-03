import { Importers } from './importers/index';
import type { Batch, Detected, Failed } from './importers/index';
import type { Importer } from './importers/input';
import { Learn } from './learn/feedback';
import type { FeedbackInput, VersionStats } from './learn/feedback';
import { Quiz } from './learn/quiz';
import { Linker } from './people/linker';
import type { LinkSignal } from './people/linker';
import { People } from './people/people';
import { learnStated } from './people/stated';
import { nextActions } from './predict/next';
import type { NextAction } from './predict/next';
import { Predict } from './predict/predict';
import type { Predictor } from './predict/types';
import { Db } from './store/db';
import { Ingest } from './store/ingest';
import type { IngestCounts } from './store/ingest';
import { normalizeHandle, Records } from './store/records';
import { nameKey } from './text';
import type { SeenContact, SeenHandle, Settings, TextGenerator } from './types';
import { TwinError } from './types';
import { describe, STYLE_ALGO } from './voice/card';
import type { StyleCard } from './voice/card';
import { ReplyIndex } from './voice/index';
import type { Similarity } from './voice/index';
import { LANGUAGES } from './voice/lexicons';
import type { LanguageLexicon } from './voice/lexicons';
import { StyleModels } from './voice/models';
import type { ModelInfo } from './voice/models';
import { syncPairs } from './voice/turns';

/**
 * The twin's one door (docs/twin/api.md). A host opens it on a file and calls what is returned; nothing else of the
 * package is meant to be reached into.
 */

export interface TwinOptions {
  // twin.db's path, or ':memory:'
  file: string;
  now?: () => number;
  random?: () => number;
  // The host's model, asked for at each draft so a change of model is picked up; none: the no-model predictor only
  generator?: () => TextGenerator | null;
  // Replaces words-and-trigrams similarity (an embedder)
  similarity?: Similarity;
  // More languages for the card to notice
  lexicons?: LanguageLexicon[];
}

export interface SourceView {
  id: number;
  kind: string;
  label: string;
  origin: string;
  status: 'reading' | 'ok' | 'failed';
  cloud: boolean;
  addedAt: number;
  readAt: number | null;
  error: string | null;
  conversations: number;
  messages: number;
  mine: number;
}

export interface ImportReport {
  imported: (IngestCounts & { source: SourceView })[];
  failed: Failed[];
  linked: number;
  questions: number;
  version: number | null;
}

export interface LiveMessage {
  mine: boolean;
  text: string;
  at?: number | null;
  // In a group: who wrote it, as the app shows them
  sender?: string;
}

export interface TwinStatus {
  enabled: boolean;
  sources: number;
  messages: number;
  mine: number;
  people: number;
  questions: number;
  pairs: number;
  model: { version: number; builtAt: number; messages: number } | null;
  quiz: { asked: number; fooled: number };
}

interface SourceRow {
  id: number;
  kind: string;
  label: string;
  origin: string;
  status: 'reading' | 'ok' | 'failed';
  cloud: number;
  added_at: number;
  read_at: number | null;
  error: string | null;
}

// A live read triggers a new style model once this many of the user's messages came in since the last one
const LIVE_REBUILD_AFTER = 25;

export function openTwin(options: TwinOptions) {
  const db = new Db(options.file, options.now);
  const records = new Records(db);
  const importers = new Importers();
  const linker = new Linker(db);
  const models = new StyleModels(db, options.lexicons ?? LANGUAGES);
  const index = new ReplyIndex(db, options.similarity);
  const predict = new Predict(db, models, index, () => options.generator?.() ?? null);
  const learn = new Learn(db);
  const quiz = new Quiz(db, predict, options.random ?? Math.random);
  // After people change (a merge, a group, never twin) the pairs and the cards must follow. Measuring everything
  // again takes seconds on a large history, so a click only marks it; whatever next reads a card, a draft or the
  // reply index does the work once, however many clicks came before
  let behind = false;
  const relearn = () => {
    behind = true;
  };
  const fresh = () => {
    if (!behind) return;
    behind = false;
    syncPairs(db);
    models.refresh('people changed');
  };
  const people = new People(db, linker, relearn);
  // Cards measured by older code are measured again by this code, as a new version
  if (models.active() && models.active()!.algo !== STYLE_ALGO) models.refresh('the measuring changed');

  const sourceView = (row: SourceRow): SourceView => {
    const counts = db.get<{ messages: number; mine: number | null; conversations: number }>(
      'SELECT COUNT(*) AS messages, SUM(mine) AS mine, COUNT(DISTINCT conversation_id) AS conversations FROM messages WHERE source_id = ?',
      row.id,
    );
    return {
      id: row.id,
      kind: row.kind,
      label: row.label,
      origin: row.origin,
      status: row.status,
      cloud: row.cloud === 1,
      addedAt: row.added_at,
      readAt: row.read_at,
      error: row.error,
      conversations: counts?.conversations ?? 0,
      messages: counts?.messages ?? 0,
      mine: counts?.mine ?? 0,
    };
  };
  const sourceRow = (id: number) => db.get<SourceRow>('SELECT * FROM sources WHERE id = ?', id);
  const openSource = (kind: string, label: string, origin: string, fingerprint: string): number => {
    const known = db.get<{ id: number }>(
      'SELECT id FROM sources WHERE kind = ? AND fingerprint = ?',
      kind,
      fingerprint,
    );
    if (known) {
      db.run(
        "UPDATE sources SET status = 'reading', error = NULL, label = ?, origin = ? WHERE id = ?",
        label,
        origin,
        known.id,
      );
      return known.id;
    }
    return db.run(
      "INSERT INTO sources (kind, label, origin, fingerprint, status, added_at) VALUES (?, ?, ?, ?, 'reading', ?)",
      kind,
      label.slice(0, 200),
      origin,
      fingerprint,
      db.now(),
    ).id;
  };
  const rememberMe = (names: string[]) => {
    const settings = db.settings();
    const known = new Set(settings.myNames.map(nameKey));
    const added = names.filter(name => nameKey(name) && !known.has(nameKey(name)));
    if (added.length) db.setSettings({ myNames: [...settings.myNames, ...added].slice(0, 20) });
  };

  const writeBatch = (batch: Batch): IngestCounts & { source: SourceView } => {
    const sourceId = openSource(batch.importer.kind, batch.name, batch.path, `${batch.stamp}:${batch.name}`);
    try {
      rememberMe(batch.me);
      const counts = db.tx(() => {
        const ingest = new Ingest(db, sourceId, db.settings());
        for (const contact of batch.contacts) ingest.contact(contact);
        for (const conversation of batch.conversations) ingest.conversation(conversation);
        for (const message of batch.messages) ingest.message(message);
        return ingest.counts;
      });
      db.run("UPDATE sources SET status = 'ok', read_at = ? WHERE id = ?", db.now(), sourceId);
      return { ...counts, source: sourceView(sourceRow(sourceId)!) };
    } catch (error) {
      db.run("UPDATE sources SET status = 'failed', error = ? WHERE id = ?", 'It could not be saved.', sourceId);
      throw error;
    }
  };

  /** After anything came in: stated handles, links, the reply index, and the style model. */
  const settle = (rebuild: boolean): { linked: number; questions: number; version: number | null } => {
    learnStated(db);
    const { linked } = linker.run();
    syncPairs(db);
    // A full measure below covers whatever a click left behind; cards alone leave it for the next read
    if (rebuild) behind = false;
    if (rebuild) models.refresh('import');
    // Cards alone change no one's writing: people the user has not written to are placed from their names
    else models.placeByName();
    const questions = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM links WHERE state = 'open'")?.n ?? 0;
    return { linked, questions, version: models.active()?.version ?? null };
  };

  /** The people the user has a chat of their own with. */
  const chatPeople = (): Set<number> =>
    new Set(
      db
        .all<{ id: number }>(
          `SELECT DISTINCT h.person_id AS id FROM conversations c JOIN handles h ON h.id = c.handle_id
            WHERE c.is_group = 0`,
        )
        .map(row => row.id),
    );

  /**
   * After chats went: what was kept of their words elsewhere goes too. Drafts, corrections and corrected pairs of
   * the people who had a chat before (`had`) and have none now; drafts made for no one in particular, since nothing
   * says whose words they hold; quiz rounds whose real reply is gone (an answered round keeps its count, not its
   * text). What was kept for anyone else is theirs and stays.
   */
  const eraseLeftovers = (had: Set<number>): void => {
    const have = chatPeople();
    db.tx(() => {
      for (const person of had) {
        if (have.has(person)) continue;
        db.run('DELETE FROM feedback WHERE person_id = ?', person);
        db.run('DELETE FROM drafts WHERE person_id = ?', person);
        db.run("DELETE FROM pairs WHERE origin = 'feedback' AND person_id = ?", person);
      }
      db.run('DELETE FROM feedback WHERE person_id IS NULL');
      db.run('DELETE FROM drafts WHERE person_id IS NULL');
      db.run('DELETE FROM quiz_rounds WHERE pair_id NOT IN (SELECT id FROM pairs) AND answer IS NULL');
      db.run("UPDATE quiz_rounds SET incoming = '', real = '', draft = '' WHERE pair_id NOT IN (SELECT id FROM pairs)");
    });
    db.touch('pairs');
  };

  const removeSource = (id: number): void => {
    if (!sourceRow(id)) throw new TwinError('not_found', 'That source is not here any more.');
    const had = chatPeople();
    db.tx(() => {
      db.run('DELETE FROM messages WHERE source_id = ?', id);
      db.run(
        'DELETE FROM pairs WHERE conversation_id IN (SELECT id FROM conversations WHERE id NOT IN (SELECT DISTINCT conversation_id FROM messages))',
      );
      db.run('DELETE FROM conversations WHERE id NOT IN (SELECT DISTINCT conversation_id FROM messages)');
      db.run('DELETE FROM handle_sources WHERE source_id = ?', id);
      // A handle no source shows any more goes, unless the user put it there or a chat still hangs on it
      db.run(
        `DELETE FROM handles WHERE how != 'user'
            AND id NOT IN (SELECT handle_id FROM handle_sources)
            AND id NOT IN (SELECT handle_id FROM conversations WHERE handle_id IS NOT NULL)
            AND id NOT IN (SELECT handle_id FROM messages WHERE handle_id IS NOT NULL)`,
      );
      db.run('DELETE FROM apart WHERE a NOT IN (SELECT id FROM handles) OR b NOT IN (SELECT id FROM handles)');
      records.dropEmptyPeople();
      for (const person of db.all<{ id: number }>('SELECT id FROM people')) records.rename(person.id);
      db.run('DELETE FROM sources WHERE id = ?', id);
    });
    syncPairs(db);
    eraseLeftovers(had);
    behind = false;
    const left = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE mine = 1')?.n ?? 0;
    if (left) models.refresh('a source was removed');
    else {
      // Nothing of the user's is left to have learned from
      db.run('DELETE FROM style_cards');
      db.run('DELETE FROM style_models');
    }
    db.scrub();
  };

  return {
    status(): TwinStatus {
      const count = (sql: string) => db.get<{ n: number }>(sql)?.n ?? 0;
      const model = models.active();
      const quizStats = quiz.stats();
      return {
        enabled: db.settings().enabled,
        sources: count('SELECT COUNT(*) AS n FROM sources'),
        messages: count('SELECT COUNT(*) AS n FROM messages'),
        mine: count("SELECT COUNT(*) AS n FROM messages WHERE mine = 1 AND kind = 'text'"),
        people: count('SELECT COUNT(*) AS n FROM people'),
        questions: count("SELECT COUNT(*) AS n FROM links WHERE state = 'open'"),
        pairs: count('SELECT COUNT(*) AS n FROM pairs'),
        model: model ? { version: model.version, builtAt: model.built_at, messages: model.messages } : null,
        quiz: { asked: quizStats.asked, fooled: quizStats.fooled },
      };
    },

    settings: {
      get: (): Settings => db.settings(),
      set: (patch: Partial<Settings>): Settings => db.setSettings(patch),
    },

    sources: {
      kinds: () => importers.kinds(),
      detect: (path: string): Promise<Detected | null> => importers.detect(path),

      /** Reads an export (a file, a zip or a folder). Reading the same one again adds nothing. */
      async add(path: string, options: { kind?: string } = {}): Promise<ImportReport> {
        const { batches, failed } = await importers.read(path, db.settings(), options.kind);
        const imported = batches.map(writeBatch);
        const settled = settle(true);
        return { imported, failed, ...settled };
      },

      /**
       * Messages a host read live (Ava's WhatsApp Web read). Only when the twin is on. Kept under one source the
       * user can delete like any other.
       */
      observe(input: { platform?: string; chat: string; group?: boolean; messages: LiveMessage[] }): {
        added: number;
        personId: number | null;
      } {
        if (!db.settings().enabled) throw new TwinError('off', 'The twin is off.');
        const platform = (input.platform ?? 'whatsapp').toLowerCase();
        const chat = input.chat.trim();
        if (!chat) throw new TwinError('invalid', 'The chat has no name.');
        const sourceId = openSource(
          `${platform}_live`,
          platform === 'whatsapp' ? 'WhatsApp Web (read by Ava)' : `${platform} (read by Ava)`,
          'live',
          'live',
        );
        const group = input.group === true;
        const nameHandle = (name: string): SeenHandle => ({ platform, kind: 'name', value: name, display: name });
        // An export may know this chat by another key (Instagram's folder): when exactly one chat on the app is
        // with this name, the live read is that chat, not a second person
        let key = chat;
        if (!group && !db.get('SELECT id FROM conversations WHERE platform = ? AND key = ?', platform, chat)) {
          const value = normalizeHandle(nameHandle(chat), null)?.value;
          const named = value
            ? db.all<{ key: string }>(
                `SELECT c.key AS key FROM conversations c JOIN handles h ON h.id = c.handle_id
                  WHERE c.platform = ? AND c.is_group = 0 AND h.kind = 'name' AND h.value = ? LIMIT 2`,
                platform,
                value,
              )
            : [];
          if (named.length === 1) key = named[0].key;
        }
        const result = db.tx(() => {
          const ingest = new Ingest(db, sourceId, db.settings());
          const conversationId = ingest.conversation({
            platform,
            key,
            title: chat,
            group,
            with: group ? undefined : nameHandle(chat),
          });
          for (const message of input.messages) {
            ingest.message({
              platform,
              conversation: key,
              mine: message.mine,
              sender: !message.mine && group && message.sender ? nameHandle(message.sender) : undefined,
              at: message.at ?? null,
              text: message.text,
            });
          }
          return { counts: ingest.counts, conversationId };
        });
        db.run("UPDATE sources SET status = 'ok', read_at = ? WHERE id = ?", db.now(), sourceId);
        if (result.counts.handles) {
          learnStated(db, sourceId);
          linker.run();
        }
        if (result.counts.messages) syncPairs(db, result.conversationId);
        if (result.counts.mine && models.stale(LIVE_REBUILD_AFTER)) {
          behind = false;
          syncPairs(db);
          models.refresh('live read');
        }
        return { added: result.counts.messages, personId: predict.personOf({ chat, platform }) };
      },

      /** People the host already has (Ava's People): each is one card. They come in as one source. */
      addPeople(
        source: { kind: string; label: string },
        cards: SeenContact[],
      ): { people: number; linked: number; questions: number } {
        const sourceId = openSource(source.kind, source.label, 'host', 'host');
        const counts = db.tx(() => {
          const ingest = new Ingest(db, sourceId, db.settings());
          for (const card of cards) ingest.contact(card);
          return ingest.counts;
        });
        db.run("UPDATE sources SET status = 'ok', read_at = ? WHERE id = ?", db.now(), sourceId);
        const settled = settle(false);
        return { people: counts.people, linked: settled.linked, questions: settled.questions };
      },

      list: (): SourceView[] =>
        db.all<SourceRow>('SELECT * FROM sources ORDER BY added_at DESC, id DESC').map(sourceView),

      remove: removeSource,

      /** Whether a cloud model may be shown drafts built from this source. */
      setCloud(id: number, allowed: boolean): SourceView {
        if (!sourceRow(id)) throw new TwinError('not_found', 'That source is not here any more.');
        db.run('UPDATE sources SET cloud = ? WHERE id = ?', allowed ? 1 : 0, id);
        return sourceView(sourceRow(id)!);
      },

      register: (importer: Importer) => importers.register(importer),
    },

    people: {
      list: (options?: { query?: string; limit?: number }) => people.list(options),
      get: (id: number) => people.get(id),
      questions: (limit?: number) => people.questions(limit),
      answer: (linkId: number, answer: 'same' | 'different') => people.answer(linkId, answer),
      merge: (a: number, b: number) => people.merge(a, b),
      unlink: (handleId: number) => people.unlink(handleId),
      setGroup: people.setGroup.bind(people),
      setNever: people.setNever.bind(people),
      rename: people.rename.bind(people),
      resolve: people.resolve.bind(people),
      registerSignal: (signal: LinkSignal) => linker.register(signal),
    },

    voice: {
      rebuild: (options: { note?: string } = {}): ModelInfo => {
        behind = false;
        syncPairs(db);
        return models.rebuild(options.note ?? 'asked');
      },
      /** The card for 'all', 'group:<g>' or 'person:<id>', with its sentences; null when nothing is learned yet. */
      card(scope: string): { card: StyleCard; sentences: string[] } | null {
        fresh();
        const card = models.card(scope);
        return card ? { card, sentences: describe(card) } : null;
      },
      rules: (scope?: string) =>
        db.all<{ id: number; scope: string; text: string; at: number }>(
          `SELECT id, scope, text, at FROM style_rules ${scope ? 'WHERE scope = ?' : ''} ORDER BY id`,
          ...(scope ? [scope] : []),
        ),
      addRule(scope: string, text: string): { id: number } {
        const cleaned = text.trim().slice(0, 300);
        if (!cleaned) throw new TwinError('invalid', 'A rule cannot be empty.');
        if (!/^(all|group:[a-z]+|person:\d+)$/.test(scope)) throw new TwinError('invalid', 'That is not a scope.');
        return {
          id: db.run('INSERT INTO style_rules (scope, text, at) VALUES (?, ?, ?)', scope, cleaned, db.now()).id,
        };
      },
      removeRule: (id: number): void => void db.run('DELETE FROM style_rules WHERE id = ?', id),
      versions: (): ModelInfo[] => {
        fresh();
        return models.versions();
      },
      activate: (version: number): ModelInfo => models.activate(version),
    },

    predict: {
      reply: (...args: Parameters<Predict['reply']>) => {
        fresh();
        return predict.reply(...args);
      },
      guidance: (...args: Parameters<Predict['guidance']>) => {
        fresh();
        return predict.guidance(...args);
      },
      leaves: predict.leaves.bind(predict),
      next: (request: { person: number }): NextAction[] => {
        const person = records.person(request.person);
        if (!person) throw new TwinError('not_found', 'That person is not here any more.');
        return person.never ? [] : nextActions(db, request.person);
      },
      register: (predictor: Predictor) => predict.register(predictor),
    },

    learn: {
      feedback: (draftId: number, input: FeedbackInput) => learn.feedback(draftId, input),
      /**
       * The same, for a draft the host's own model wrote (with `predict.guidance`): what was offered and what the
       * user did with it. The moment is kept as a draft so it counts like any other.
       */
      record(
        moment: { person?: number; chat?: string; platform?: string; incoming: string; offered: string },
        input: FeedbackInput,
      ) {
        const personId = predict.personOf(moment);
        // Never twin: nothing of the chat is kept, not even as a draft
        if (personId !== null && records.person(personId)?.never) {
          return { draftId: null, ok: true as const, learned: false };
        }
        const offered = moment.offered.trim().slice(0, 4000);
        const draftId = db.run(
          'INSERT INTO drafts (person_id, incoming, ask, candidates, model_version, generator, sensitive, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          personId,
          moment.incoming.trim().slice(0, 4000),
          '',
          JSON.stringify(offered ? [{ text: offered, predictor: 'host', score: 0 }] : []),
          models.active()?.version ?? null,
          'host',
          null,
          db.now(),
        ).id;
        return { draftId: draftId as number | null, ...learn.feedback(draftId, input) };
      },
      stats: (): VersionStats[] => learn.stats(),
    },

    quiz: {
      next: () => {
        fresh();
        return quiz.next();
      },
      answer: (id: number, pick: 'first' | 'second') => quiz.answer(id, pick),
      stats: () => quiz.stats(),
    },

    forget: {
      source: removeSource,
      /** Everything the twin holds about one person, and the person. Their messages go with their chats. */
      person(id: number): void {
        if (!records.person(id)) throw new TwinError('not_found', 'That person is not here any more.');
        const had = chatPeople();
        db.tx(() => {
          // A source that held only this person (the export of their chat) carries their name: it goes with them
          const sources = db.all<{ id: number }>(
            `SELECT DISTINCT source_id AS id FROM handle_sources
              WHERE handle_id IN (SELECT id FROM handles WHERE person_id = ?1)
             UNION SELECT DISTINCT m.source_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
              WHERE c.is_group = 0 AND c.handle_id IN (SELECT id FROM handles WHERE person_id = ?1)`,
            id,
          );
          const chats = db.all<{ id: number }>(
            'SELECT id FROM conversations WHERE is_group = 0 AND handle_id IN (SELECT id FROM handles WHERE person_id = ?)',
            id,
          );
          for (const chat of chats) {
            db.run('DELETE FROM messages WHERE conversation_id = ?', chat.id);
            db.run('DELETE FROM conversations WHERE id = ?', chat.id);
          }
          const handles = db.all<{ id: number }>('SELECT id FROM handles WHERE person_id = ?', id);
          for (const handle of handles) {
            // What they wrote in groups goes with them
            db.run('DELETE FROM messages WHERE handle_id = ?', handle.id);
            db.run('DELETE FROM handle_sources WHERE handle_id = ?', handle.id);
            db.run('DELETE FROM apart WHERE a = ?1 OR b = ?1', handle.id);
          }
          db.run('DELETE FROM handles WHERE person_id = ?', id);
          records.forgetPerson(id, true);
          for (const source of sources) {
            db.run(
              `DELETE FROM sources WHERE id = ?1 AND origin != 'live'
                  AND id NOT IN (SELECT source_id FROM messages)
                  AND id NOT IN (SELECT source_id FROM conversations)
                  AND id NOT IN (SELECT source_id FROM handle_sources)`,
              source.id,
            );
          }
        });
        // Now, not at the next read: the pairs and the cards hold their words until measured again
        behind = false;
        syncPairs(db);
        eraseLeftovers(had);
        const left = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE mine = 1')?.n ?? 0;
        if (left) models.refresh('a person was forgotten');
        else {
          db.run('DELETE FROM style_cards');
          db.run('DELETE FROM style_models');
        }
        db.scrub();
      },
      /** Nothing imported or learned is left. Settings go too: the twin is off again. */
      everything: (): void => db.wipe(),
    },

    close: (): void => db.close(),
  };
}

export type Twin = ReturnType<typeof openTwin>;
