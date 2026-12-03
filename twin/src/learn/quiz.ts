import type { Db } from '../store/db';
import { sameWords, words } from '../text';
import { TwinError } from '../types';
import type { Predict } from '../predict/predict';

/**
 * The blind quiz (docs/twin/evaluation.md): a message someone sent, and two replies in a random order, the one the
 * user really wrote and the twin's draft. The user picks theirs. When they cannot tell, the twin works. A round is
 * fair: the real pair is hidden from the draft, and a draft that came out identical is counted, not asked.
 */

export interface QuizRound {
  id: number;
  incoming: string;
  first: string;
  second: string;
}

export interface QuizStats {
  asked: number;
  // Wrong picks: the user took the twin's draft for their own
  fooled: number;
  // Drafts that came out the same as the real reply (not asked)
  exact: number;
  rate: number | null;
  // 95% interval for the rate (Wilson)
  low: number | null;
  high: number | null;
  byVersion: { version: number | null; asked: number; fooled: number; rate: number | null }[];
}

const REPLY_WORDS_MIN = 2;
const REPLY_WORDS_MAX = 60;
const TRIES = 12;

export function wilson(hits: number, total: number): { low: number; high: number } | null {
  if (!total) return null;
  const z = 1.96;
  const p = hits / total;
  const denominator = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

export class Quiz {
  constructor(
    private readonly db: Db,
    private readonly predict: Predict,
    private readonly random: () => number,
  ) {}

  /** The next round, or null when there is nothing fair left to ask. A round left unanswered is asked again; a skipped one is not. */
  async next(): Promise<QuizRound | null> {
    const open = this.db.get<{ id: number; incoming: string; real: string; draft: string; real_first: number }>(
      'SELECT id, incoming, real, draft, real_first FROM quiz_rounds WHERE answer IS NULL ORDER BY id DESC LIMIT 1',
    );
    if (open) return round(open);
    const pool = this.db.all<{ id: number; person_id: number; incoming: string; reply: string }>(
      `SELECT pairs.id, pairs.person_id, pairs.incoming, pairs.reply FROM pairs
         JOIN people ON people.id = pairs.person_id
        WHERE pairs.origin = 'history' AND people.never = 0
          AND pairs.id NOT IN (SELECT pair_id FROM quiz_rounds)
        ORDER BY pairs.at DESC LIMIT 400`,
    );
    const fair = pool.filter(pair => {
      const count = words(pair.reply).length;
      return count >= REPLY_WORDS_MIN && count <= REPLY_WORDS_MAX && !pair.reply.includes('\n');
    });
    for (let attempt = 0; attempt < TRIES && fair.length; attempt += 1) {
      const [pair] = fair.splice(Math.floor(this.random() * fair.length), 1);
      const draft = await this.predict.reply(
        { person: pair.person_id, incoming: pair.incoming },
        { exclude: new Set([pair.id]), keep: false },
      );
      const best = draft.candidates[0];
      if (!best) continue;
      const exact = sameWords(best.text) === sameWords(pair.reply);
      const realFirst = this.random() < 0.5 ? 1 : 0;
      const id = this.db.run(
        `INSERT INTO quiz_rounds (pair_id, person_id, incoming, real, draft, real_first, predictor, model_version, answer, correct, asked_at, answered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        pair.id,
        pair.person_id,
        pair.incoming,
        pair.reply,
        best.text,
        realFirst,
        best.predictor,
        draft.version,
        exact ? 'exact' : null,
        this.db.now(),
        exact ? this.db.now() : null,
      ).id;
      if (!exact)
        return round({ id, incoming: pair.incoming, real: pair.reply, draft: best.text, real_first: realFirst });
    }
    return null;
  }

  answer(id: number, pick: 'first' | 'second'): { correct: boolean; real: string; draft: string } {
    const row = this.db.get<{ id: number; real: string; draft: string; real_first: number; answer: string | null }>(
      'SELECT id, real, draft, real_first, answer FROM quiz_rounds WHERE id = ?',
      id,
    );
    if (!row) throw new TwinError('not_found', 'That round is not kept any more.');
    if (row.answer !== null) throw new TwinError('invalid', 'That round was already answered.');
    const correct = (pick === 'first') === (row.real_first === 1);
    this.db.run(
      'UPDATE quiz_rounds SET answer = ?, correct = ?, answered_at = ? WHERE id = ?',
      pick,
      correct ? 1 : 0,
      this.db.now(),
      id,
    );
    return { correct, real: row.real, draft: row.draft };
  }

  /** A round the user would rather not judge: it is not counted, and that reply is not asked about again. */
  skip(id: number): void {
    const row = this.db.get<{ answer: string | null }>('SELECT answer FROM quiz_rounds WHERE id = ?', id);
    if (!row) throw new TwinError('not_found', 'That round is not kept any more.');
    if (row.answer !== null) throw new TwinError('invalid', 'That round was already answered.');
    this.db.run("UPDATE quiz_rounds SET answer = 'skipped', answered_at = ? WHERE id = ?", this.db.now(), id);
  }

  stats(): QuizStats {
    const rows = this.db.all<{ version: number | null; asked: number; fooled: number }>(
      `SELECT model_version AS version, COUNT(*) AS asked, SUM(1 - correct) AS fooled
         FROM quiz_rounds WHERE answer IN ('first', 'second') GROUP BY model_version ORDER BY model_version DESC`,
    );
    const asked = rows.reduce((sum, row) => sum + row.asked, 0);
    const fooled = rows.reduce((sum, row) => sum + row.fooled, 0);
    const interval = wilson(fooled, asked);
    return {
      asked,
      fooled,
      exact: this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM quiz_rounds WHERE answer = 'exact'")?.n ?? 0,
      rate: asked ? fooled / asked : null,
      low: interval?.low ?? null,
      high: interval?.high ?? null,
      byVersion: rows.map(row => ({ ...row, rate: row.asked ? row.fooled / row.asked : null })),
    };
  }
}

const round = (row: { id: number; incoming: string; real: string; draft: string; real_first: number }): QuizRound => ({
  id: row.id,
  incoming: row.incoming,
  first: row.real_first ? row.real : row.draft,
  second: row.real_first ? row.draft : row.real,
});
