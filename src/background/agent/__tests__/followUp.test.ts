import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: async () => ({}), set: async () => undefined, onChanged: { addListener: () => undefined } },
    },
    i18n: { getMessage: (key: string) => key },
  });
});
vi.mock('@src/background/reader/reader', async importOriginal => ({
  ...((await importOriginal()) as object),
  needsVision: async () => false,
}));

const { AgentContext, ActionResult } = await import('../types');
const { NavigatorAgent, NavigatorActionRegistry } = await import('../agents/navigator');
const { Executor } = await import('../executor');
const { default: MessageManager } = await import('../messages/service');
const { systemMessage, userMessage } = await import('@src/background/llm/messages');
import type { ModelMessage } from '@src/background/llm/types';

/**
 * A follow-up typed after a turn that ended on the planner's "done" (30 Nov): that turn left its page-state message
 * last, flagged as added, so the next step added no fresh state and then removed "the last user message" — the
 * user's new instruction. From step 2 on the model never saw it.
 */
function setup() {
  const messageManager = new MessageManager();
  messageManager.initTaskMessages(systemMessage('system prompt'), 'read my last chat');
  const browserContext = {
    getCachedState: async () => ({ url: 'https://example.com', title: 'Example', tabs: [] }),
  };
  const context = new AgentContext(
    'thread-1',
    browserContext as never,
    messageManager,
    { emit: async () => undefined } as never,
    {},
  );
  let page = 0;
  const seen: ModelMessage[][] = [];
  const navigator = new NavigatorAgent(new NavigatorActionRegistry([]), {
    chatLLM: {} as never,
    context,
    prompt: { getUserMessage: async () => userMessage(`[page state ${++page}]`) } as never,
  });
  const internals = navigator as unknown as Record<string, unknown>;
  internals.invoke = async (messages: ModelMessage[]) => {
    seen.push(messages);
    return { current_state: { next_goal: 'scroll' }, action: [{ scroll_up: {} }] };
  };
  internals.doMultiAction = async () => [new ActionResult({ extractedContent: 'Scrolled' })];
  // Executor.addFollowUpTask on the parts it uses
  const executor = { tasks: ['read my last chat'], context } as unknown as InstanceType<typeof Executor>;
  return { messageManager, context, navigator, executor, seen };
}

const text = (messages: ModelMessage[]) => JSON.stringify(messages);

describe('a follow-up after a turn the planner finished', () => {
  it('stays in the prompt on step 2 and later', async () => {
    const { messageManager, context, navigator, executor, seen } = setup();

    // Turn 1: one step, then the planner reads a fresh page state and says "done"; that state stays last
    context.startTask();
    await navigator.execute();
    await navigator.addStateMessageToMemory();
    expect(context.stateMessageAdded).toBe(true);

    // Turn 2: the follow-up
    Executor.prototype.addFollowUpTask.call(executor, 'scroll up to yesterday');
    context.startTask();
    for (let step = 0; step < 3; step++) await navigator.execute();

    expect(seen).toHaveLength(4);
    for (const input of seen.slice(1)) expect(text(input)).toContain('scroll up to yesterday');
    expect(text(messageManager.getMessages())).toContain('scroll up to yesterday');
    // Each step saw a fresh page state, not the one turn 1 ended on
    expect(text(seen[1])).toContain('[page state 3]');
    expect(text(seen[1])).not.toContain('[page state 2]');
  });

  it('never removes a message that is not the page state', () => {
    const { messageManager } = setup();
    messageManager.addNewTask('do not lose me');
    expect(messageManager.removeLastStateMessage()).toBe(false);
    expect(text(messageManager.getMessages())).toContain('do not lose me');
  });
});
