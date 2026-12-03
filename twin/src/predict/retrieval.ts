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

export function clusterReplies(hits: Hit[]): { text: string; score: number; votes: number; sim: number }[] {
  const clusters: {
    text: string;
    plain: string;
    grams: Set<string>;
    miss: number;
    votes: number;
    top: number;
    sim: number;
  }[] = [];
  for (const hit of hits) {
    const plain = sameWords(hit.pair.reply);
    const grams = trigrams(hit.pair.reply);
    const cluster = clusters.find(each => each.plain === plain || dice(each.grams, grams) >= SAME_REPLY);
    if (cluster) {
      cluster.miss *= 1 - hit.score;
      cluster.votes += 1;
      cluster.sim = Math.max(cluster.sim, hit.sim);
    } else
      clusters.push({
        text: hit.pair.reply,
        plain,
        grams,
        miss: 1 - hit.score,
        votes: 1,
        top: hit.score,
        sim: hit.sim,
      });
  }
  return clusters
    .map(cluster => ({ text: cluster.text, score: 1 - cluster.miss, votes: cluster.votes, sim: cluster.sim }))
    .sort((a, b) => b.score - a.score);
}

export const retrieval: Predictor = {
  name: 'retrieval',
  async predict(input: PredictInput): Promise<Candidate[]> {
    // What the user wants said is new content: their past replies cannot hold it
    if (input.ask) return [];
    const close = input.hits.filter(hit => {
      if (hit.sim < MIN_SIM) return false;
      const short = words(hit.pair.reply).length <= REUSABLE_WORDS;
      // What was said to someone else is said again only when it is how the user talks: a short phrase with no
      // number in it that they have used with more than one person. Anything else was about that person
      if (hit.pair.personId !== input.personId) return short && hit.pair.spread >= 2 && !/\d/.test(hit.pair.reply);
      return short || hit.sim >= NEAR_SAME;
    });
    return clusterReplies(close)
      .filter(cluster => cluster.votes >= 2 || cluster.sim >= ALONE_SIM)
      .slice(0, 3)
      .map(cluster => ({ text: cluster.text, predictor: 'retrieval', score: cluster.score }));
  },
};
