import type { ChatToolStep, InteractionView } from '@protocol';
import type { ChatLine } from '../chat';

/**
 * The chat's context pane (direction B, issue #419): what Ava used for her latest answer, the people and tasks the chat
 * touched, and what waits for his click. Read only from the chat's own tool steps and requests: nothing is guessed,
 * and an item a tool did not name is left out.
 */

export interface ContextItem {
  // Unique within its section
  key: string;
  title: string;
  detail: string;
}

export interface ChatContext {
  used: ContextItem[];
  people: ContextItem[];
  tasks: ContextItem[];
  waiting: ContextItem[];
}

const LIMIT = 6;

// What each reading tool is, in his words, for the "Used in this answer" cards
const SOURCES: Record<string, string> = {
  search_knowledge: 'Knowledge',
  recall: 'Her notes',
  read_inbox: 'Inbox',
  read_web_page: 'Web page',
  use_connector: 'Connector',
};
const PEOPLE = new Set(['find_people', 'find_contact']);
// set_task_status names no task in its answer, so it adds nothing here
const TASKS = new Set(['list_tasks']);

type Found = { title?: unknown; name?: unknown; text?: unknown; facts?: Record<string, unknown> };

/** The items a tool's answer names: `{ found: [...] }`, `{ task: {...} }` or a list. Anything else names none. */
export function foundIn(output: string): Found[] {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    // Ava Brain keeps a long answer cut short (1200 characters), so it no longer parses: its whole titles still count
    return [...output.matchAll(/"title":"((?:[^"\\]|\\.)*)"/g)].flatMap(match => {
      try {
        return [{ title: JSON.parse(`"${match[1]}"`) as string }];
      } catch {
        return [];
      }
    });
  }
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const list = Array.isArray(value)
    ? value
    : Array.isArray(record?.found)
      ? record.found
      : record?.task && typeof record.task === 'object'
        ? [record.task]
        : [];
  return list.filter((item): item is Found => Boolean(item) && typeof item === 'object');
}

const nameOf = (item: Found) =>
  typeof item.title === 'string' && item.title.trim()
    ? item.title.trim()
    : typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : null;

const fact = (item: Found, key: string) => {
  const value = item.facts?.[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
};

// One field of the step's input, when it is a string
function inputField(step: ChatToolStep, key: string): string | null {
  try {
    const value = (JSON.parse(step.input) as Record<string, unknown>)[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

// A web page's address from the step's input, shown without its scheme
const pageOf = (step: ChatToolStep) => inputField(step, 'url')?.replace(/^https?:\/\//, '') ?? null;

// What is known about a person: the first line of their card that is not their contacts, cut short
function aboutOf(item: Found): string {
  const line =
    typeof item.text === 'string'
      ? item.text.split('\n').find(row => row.trim() && !row.startsWith('Contacts: '))
      : null;
  if (!line) return 'Person';
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line.trim();
}

function add(list: ContextItem[], item: Omit<ContextItem, 'key'>) {
  if (list.length >= LIMIT || list.some(other => other.title === item.title)) return;
  list.push({ key: item.title, ...item });
}

function usedBy(step: ChatToolStep, used: ContextItem[]) {
  const source = SOURCES[step.name];
  if (!source || !step.ok) return;
  if (step.name === 'read_web_page') {
    const page = pageOf(step);
    if (page) add(used, { title: page, detail: source });
    return;
  }
  for (const item of foundIn(step.output)) {
    const title = nameOf(item);
    if (title) add(used, { title, detail: fact(item, 'kind') ? `${source} · ${fact(item, 'kind')}` : source });
  }
}

/** The pane's sections for these lines and this chat's requests. Newest first within each. */
export function chatContext(lines: ChatLine[], requests: InteractionView[]): ChatContext {
  const used: ContextItem[] = [];
  const people: ContextItem[] = [];
  const tasks: ContextItem[] = [];
  const answers = lines.filter(
    (line): line is Extract<ChatLine, { role: 'ava' }> => line.role === 'ava' && Boolean(line.tools?.length),
  );
  // "This answer" is the newest one that read anything (a later one may only have looked up a contact)
  const reading = [...answers].reverse().find(line => line.tools?.some(step => step.ok && step.name in SOURCES));
  for (const step of reading?.tools ?? []) usedBy(step, used);
  for (const line of [...answers].reverse()) {
    for (const step of [...(line.tools ?? [])].reverse()) {
      if (!step.ok) continue;
      if (PEOPLE.has(step.name)) {
        for (const item of foundIn(step.output)) {
          const title = nameOf(item);
          if (title) add(people, { title, detail: aboutOf(item) });
        }
      } else if (step.name === 'add_task') {
        // Its answer names no title: the title is what Ava asked with
        const title = inputField(step, 'title');
        if (title) add(tasks, { title, detail: 'Added by Ava · To do' });
      } else if (TASKS.has(step.name)) {
        for (const item of foundIn(step.output)) {
          const title = nameOf(item);
          if (title) add(tasks, { title, detail: taskState(fact(item, 'status')) });
        }
      }
    }
  }
  const waiting = requests
    .filter(request => request.status === 'open')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, LIMIT)
    .map(request => ({
      key: request.id,
      title: request.approval?.card?.ask ?? request.approval?.action.split('\n')[0] ?? 'Ava has a question',
      detail: 'Waits for your click',
    }));
  return { used, people, tasks, waiting };
}

function taskState(status: string | null): string {
  if (status === 'doing') return 'Ava · working on it';
  if (status === 'done') return 'Done';
  return status === 'todo' || status === null ? 'To do' : status;
}

/** Nothing to show in any section. */
export const contextEmpty = (context: ChatContext) =>
  !context.used.length && !context.people.length && !context.tasks.length && !context.waiting.length;

const PANE_KEY = 'ava-chat-context';

/** The pane is open unless he closed it; kept across restarts. */
export function contextPaneOpen(storage: Pick<Storage, 'getItem'> = localStorage): boolean {
  try {
    return storage.getItem(PANE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function keepContextPane(open: boolean, storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(PANE_KEY, open ? '1' : '0');
  } catch {
    // A full or closed storage only forgets the choice
  }
}
