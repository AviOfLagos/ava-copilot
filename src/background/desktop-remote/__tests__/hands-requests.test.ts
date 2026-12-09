import { describe, expect, it, vi } from 'vitest';
import type { ConfirmRequest, ThreadMessage, ThreadRecord } from '@extension/storage';
import type { BrowserRequestSettled } from '@src/shared/lib/protocol/companion';
import { BrowserHandsWorker, DEFAULT_HANDS_STATE, requestFor } from '../hands';
import type { HandsState } from '../hands';

const TASK = { id: 'bt_abcdefghij', task: 'Send the note', conversation: 'dc_abcdefgh12', at: 1 };
const REQUEST: ConfirmRequest = {
  id: 'req-1',
  taskId: 't',
  mode: 'commit',
  kind: 'send',
  intent: 'Send the message',
  target: 'Send',
  pageTitle: 'Mail',
  pageUrl: 'https://mail.example/compose?to=sam',
  fields: [{ label: 'To', value: 'sam@example.com' }],
  context: '',
};
type Answer = { id: string; requestId: string; approved: boolean };

function worker(
  answersByPull: Answer[][],
  options: { taken?: boolean; settled?: boolean; thread?: Partial<ThreadRecord>; messages?: ThreadMessage[] } = {},
) {
  let state: HandsState = DEFAULT_HANDS_STATE;
  let pull = 0;
  const done = vi.fn<(request: unknown) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
  const answer = vi.fn(async () => options.taken ?? true);
  const settled = vi.fn<(result: BrowserRequestSettled) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
  const hands = new BrowserHandsWorker({
    pull: async () => ({
      tasks: pull === 0 ? [TASK] : [],
      cancelled: [],
      answers: answersByPull[Math.min(pull++, answersByPull.length - 1)],
    }),
    done,
    startTask: async () => 'thread-1',
    stopTask: async () => undefined,
    getThread: async id =>
      ({ id, status: 'waiting_confirm', pendingRequest: REQUEST, ...options.thread }) as ThreadRecord,
    messages: async () => options.messages ?? [],
    declinedNote: subject => `Declined: ${subject}`,
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => 1000,
    warn: () => undefined,
    answer,
    ...(options.settled === false ? {} : { settled }),
  });
  return { hands, done, answer, settled };
}
const waiting = { id: 'thread-1', status: 'running' } as ThreadRecord;
const asks = { status: 'waiting_confirm', pendingRequest: REQUEST } as Partial<ThreadRecord>;

