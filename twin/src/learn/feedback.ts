import type { Db } from '../store/db';
import { shortHash, wordEditDistance } from '../text';
import { TwinError } from '../types';
import type { Candidate } from '../predict/types';

/**
 * What the user did with a draft (docs/twin/architecture.md, "Learning from use"). Every event is kept. A correction
 * also becomes a pair in the reply index, with more weight than history, and a later correction of the same moment
 * updates that pair instead of piling up beside it.
 */

export type FeedbackKind = 'used' | 'edited' | 'rejected' | 'not_me';

export interface FeedbackInput {
  kind: FeedbackKind;
  // The words the user went with (used, edited) or would have used (not_me)
  final?: string;
  note?: string;
}

// How an event came to be known: the user pressed something, or the chat showed what they sent
export type FeedbackHow = 'told' | 'seen';

export interface VersionStats {
  version: number | null;
  drafts: number;
  used: number;
  edited: number;
  rejected: number;
  notMe: number;
  // Of those events, the ones read off the chat without the user pressing anything
  seen: number;
  // Words changed per edited draft, on average
  editDistance: number | null;
}

const WEIGHTS: Record<FeedbackKind, number> = { used: 1.3, edited: 2, not_me: 2, rejected: 0 };

interface DraftRow {
  id: number;
  person_id: number | null;
  incoming: string;
  candidates: string;
  model_version: number | null;
}

export class Learn {
  constructor(private readonly db: Db) {}

  /**
   * `from.sourceId`: for an event read off a chat, the source that read was of. Its words are the chat's, so they
   * go when that source is removed (`forgetSource`).
   */
  feedback(
    draftId: number,
    input: FeedbackInput,
    from: { how: FeedbackHow; sourceId?: number } = { how: 'told' },
  ): { ok: true; learned: boolean } {
    const draft = this.db.get<DraftRow>(
      'SELECT id, person_id, incoming, candidates, model_version FROM drafts WHERE id = ?',
      draftId,
    );
    if (!draft) throw new TwinError('not_found', 'That draft is not kept any more.');
    const final = input.final?.trim().slice(0, 4000) ?? '';
    if ((input.kind === 'edited' || input.kind === 'not_me') && !final) {
      throw new TwinError('invalid', 'Say what you would have written.');
    }
    let offered = '';
    try {
      offered = (JSON.parse(draft.candidates) as Candidate[])[0]?.text ?? '';
    } catch {
      offered = '';
    }
    const never =
      draft.person_id === null
        ? 0
        : (this.db.get<{ never: number }>('SELECT never FROM people WHERE id = ?', draft.person_id)?.never ?? 1);
    return this.db.tx(() => {
      this.db.run(
        `INSERT INTO feedback (draft_id, person_id, kind, final, note, distance, model_version, at, how, source_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        draft.id,
        draft.person_id,
        input.kind,
        final || null,
        (input.note ?? '').slice(0, 500),
        final && offered ? wordEditDistance(offered, final) : null,
        draft.model_version,
        this.db.now(),
        from.how,
        from.sourceId ?? null,
      );
      const weight = WEIGHTS[input.kind];
      // Only a moment with someone, and with what they said, can be found again
      if (!weight || !final || draft.person_id === null || never || !draft.incoming)
        return { ok: true as const, learned: false };
      this.db.run(
        `INSERT INTO pairs (conversation_id, person_id, incoming, reply, at, delay_ms, weight, origin, key)
         VALUES (NULL, ?, ?, ?, ?, NULL, ?, 'feedback', ?)
         ON CONFLICT(key) DO UPDATE SET reply = excluded.reply, at = excluded.at, weight = MAX(weight, excluded.weight)`,
        draft.person_id,
        draft.incoming,
        final,
        this.db.now(),
        weight,
        `f|${draft.person_id}|${shortHash(draft.incoming)}`,
      );
      this.db.touch('pairs');
      return { ok: true as const, learned: true };
    });
  }

  /**
   * A source is going: the words read off its chats go with it. The events keep their count (how a draft fared is
   * not anyone's words); the corrected pair of each moment falls back to what the user told the twin themselves,
   * or goes.
   */
  forgetSource(sourceId: number): void {
    const events = this.db.all<{ person: number | null; incoming: string }>(
      `SELECT DISTINCT d.person_id AS person, d.incoming FROM feedback f JOIN drafts d ON d.id = f.draft_id
        WHERE f.source_id = ? AND f.final IS NOT NULL`,
      sourceId,
    );
    this.db.run('UPDATE feedback SET final = NULL, distance = NULL, source_id = NULL WHERE source_id = ?', sourceId);
    for (const event of events) {
      if (event.person === null || !event.incoming) continue;
      const key = `f|${event.person}|${shortHash(event.incoming)}`;
      const left = this.db.get<{ kind: FeedbackKind; final: string; at: number }>(
        `SELECT f.kind, f.final, f.at FROM feedback f JOIN drafts d ON d.id = f.draft_id
          WHERE d.person_id = ? AND d.incoming = ? AND f.final IS NOT NULL AND f.kind != 'rejected'
          ORDER BY f.id DESC LIMIT 1`,
        event.person,
        event.incoming,
      );
      if (left) {
        this.db.run(
          'UPDATE pairs SET reply = ?, at = ?, weight = ? WHERE key = ?',
          left.final,
          left.at,
          WEIGHTS[left.kind],
          key,
        );
      } else this.db.run('DELETE FROM pairs WHERE key = ?', key);
    }
    if (events.length) this.db.touch('pairs');
  }

  /** How drafts fared, per style-model version: the long-run measure that needs nothing extra from the user. */
  stats(): VersionStats[] {
    const drafts = this.db.all<{ version: number | null; n: number }>(
      'SELECT model_version AS version, COUNT(*) AS n FROM drafts GROUP BY model_version',
    );
    const events = this.db.all<{
      version: number | null;
      kind: FeedbackKind;
      n: number;
      seen: number | null;
      distance: number | null;
    }>(
      `SELECT model_version AS version, kind, COUNT(*) AS n, SUM(how = 'seen') AS seen,
              AVG(CASE WHEN kind = 'edited' THEN distance END) AS distance
         FROM feedback GROUP BY model_version, kind`,
    );
    const versions = new Map<number | null, VersionStats>();
    const at = (version: number | null) => {
      let stats = versions.get(version);
      if (!stats) {
        stats = { version, drafts: 0, used: 0, edited: 0, rejected: 0, notMe: 0, seen: 0, editDistance: null };
        versions.set(version, stats);
      }
      return stats;
    };
    for (const row of drafts) at(row.version).drafts = row.n;
    for (const row of events) {
      const stats = at(row.version);
      stats.seen += row.seen ?? 0;
      if (row.kind === 'used') stats.used = row.n;
      else if (row.kind === 'rejected') stats.rejected = row.n;
      else if (row.kind === 'not_me') stats.notMe = row.n;
      else {
        stats.edited = row.n;
        stats.editDistance = row.distance === null ? null : Math.round(row.distance * 10) / 10;
      }
    }
    return [...versions.values()].sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  }
}
