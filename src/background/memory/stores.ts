import { aboutYouStore, peopleStore, taskStore } from '@extension/storage';
import { wrapUntrustedContent } from '../agent/messages/utils';
import { supportedByUser } from '../identity/facts';
import { rememberFact } from '../identity/memory';
import { isSelfName } from '../people/owner';
import type { MemoryScope } from '../kb/scope';
import { getKnowledgeBase } from '../kb/shared';
import { personNote } from '../people/note';
import { taskAdd } from '../tasks/tools';
import { recallFrom, recallText } from './recall';
import type { RememberDeps } from './remember';

/** The real stores behind `remember` (./remember.ts), for a chat (its thread id) or the voice conversation. */
export function rememberDeps(source: { kind: 'chat' | 'voice'; id?: string }): RememberDeps {
  return {
    fact: input => rememberFact(input),
    person: input =>
      personNote({
        name: input.name,
        note: input.note || undefined,
        alias: input.alias || undefined,
        email: input.email || undefined,
        workspaceId: input.workspaceId,
        userWords: input.userWords,
      }),
    note: async input => {
      const kb = getKnowledgeBase();
      if (!kb) return 'The knowledge base is not available.';
      const item = await kb.saveNote(input.text, undefined, input.workspaceId);
      return `Kept in the knowledge base as "${item.title}"; search_knowledge or recall finds it.`;
    },
    isOwner: async name => {
      if (isSelfName(name)) return true;
      const wanted = name.toLowerCase();
      // The name facts ("Is called Remi Quill") say who the user is
      return (await aboutYouStore.getState()).facts.some(
        fact => fact.category === 'name' && fact.text.toLowerCase().includes(wanted),
      );
    },
    ownWords: supportedByUser,
    task: input =>
      taskAdd(
        taskStore,
        { workspaceId: input.workspaceId, by: 'ava', source, wrap: text => wrapUntrustedContent(text) },
        { title: input.title, owner: input.owner, due: input.due },
      ),
  };
}

// The newest this many tasks are searched: enough for a busy board, small enough to score at once
const TASKS_SEARCHED = 1000;

/** What every store keeps about a question, for a chat in `workspaceId`, as the model reads it. */
export async function recallEverything(
  question: string,
  workspaceId: string | null,
  scope: MemoryScope,
): Promise<string> {
  const kb = getKnowledgeBase();
  const [state, people, tasks, notes] = await Promise.all([
    aboutYouStore.getState(),
    peopleStore.list(),
    // The store lists oldest first: the newest are at the end
    taskStore.list(workspaceId ? { workspaceId } : {}).then(list => list.slice(-TASKS_SEARCHED)),
    kb ? kb.search(question, 6, scope).catch(() => []) : Promise.resolve([]),
  ]);
  // A chat in a workspace also sees the tasks in none
  const loose = workspaceId ? (await taskStore.list({ workspaceId: null })).slice(-TASKS_SEARCHED) : [];
  return recallText(
    question,
    recallFrom({ facts: state.facts, people, tasks: [...tasks, ...loose], notes }, question, workspaceId),
  );
}
