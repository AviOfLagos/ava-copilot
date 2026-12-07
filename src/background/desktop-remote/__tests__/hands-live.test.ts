import { describe, expect, it, vi } from 'vitest';
import type { ThreadMessage, ThreadRecord } from '@extension/storage';
import { BrowserHandsWorker, DEFAULT_HANDS_STATE } from '../hands';
import type { BrowserTaskCommand, HandsState } from '../hands';
import { LiveDescriber, oneLine, siteOf, statusOf, stepsFrom, THUMB_EVERY_MS } from '../live';

const TASK = { id: 'bt_abcdefghij', task: 'Read the weather page', conversation: 'dc_abcdefgh12', at: 1 };
const PROGRESS = { status: 'running' as const, activity: 'Reading', steps: [], page: null, thumb: null };

function worker(pulls: { commands?: { id: string; command: BrowserTaskCommand }[]; cancelled?: string[] }[]) {
  let state: HandsState = DEFAULT_HANDS_STATE;
  let pull = 0;
  const command = vi.fn(async () => undefined);
  const progress = vi.fn(async () => undefined);
  const describe = vi.fn(async () => PROGRESS);
  const hands = new BrowserHandsWorker({
    pull: async () => {
      const next = pulls[Math.min(pull++, pulls.length - 1)];
      return { tasks: pull === 1 ? [TASK] : [], cancelled: next.cancelled ?? [], commands: next.commands ?? [] };
    },
    done: async () => ({ ok: true }),
    startTask: async () => 'thread-1',
    stopTask: async () => undefined,
    getThread: async id => ({ id, status: 'running' }) as ThreadRecord,
    messages: async () => [],
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => 1_000,
    warn: () => undefined,
    command,
    describe,
    progress,
  });
  return { hands, command, progress, describe };
}

describe('the browser side of the app’s live card', () => {
  it('passes his clicks to the task’s own chat and says how it goes after each pull', async () => {
    const test = worker([
      {},
      {
        commands: [
          { id: TASK.id, command: 'pause' },
          { id: 'bt_notmineabc', command: 'show' },
        ],
      },
    ]);
    await test.hands.poll();
    expect(test.progress).toHaveBeenCalledWith([{ id: TASK.id, progress: PROGRESS }]);
    await test.hands.poll();
    // A click on a task this browser does not run goes nowhere
    expect(test.command).toHaveBeenCalledTimes(1);
    expect(test.command).toHaveBeenCalledWith('thread-1', 'pause');
  });

  it('stops sending progress to an older Ava Brain that has no route for it', async () => {
    const test = worker([{}]);
    test.progress.mockRejectedValue(Object.assign(new Error('no route'), { kind: 'not_found' }));
    await test.hands.poll();
    await test.hands.poll();
    expect(test.progress).toHaveBeenCalledTimes(1);
  });

  it('applies no click to a task Ava Brain stopped, and says nothing once none runs', async () => {
    const test = worker([{}, { cancelled: [TASK.id], commands: [{ id: TASK.id, command: 'resume' }] }]);
    await test.hands.poll();
    test.progress.mockClear();
    await test.hands.poll();
    expect(test.command).not.toHaveBeenCalled();
    expect(test.progress).not.toHaveBeenCalled();
  });
});

const message = (actor: ThreadMessage['actor'], content: string) => ({ actor, content }) as ThreadMessage;

describe('what the live card says', () => {
  it('lists the steps since his task, one clean line each', () => {
    expect(
      stepsFrom([
        message('user', 'old'),
        message('navigator', 'old step'),
        message('user', 'Read the weather'),
        message('system', 'Resumed'),
        message('navigator', 'Opened\nthe   site‮ hidden'),
        message('planner', 'Next: read the forecast'),
      ]),
    ).toEqual(['Opened the site hidden', 'Next: read the forecast']);
    expect(oneLine('x'.repeat(300)).length).toBe(240);
  });

  it('names only web pages, and puts a wait for his click before a pause', () => {
    expect(siteOf('https://mail.example.com/inbox')).toBe('mail.example.com');
    expect(siteOf('chrome://extensions')).toBeNull();
    expect(siteOf('nonsense')).toBeNull();
    const thread = (over: Partial<ThreadRecord>) => ({ status: 'running', ...over }) as ThreadRecord;
    expect(statusOf(thread({ status: 'waiting_confirm' }), true)).toBe('waiting');
    expect(statusOf(thread({}), true)).toBe('paused');
    expect(statusOf(thread({ retrying: { kind: 'step' } }), false)).toBe('retrying');
    expect(statusOf(thread({}), false)).toBe('running');
  });

  it('pictures the page only when its tab shows, and not more often than every few seconds', async () => {
    let now = 0;
    let active = true;
    const capture = vi.fn(async () => 'data:image/jpeg;base64,AAAA');
    const live = new LiveDescriber({
      getThread: async () => ({ status: 'running', activity: 'Reading', boundTabIds: [7] }) as unknown as ThreadRecord,
      messages: async () => [],
      isPaused: () => false,
      currentTab: () => null,
      tab: async () => ({ title: 'Weather', url: 'https://weather.example/today', active, windowId: 1 }),
      capture,
      now: () => now,
    });
    const first = await live.describe('t');
    expect(first).toMatchObject({
      page: { title: 'Weather', site: 'weather.example' },
      thumb: 'data:image/jpeg;base64,AAAA',
    });
    now += 1000;
    await live.describe('t');
    expect(capture).toHaveBeenCalledTimes(1);
    now += THUMB_EVERY_MS;
    await live.describe('t');
    expect(capture).toHaveBeenCalledTimes(2);
    active = false;
    expect((await live.describe('t'))?.thumb).toBeNull();
  });
});
