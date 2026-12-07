import type { FactCategory } from '@extension/storage';
import { routeMemory } from './route';
import type { MemoryKind } from './route';

/**
 * One "remember" front door (issue #142): a sentence goes, by plain code (./route.ts), to the store it belongs in.
 * Each store keeps its own duplicate check: a fact said twice, a person already known, the same note, a task already
 * on the board. The old tools (`person_note`, `save_to_knowledge`, `task_add`) still work as before.
 */

export interface RememberInput {
  text: string;
  // The caller's choice, when it made one; else code decides
  kind?: string | null;
  category: FactCategory;
  workspaceId: string | null;
  // What the user said in this conversation, in their own words
  userWords: string;
  via: 'chat' | 'voice';
}

export interface RememberDeps {
  fact: (input: {
    text: string;
    category: FactCategory;
    workspaceId: string | null;
    userWords: string;
    via: string;
  }) => Promise<string>;
  person: (input: {
    name: string;
    note: string;
    alias: string;
    email: string;
    workspaceId: string | null;
    userWords: string;
  }) => Promise<string>;
  note: (input: { text: string; workspaceId: string | null }) => Promise<string>;
  task: (input: { title: string; owner: string; due: string; workspaceId: string | null }) => Promise<string>;
}

const TASK_OPENER =
  /^(?:please\s+)?(?:remind me to|remind me|remember to|don'?t forget to|do not forget to|i (?:need|have|must|should|ought|want|'ve got|have got|gotta) to|i must|we (?:need|have|must|should) to|need to|have to|must|to-?do:?|to do:|task:)\s*/i;
const DUE =
  /\s+((?:by|on|before|until|this|next)\s+[^,.;]+|today|tomorrow|tonight|end of (?:the )?(?:day|week|month))[.!]?$/i;
const SOMEONE_TO = /^([A-Z][\p{L}-]*(?:\s+[A-Z][\p{L}-]*)?)\s+(?:needs? to|has to|have to|must|is to|should)\s+(.+)$/u;
const ASK_TO = /^(?:[Aa]sk|[Tt]ell|[Gg]et|[Rr]emind)\s+([A-Z][\p{L}-]*(?:\s+[A-Z][\p{L}-]*)?)\s+to\s+(.+)$/u;

/** A to-do sentence as a task: what to do, who does it, and when, in the words used. */
export function taskParts(sentence: string): { title: string; owner: string; due: string } {
  let text = sentence.replace(/\s+/g, ' ').trim();
  let owner = '';
  const someone = SOMEONE_TO.exec(text) ?? ASK_TO.exec(text);
  if (someone) {
    owner = someone[1];
    text = someone[2];
  } else {
    text = text.replace(TASK_OPENER, '');
  }
  let due = '';
  const when = DUE.exec(text);
  if (when && when.index > 0) {
    due = when[1];
    text = text.slice(0, when.index);
  }
  text = text.replace(/[.!]+$/, '').trim();
  return { title: text.charAt(0).toUpperCase() + text.slice(1), owner, due };
}

/**
 * A sentence about someone as a person note: the name it opens with, another name they go by ("goes by Nes"), an
 * email address in it, and the sentence itself as the one line about them when it says more than those.
 */
export function personParts(sentence: string): { name: string; note: string; alias: string; email: string } | null {
  const text = sentence.replace(/\s+/g, ' ').trim();
  const match = /^([A-Z][\p{L}-]*(?:'[A-Z][\p{L}-]+)?(?:\s+[A-Z][\p{L}-]*(?:'[A-Z][\p{L}-]+)?)?)(?=\s|'s|’s)/u.exec(
    text,
  );
  if (!match) return null;
  const alias =
    /\b(?:goes by|is also called|also called|aka)\s+([A-Z][\p{L}-]*(?:\s+[A-Z][\p{L}-]*)?)/u.exec(text)?.[1] ?? '';
  const email = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i.exec(text)?.[0] ?? '';
  const onlyNames = /^\S+(?:\s+\S+)?(?:'s|’s)?\s+(?:email|e-mail|address)\s+is\s+\S+$|\bgoes by\s+\S+$/i.test(text);
  return { name: match[1], note: onlyNames ? '' : text, alias, email };
}

/** Files a sentence where it belongs and says where it went. */
export async function rememberAnything(
  input: RememberInput,
  deps: RememberDeps,
): Promise<{ kind: MemoryKind; said: string }> {
  const text = input.text.replace(/\s+/g, ' ').trim();
  if (!text) return { kind: 'fact', said: 'Say what to remember.' };
  const kind = routeMemory(text, input.kind);
  switch (kind) {
    case 'task': {
      const parts = taskParts(text);
      return { kind, said: `On the task board: ${await deps.task({ ...parts, workspaceId: input.workspaceId })}` };
    }
    case 'note':
      return { kind, said: await deps.note({ text, workspaceId: input.workspaceId }) };
    case 'person': {
      const parts = personParts(text);
      // No name to file it under: it is about the user after all
      if (parts) {
        return {
          kind,
          said: await deps.person({ ...parts, workspaceId: input.workspaceId, userWords: input.userWords }),
        };
      }
      break;
    }
  }
  return {
    kind: 'fact',
    said: await deps.fact({
      text,
      category: input.category,
      workspaceId: input.workspaceId,
      userWords: input.userWords,
      via: input.via,
    }),
  };
}
