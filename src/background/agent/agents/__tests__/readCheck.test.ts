import { describe, expect, it, vi } from 'vitest';
import { enT } from '@src/background/skills/__tests__/en';
import { systemMessage, userMessage } from '@src/background/llm/messages';
import { mockChatModel, textResult } from '@src/background/llm/__tests__/mockModel';
import type { AgentContext } from '../../types';
import { ActionResult } from '../../types';
import type { BasePrompt } from '../../prompts/base';
import { PlannerAgent } from '../planner';
import { asksForRead, readThisTask } from '../readCheck';

vi.mock('@extension/i18n', () => ({ t: enT }));

const done = (final_answer: string) =>
  textResult(
    JSON.stringify({
      observation: '',
      challenges: '',
      reasoning: '',
      next_steps: '',
      web_task: true,
      done: true,
      final_answer,
    }),
  );

function plannerFor(task: string, history: { modelOutput: string; result: ActionResult[] }[] = []) {
  const { chatModel } = mockChatModel([
    done('They said it looks great.'),
    done('I could not find that: no chat was open.'),
  ]);
  const context = {
    controller: new AbortController(),
    options: { useVision: false, useVisionForPlanner: false },
    messageManager: { getMessages: () => [systemMessage('navigator'), userMessage(task)] },
    emitEvent: () => undefined,
    tasks: [task],
    history: { history },
    taskHistoryStart: 0,
    writeCheckUsed: false,
    readCheckUsed: false,
    isMidForm: () => false,
  } as unknown as AgentContext;
  const prompt = { getSystemMessage: () => systemMessage('planner') } as unknown as BasePrompt;
  return new PlannerAgent({ chatLLM: chatModel, context, prompt });
}

describe('a "done" for a task that asked to find, read or look something up', () => {
  it('reads which tasks ask for a read', () => {
    expect(asksForRead('find what they said about the launch')).toBe(true);
    expect(asksForRead('read the latest post on that page')).toBe(true);
    expect(asksForRead('check the group for any news')).toBe(true);
    expect(asksForRead('search for the invoice')).toBe(true);
    expect(asksForRead('summarise my emails')).toBe(true);
    expect(asksForRead('draft a reply to the open chat')).toBe(false);
    expect(asksForRead('send it to the team')).toBe(false);
    expect(asksForRead('my number is 555-1234')).toBe(false);
    expect(asksForRead('go ahead and look up the address')).toBe(true);
  });

  it('is planned again once when nothing was read or found, then taken as it is', async () => {
    const planner = plannerFor('find what they said about the launch');
    const first = await planner.execute();
    expect(first.result?.done).toBe(false);
    expect(first.result?.next_steps).toContain('has actually read, searched or extracted');
    const second = await planner.execute();
    expect(second.result?.done).toBe(true);
    expect(second.result?.final_answer).toContain('could not find');
  });

  it('is taken when a read action ran without an error', async () => {
    const history = [
      {
        modelOutput: JSON.stringify({ action: [{ whatsapp_read_chat: { chat: 'Team' } }] }),
        result: [new ActionResult({})],
      },
    ];
    const first = await plannerFor('find what they said about the launch', history).execute();
    expect(first.result?.done).toBe(true);
  });

  it('is not taken when the read action failed', () => {
    const history = [
      {
        modelOutput: JSON.stringify({ action: [{ whatsapp_read_chat: { chat: 'Team' } }] }),
        result: [new ActionResult({ error: 'the chat did not open' })],
      },
    ];
    const context = { history: { history }, taskHistoryStart: 0 };
    expect(readThisTask(context as never)).toBe(false);
  });

  it('does not count an action the step never ran', () => {
    const history = [
      {
        modelOutput: JSON.stringify({
          action: [{ click_element: { index: 1 } }, { cache_content: { content: 'hi' } }],
        }),
        result: [
          new ActionResult({ extractedContent: 'Clicked' }),
          new ActionResult({ extractedContent: 'Something new appeared after action 1 / 2' }),
        ],
      },
    ];
    const context = { history: { history }, taskHistoryStart: 0 };
    expect(readThisTask(context as never)).toBe(false);
  });

  it('leaves tasks that ask for no read alone', async () => {
    // Neither a read nor a write task, so neither self-check fires
    const first = await plannerFor('what did they say yesterday?').execute();
    expect(first.result?.done).toBe(true);
  });
});
