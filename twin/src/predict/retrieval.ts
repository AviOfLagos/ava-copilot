import { dice, sameWords, trigrams, words } from '../text';
import type { Hit } from '../voice/index';
import type { Candidate, PredictInput, Predictor } from './types';

/**
 * The no-model predictor: what the user actually answered in moments like this one, as Smart Reply chooses among
 * real replies instead of writing one. It proposes only when a past moment is close, and only a reply short enough
 * to be said again; a long answer belonged to its own moment.
 */

// Below this, the moment is not alike enough to suggest anything
export const MIN_SIM = 0.42;
// A longer past reply is offered only when the moment is nearly the same
const REUSABLE_WORDS = 8;
const NEAR_SAME = 0.8;
// One lone look-alike moment is offered only when it is this close
const ALONE_SIM = 0.6;
const SAME_REPLY = 0.75;

/**
 * Whether a reply said to someone else may be said again, or shown as how the user talks: a short phrase with no
 * number in it that they have used with more than one person. Anything else was about that person.
 */
export const sharedPhrase = (reply: string, spread: number): boolean =>
  spread >= 2 && words(reply).length <= REUSABLE_WORDS && !/\d/.test(reply);

// With a correction for this very moment, what history would have said is at most this good
const OVERRULED = 0.5;

export function clusterReplies(
  hits: Hit[],
  personId: number | null = null,
): { text: string; score: number; votes: number; sim: number; corrected: boolean }[] {
  const clusters: {
    text: string;
    plain: string;
    grams: Set<string>;
    miss: number;
    votes: number;
    top: number;
    sim: number;
    corrected: boolean;
  }[] = [];
  for (const hit of hits) {
    const plain = sameWords(hit.pair.reply);
    const grams = trigrams(hit.pair.reply);
    // The user said "here I would say this" to this person, for a moment that is nearly this one
    const corrected =
      hit.pair.origin === 'feedback' && hit.sim >= NEAR_SAME && personId !== null && hit.pair.personId === personId;
    const cluster = clusters.find(each => each.plain === plain || dice(each.grams, grams) >= SAME_REPLY);
    if (cluster) {
      cluster.miss *= 1 - hit.score;
      cluster.votes += 1;
      cluster.sim = Math.max(cluster.sim, hit.sim);
      if (corrected) {
        cluster.corrected = true;
        cluster.text = hit.pair.reply;
      }
    } else
      clusters.push({
        text: hit.pair.reply,
        plain,
        grams,
        miss: 1 - hit.score,
        votes: 1,
        top: hit.score,
        sim: hit.sim,
        corrected,
      });
  }
  // However often history said something else, the user's own word for this moment comes first
  const overruled = clusters.some(cluster => cluster.corrected);
  return clusters
    .map(cluster => ({
      text: cluster.text,
      score: cluster.corrected ? 1 : overruled ? Math.min(1 - cluster.miss, OVERRULED) : 1 - cluster.miss,
      votes: cluster.votes,
      sim: cluster.sim,
      corrected: cluster.corrected,
    }))
    .sort((a, b) => b.score - a.score);
}

export const retrieval: Predictor = {
  name: 'retrieval',
  async predict(input: PredictInput): Promise<Candidate[]> {
    // What the user wants said is new content: their past replies cannot hold it
    if (input.ask) return [];
    const close = input.hits.filter(hit => {
      if (hit.sim < MIN_SIM) return false;
      // What was said to someone else is said again only when it is how the user talks
      if (hit.pair.personId !== input.personId) return sharedPhrase(hit.pair.reply, hit.pair.spread);
      return words(hit.pair.reply).length <= REUSABLE_WORDS || hit.sim >= NEAR_SAME;
    });
    return clusterReplies(close, input.personId)
      .filter(cluster => cluster.corrected || cluster.votes >= 2 || cluster.sim >= ALONE_SIM)
      .slice(0, 3)
      .map(cluster => ({ text: cluster.text, predictor: 'retrieval', score: cluster.score }));
  },
};