describe('a waiting request, answered from the Ava app (docs/agent-ui/spec.md §3.5)', () => {
  it('sends the request with "waiting", cut to what the card needs: a site, never the whole address', async () => {
    const test = worker([[]]);
    await test.hands.poll();
    await test.hands.onThreadUpdate(waiting, asks);
    expect(test.done).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TASK.id,
        waiting: true,
        request: expect.objectContaining({ id: 'req-1', kind: 'send', site: 'mail.example', answerable: true }),
      }),
    );
    expect(JSON.stringify(test.done.mock.calls)).not.toContain('to=sam');
  });

  it('passes his click to the chat’s own gate and says what became of it', async () => {
    const test = worker([[], [{ id: TASK.id, requestId: 'req-1', approved: true }]]);
    await test.hands.poll();
    await test.hands.poll();
    expect(test.answer).toHaveBeenCalledWith('thread-1', 'req-1', true);
    expect(test.settled).toHaveBeenCalledWith({ id: TASK.id, requestId: 'req-1', outcome: 'approved' });
    // The chat going on is his click's doing: it is not also reported as answered in the panel
    await test.hands.onThreadUpdate({ ...waiting, ...asks } as ThreadRecord, { status: 'running' });
    expect(test.settled).toHaveBeenCalledTimes(1);
  });

  it('says "gone" when the panel answered first: the click runs nothing', async () => {
    const test = worker([[], [{ id: TASK.id, requestId: 'req-1', approved: true }]], {
      taken: false,
      thread: { status: 'running', pendingRequest: null },
    });
    await test.hands.poll();
    await test.hands.poll();
    expect(test.settled).toHaveBeenCalledWith({ id: TASK.id, requestId: 'req-1', outcome: 'gone' });
  });

  it('a click that could not be applied yet is tried again, not called gone', async () => {
    const test = worker([[], [{ id: TASK.id, requestId: 'req-1', approved: true }]], { taken: false });
    await test.hands.poll();
    await test.hands.poll();
    expect(test.settled).not.toHaveBeenCalled();
    test.answer.mockResolvedValue(true);
    await test.hands.poll();
    expect(test.settled).toHaveBeenCalledWith({ id: TASK.id, requestId: 'req-1', outcome: 'approved' });
    // Ava Brain sends the click again (its reply was lost): applied once, the outcome said again
    await test.hands.poll();
    expect(test.answer).toHaveBeenCalledTimes(2);
    expect(test.settled).toHaveBeenCalledTimes(2);
  });

  it('a fresh run of the chat is not "answered in the panel"', async () => {
    const test = worker([[]]);
    await test.hands.poll();
    await test.hands.onThreadUpdate({ ...waiting, ...asks } as ThreadRecord, { status: 'running', runStartedAt: 5 });
    expect(test.settled).toHaveBeenCalledWith({ id: TASK.id, requestId: 'req-1', outcome: 'gone' });
  });

  it('says so when he answered in the panel', async () => {
    const test = worker([[]]);
    await test.hands.poll();
    await test.hands.onThreadUpdate({ ...waiting, ...asks } as ThreadRecord, { status: 'running' });
    expect(test.settled).toHaveBeenCalledWith({ id: TASK.id, requestId: 'req-1', outcome: 'elsewhere' });
  });

  const said = (actor: string, content: string) => ({ actor, content }) as ThreadMessage;

  it('a task that ended on his "no" is told as not done, not as the planner’s earlier words', async () => {
    const test = worker([[]], {
      messages: [said('user', 'Send the note'), said('planner', 'I will send it.'), said('system', 'Declined: Send')],
    });
    await test.hands.poll();
    await test.hands.onThreadUpdate({ id: 'thread-1', status: 'running' } as ThreadRecord, { ...waiting, ...asks });
    await test.hands.onThreadUpdate({ ...waiting, ...asks } as ThreadRecord, { status: 'idle' });
    expect(test.done).toHaveBeenLastCalledWith({
      id: TASK.id,
      ok: false,
      answer: 'The user said no to this step, so it was not done: Send',
    });
  });

  it('a task that went on after his "yes" answers as before', async () => {
    const test = worker([[]], {
      messages: [said('user', 'Send the note'), said('system', 'Approved: Send'), said('planner', 'Sent.')],
    });
    await test.hands.poll();
    await test.hands.onThreadUpdate({ id: 'thread-1', status: 'running' } as ThreadRecord, { ...waiting, ...asks });
    await test.hands.onThreadUpdate({ ...waiting, ...asks } as ThreadRecord, { status: 'idle' });
    expect(test.done).toHaveBeenLastCalledWith({ id: TASK.id, ok: true, answer: 'Sent.' });
  });

  it('ignores a click for a task it does not have', async () => {
    const test = worker([[], [{ id: 'bt_zzzzzzzzzz', requestId: 'req-1', approved: true }]]);
    await test.hands.poll();
    await test.hands.poll();
    expect(test.answer).not.toHaveBeenCalled();
  });

  it('keeps questions and the cost cap for the panel, and drops an address that is not a web page', () => {
    expect(requestFor({ ...REQUEST, mode: 'needs_user', kind: 'questions' })?.answerable).toBe(false);
    expect(requestFor({ ...REQUEST, mode: 'needs_user', kind: 'cap' })?.answerable).toBe(false);
    expect(requestFor({ ...REQUEST, pageUrl: 'chrome://settings' })?.site).toBeNull();
    expect(requestFor(null)).toBeNull();
  });
});
