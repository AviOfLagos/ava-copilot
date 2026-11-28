import { describe, expect, it, vi } from 'vitest';
import type { ThreadMessage, ThreadRecord } from '@extension/storage';
import { BrowserHandsWorker, DEFAULT_HANDS_STATE, taskPrompt } from '../hands';
import type { HandsState } from '../hands';

const TASK = { id: 'bt_abcdefghij', task: 'Read the weather page', conversation: 'dc_abcdefgh12', at: 1 };

function setup(tasks = [TASK]) {
  let state: HandsState = DEFAULT_HANDS_STATE;
  let now = 1_000;
  const done = vi.fn(async () => ({ ok: true, kept: true }));
  const startTask = vi.fn(async () => 'thread-1');
  const messages: ThreadMessage[] = [];
  const worker = new BrowserHandsWorker({
    pull: vi.fn(async () => tasks),
    done,
    startTask,
    messages: async () => messages,
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => now,
    warn: () => undefined,
  });
  return {
    worker,
    done,
    startTask,
    messages,
    state: () => state,
    tick: (ms: number) => (now += ms),
  };
}

const thread = (over: Partial<ThreadRecord> = {}) =>
  ({ id: 'thread-1', status: 'running', origin: 'desktop', ...over }) as ThreadRecord;

describe('BrowserHandsWorker', () => {
  it('runs each task once as a chat of its own and sends its answer back', async () => {
    const test = setup();
    await test.worker.poll();
    // Ava Brain hands it over twice (a lost reply): it still runs once
    await test.worker.poll();
    expect(test.startTask).toHaveBeenCalledTimes(1);
    expect(test.startTask).toHaveBeenCalledWith(taskPrompt('Read the weather page'));

    test.messages.push(
      { seq: 1, actor: 'user', content: 'task' } as ThreadMessage,
      { seq: 2, actor: 'planner', content: 'Rain tomorrow' } as ThreadMessage,
    );
    // A wait for his click in the panel stays here
    await test.worker.onThreadUpdate(thread(), { status: 'waiting_confirm' });
    expect(test.done).not.toHaveBeenCalled();
    await test.worker.onThreadUpdate(thread(), { status: 'idle' });
    expect(test.done).toHaveBeenCalledWith({ id: TASK.id, ok: true, answer: 'Rain tomorrow' });
    expect(test.state().tasks).toEqual({});
  });

  it('says when a task stopped with an error, and not while it retries by itself', async () => {
    const test = setup();
    await test.worker.poll();
    await test.worker.onThreadUpdate(thread(), {
      status: 'error',
      failure: { retryAt: 5 } as ThreadRecord['failure'],
    });
    expect(test.done).not.toHaveBeenCalled();
    await test.worker.onThreadUpdate(thread(), {
      status: 'error',
      error: { message: 'Page did not load' } as ThreadRecord['error'],
    });
    expect(test.done).toHaveBeenCalledWith({ id: TASK.id, ok: false, answer: 'Page did not load' });
  });

  it('answers at once when the chat cannot start, and ignores chats that are not tasks', async () => {
    const test = setup();
    test.startTask.mockRejectedValueOnce(new Error('No model set'));
    await test.worker.poll();
    expect(test.done).toHaveBeenCalledWith(expect.objectContaining({ id: TASK.id, ok: false }));
    test.done.mockClear();
    await test.worker.onThreadUpdate(thread({ id: 'other' }), { status: 'idle' });
    expect(test.done).not.toHaveBeenCalled();
  });

  it('forgets tasks Ava Brain stopped waiting for', async () => {
    const test = setup();
    await test.worker.poll();
    expect(Object.keys(test.state().tasks)).toEqual([TASK.id]);
    test.tick(11 * 60_000);
    await test.worker.poll();
    // Still handed over: the old one was dropped, so this counts as new
    expect(test.startTask).toHaveBeenCalledTimes(2);
  });
});
