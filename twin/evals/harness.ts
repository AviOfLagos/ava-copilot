import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTwin } from '../src/index';
import type { PersonView, TextGenerator, Twin } from '../src/index';
import { nameKey, normalizePhone } from '../src/text';
import { buildCorpus } from './corpus';
import type { Account, Corpus } from './corpus';

/**
 * A twin that has read the made-up corpus, and the bridge between the corpus's truth and what the twin holds
 * (docs/twin/evaluation.md). Every metric starts from one of these.
 */

export interface World {
  corpus: Corpus;
  twin: Twin;
  dir: string;
  // What the host's model was asked, when one is plugged in
  prompts: { system: string; user: string }[];
  setGenerator(generator: TextGenerator | null): void;
  close(): void;
}

export const DIAL = '234';

export async function buildWorld(options: { seed?: number; people?: number; scale?: number } = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'twin-eval-'));
  const corpus = buildCorpus(dir, options);
  let generator: TextGenerator | null = null;
  const prompts: World['prompts'] = [];
  const twin = openTwin({
    file: ':memory:',
    now: () => corpus.now,
    random: (() => {
      let state = 11;
      return () => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
      };
    })(),
    generator: () =>
      generator && {
        local: generator.local,
        write: async (prompt, signal) => {
          prompts.push(prompt);
          return generator!.write(prompt, signal);
        },
      },
  });
  twin.settings.set({ enabled: true, dialCode: DIAL });
  await twin.sources.add(corpus.paths.contacts);
  await twin.sources.add(corpus.paths.whatsapp);
  await twin.sources.add(corpus.paths.instagram);
  return {
    corpus,
    twin,
    dir,
    prompts,
    setGenerator: next => {
      generator = next;
    },
    close: () => {
      twin.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const accountKey = (account: Pick<Account, 'platform' | 'kind' | 'value'>) => {
  const value =
    account.kind === 'phone'
      ? normalizePhone(account.value, DIAL)
      : account.kind === 'name'
        ? nameKey(account.value)
        : account.value.toLowerCase();
  return `${account.platform}|${account.kind}|${value}`;
};

export function allPeople(twin: Twin): PersonView[] {
  return twin.people.list({ limit: 100_000 }).people;
}

/** For each account the corpus wrote, the twin's person that holds it (null when the twin has no such handle). */
export function placed(world: World): { account: Account; twinPerson: number | null }[] {
  const owner = new Map<string, number>();
  for (const person of allPeople(world.twin)) {
    for (const handle of person.handles) owner.set(`${handle.platform}|${handle.kind}|${handle.value}`, person.id);
  }
  return world.corpus.accounts.map(account => ({ account, twinPerson: owner.get(accountKey(account)) ?? null }));
}

/** The twin's person for one of the corpus's people: the one holding the chat the user writes to them in. */
export function twinPersonOf(world: World, truePerson: number): number | null {
  const mine = placed(world).filter(each => each.account.person === truePerson && each.twinPerson !== null);
  const chat =
    mine.find(each => each.account.platform === 'whatsapp') ??
    mine.find(each => each.account.kind === 'name') ??
    mine[0];
  return chat?.twinPerson ?? null;
}

/** Answers "same person?" questions one at a time from the truth, as a careful user would. Returns how many it took. */
export function answerQuestions(world: World): { asked: number; same: number } {
  let asked = 0;
  let same = 0;
  for (let turn = 0; turn < 2000; turn += 1) {
    const [question] = world.twin.people.questions(1);
    if (!question) break;
    const truth = new Map<number, Set<number>>();
    for (const each of placed(world)) {
      if (each.twinPerson === null) continue;
      truth.set(each.twinPerson, (truth.get(each.twinPerson) ?? new Set()).add(each.account.person));
    }
    const a = truth.get(question.a.id) ?? new Set<number>();
    const b = truth.get(question.b.id) ?? new Set<number>();
    const yes = [...a].some(id => b.has(id));
    asked += 1;
    if (yes) same += 1;
    world.twin.people.answer(question.id, yes ? 'same' : 'different');
  }
  return { asked, same };
}
