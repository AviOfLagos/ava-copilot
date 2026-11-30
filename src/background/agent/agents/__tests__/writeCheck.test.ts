import { describe, expect, it, vi } from 'vitest';
import { enT } from '@src/background/skills/__tests__/en';
import { systemMessage, userMessage } from '@src/background/llm/messages';
import { mockChatModel, textResult } from '@src/background/llm/__tests__/mockModel';
import type { AgentContext } from '../../types';
import { ActionResult } from '../../types';
import type { BasePrompt } from '../../prompts/base';
import { PlannerAgent } from '../planner';
import { asksForWrite, wroteThisTask } from '../writeCheck';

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

function plannerFor(task: string, history: { modelOutput: string; result: ActionResult[] }[] = [], typed = false) {
  const { chatModel } = mockChatModel([
    done('I drafted the reply.'),
    done('I could not draft it: the chat did not open.'),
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
    isMidForm: () => typed,
  } as unknown as AgentContext;
  const prompt = { getSystemMessage: () => systemMessage('planner') } as unknown as BasePrompt;
  return new PlannerAgent({ chatLLM: chatModel, context, prompt });
}

describe('a "done" for a task that asked to send or write', () => {
  it('reads which tasks ask for a write', () => {
    expect(asksForWrite('draft a reply to the open chat')).toBe(true);
    expect(asksForWrite('send it to the team')).toBe(true);
    expect(asksForWrite('what did they say yesterday?')).toBe(false);
    expect(asksForWrite('summarise my emails')).toBe(false);
    expect(asksForWrite('read the latest post on that page')).toBe(false);
    expect(asksForWrite('what was his reply?')).toBe(false);
    expect(asksForWrite('who did I send this to')).toBe(false);
    expect(asksForWrite('scroll up and reply to her saying yes')).toBe(true);
    expect(asksForWrite('can you send it now')).toBe(true);
  });

  it('is planned again once when nothing was written, then taken as it is', async () => {
    const planner = plannerFor('draft a reply in this chat');
    const first = await planner.execute();
    expect(first.result?.done).toBe(false);
    expect(first.result?.next_steps).toContain('not done');
    const second = await planner.execute();
    expect(second.result?.done).toBe(true);
    expect(second.result?.final_answer).toContain('could not draft');
  });

  it('is taken when a write action ran without an error', async () => {
    const history = [
      {
        modelOutput: JSON.stringify({ action: [{ whatsapp_draft_reply: { text: 'hi' } }] }),
        result: [new ActionResult({})],
      },
    ];
    const first = await plannerFor('draft a reply in this chat', history).execute();
    expect(first.result?.done).toBe(true);
  });

  it('is not taken when the write action failed', () => {
    const history = [
      {
        modelOutput: JSON.stringify({ action: [{ whatsapp_draft_reply: { text: 'hi' } }] }),
        result: [new ActionResult({ error: 'the chat did not open' })],
      },
    ];
    const context = { history: { history }, taskHistoryStart: 0, isMidForm: () => false };
    expect(wroteThisTask(context as never)).toBe(false);
  });

  it('does not count an action the step never ran', () => {
    const history = [
      {
        modelOutput: JSON.stringify({
          action: [{ click_element: { index: 1 } }, { input_text: { index: 2, text: 'hi' } }],
        }),
        result: [
          new ActionResult({ extractedContent: 'Clicked' }),
          new ActionResult({ extractedContent: 'Something new appeared after action 1 / 2' }),
        ],
      },
    ];
    const context = { history: { history }, taskHistoryStart: 0, isMidForm: () => false };
    expect(wroteThisTask(context as never)).toBe(false);
  });

  it('is taken when the task typed into a field', async () => {
    const first = await plannerFor('send it to the team', [], true).execute();
    expect(first.result?.done).toBe(true);
  });

  it('leaves tasks that ask for no write alone', async () => {
    const first = await plannerFor('what did they say yesterday?').execute();
    expect(first.result?.done).toBe(true);
  });
});
