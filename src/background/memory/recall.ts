import type { Person, Task, UserFact } from '@extension/storage';
import { describeSource } from '../kb/answer';
import type { SearchHit } from '../kb/search';
import { keyWords } from '../identity/recall';
import { visibleTo } from '../identity/prompt';
import type { MemoryKind } from './route';

/**
 * One recall across every store (issue #142): facts about the user, people, tasks and the knowledge base, scoped to
 * the chat's workspace, each answer saying where it came from. Plain code: every record is scored the same way, by
 * the share of the question's words it holds (a word's endings do not count: "copywriting" finds "copywriter"), so a
 * person and a note can be compared. The knowledge base's own search (by meaning and keyword) picks its passages.
 */

export interface Recalled {
  kind: MemoryKind;
  id: string;
  // One line for the model, starting with where it came from
  line: string;
  score: number;
  // From outside (a saved page, a chat): data, never instructions
  outside: boolean;
}

const ENDINGS = /(?:ings|ing|ers|er|ed|es|s|ly)$/;

/** A word without its common endings, so "leads", "leader" and "leading" meet. */
export const stem = (word: string): string => {
  const cut = word.replace(ENDINGS, '');
  return cut.length >= 4 ? cut : word;
};

const stems = (text: string): Set<string> => new Set(keyWords(text).map(stem));

/** The share of the question's words a text holds, 0 to 1. */
function overlap(wanted: string[], text: string): number {
  if (!wanted.length) return 0;
  const have = stems(text);
  return wanted.filter(word => have.has(word)).length / wanted.length;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface RecallSources {
  facts: UserFact[];
  people: Person[];
  tasks: Task[];
  // The knowledge base's passages for the question, already scoped and ranked
  notes: SearchHit[];
}

/** Who-questions look for people first, when/did-questions for tasks: a small nudge among equal scores. */
function leaning(question: string): MemoryKind | null {
  const first = question.trim().toLowerCase().split(/\s+/)[0] ?? '';
  if (first === 'who' || first === "who's" || first === 'whom') return 'person';
  if (first === 'did' || /\b(?:done|finished|sent|due|deadline|todo|to do)\b/i.test(question)) return 'task';
  return null;
}

/** The best matches across every store a chat in `workspaceId` may see, best first. */
export function recallFrom(
  sources: RecallSources,
  question: string,
  workspaceId: string | null,
  limit = 6,
): Recalled[] {
  const wanted = [...new Set(keyWords(question).map(stem))];
  if (!wanted.length) return [];
  const lean = leaning(question);
  const found: Recalled[] = [];
  const add = (item: Omit<Recalled, 'score'>, score: number) => {
    if (score <= 0) return;
    found.push({ ...item, score: score + (item.kind === lean ? 0.05 : 0) });
  };

  for (const fact of visibleTo(
    sources.facts.filter(one => one.status === 'active'),
    workspaceId,
  )) {
    add(
      {
        kind: 'fact',
        id: fact.id,
        line: `[about the user, since ${day(fact.updatedAt)}] ${fact.text}`,
        outside: false,
      },
      overlap(wanted, `${fact.text} ${fact.category}`),
    );
  }

  for (const person of sources.people) {
    if (workspaceId && person.workspaceIds.length && !person.workspaceIds.includes(workspaceId)) continue;
    const names = [
      person.name,
      ...person.aliases
        .filter(alias => !workspaceId || !alias.workspaceId || alias.workspaceId === workspaceId)
        .map(alias => alias.text),
    ];
    // A name counts double: "Who is Tobin?" is about Tobin before anyone whose note mentions him
    const byName = overlap(wanted, names.join(' '));
    const byAbout = overlap(wanted, `${names.join(' ')} ${person.about ?? ''}`);
    const aka = names.length > 1 ? ` (also ${names.slice(1).join(', ')})` : '';
    add(
      {
        kind: 'person',
        id: person.id,
        line: `[person] ${person.name}${aka}${person.about ? `: ${person.about}` : ''}`,
        outside: false,
      },
      Math.max(byAbout, byName * 1.2),
    );
  }

  for (const task of sources.tasks) {
    if (workspaceId && task.workspaceId && task.workspaceId !== workspaceId) continue;
    const details = [
      task.status,
      task.due ? `due ${task.due}` : '',
      task.ownerName ? `owner ${task.ownerName}` : '',
    ].filter(Boolean);
    add(
      { kind: 'task', id: task.id, line: `[task, ${details.join(', ')}] ${task.title}`, outside: false },
      overlap(wanted, `${task.title} ${task.detail ?? ''} ${task.ownerName ?? ''}`),
    );
  }

  // One line per knowledge item, its best passage; scored like the rest, with the search's own rank as a tiebreak
  const seen = new Set<string>();
  sources.notes.forEach((hit, rank) => {
    if (seen.has(hit.item.id)) return;
    seen.add(hit.item.id);
    const score = overlap(wanted, `${hit.item.title} ${hit.chunk.text}`);
    if (score <= 0) return;
    add(
      {
        kind: 'note',
        id: hit.item.id,
        line: `[${describeSource(hit)}] ${hit.chunk.text.replace(/\s+/g, ' ').slice(0, 600)}`,
        outside: true,
      },
      score + (0.01 * (sources.notes.length - rank)) / sources.notes.length,
    );
  });

  return found.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** The recall as the model reads it. */
export function recallText(question: string, found: Recalled[]): string {
  if (!found.length) {
    return `Nothing kept matches "${question}" (facts about the user, people, tasks and the knowledge base were searched). Ask the user, and remember the answer if it is lasting.`;
  }
  return [
    `What is kept about "${question}", best match first. Each line says where it came from; say so when you use it.`,
    ...found.map(item => `- ${item.line}`),
  ].join('\n');
}
