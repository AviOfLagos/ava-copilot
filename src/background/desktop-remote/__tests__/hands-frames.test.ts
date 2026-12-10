import { describe, expect, it, vi } from 'vitest';
import type { ThreadRecord } from '@extension/storage';
import { BROWSER_FRAME_MAX, BROWSER_WATCH_MS } from '@src/shared/lib/protocol/companion';
import { BrowserHandsWorker, DEFAULT_HANDS_STATE } from '../hands';
import type { HandsState } from '../hands';
import { LiveDescriber } from '../live';

const TASK = { id: 'bt_abcdefghij', task: 'Read the weather page', conversation: 'dc_abcdefgh12', at: 1 };
const OTHER = { id: 'bt_klmnopqrst', task: 'Read the news', conversation: 'dc_abcdefgh12', at: 2 };
const FRAME = 'data:image/jpeg;base64,AAAA';

function worker(watchedByPull: string[][], tasks = [TASK]) {
  let state: HandsState = DEFAULT_HANDS_STATE;
  let now = 1_000;
  let pull = 0;
  let thread = 0;
  const frame = vi.fn(async (): Promise<string | null> => FRAME);
  const sendFrame = vi.fn(async (_id: string, _frame: string) => ({ watched: true }));
  const hands = new BrowserHandsWorker({
    pull: async () => ({
      tasks: pull === 0 ? tasks : [],
      cancelled: [],
      watched: watchedByPull[Math.min(pull++, watchedByPull.length - 1)],
    }),
    done: async () => ({ ok: true }),
    startTask: async () => `thread-${++thread}`,
    stopTask: async () => undefined,
    getThread: async id => ({ id, status: 'running' }) as ThreadRecord,
    messages: async () => [],
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => now,
    warn: () => undefined,
    frame,
    sendFrame,
  });
  return { hands, frame, sendFrame, add: (ms: number) => void (now += ms) };
}

describe('frames for a watched card (docs/agent-ui/spec.md §3.5)', () => {
  it('sends none while nobody watches', async () => {
    const test = worker([[]]);
    await test.hands.poll();
    for (let second = 0; second < 5; second++) await test.hands.frames();
    expect(test.frame).not.toHaveBeenCalled();
  });

  it('sends one a call while watched, and stops when the heartbeat is no longer fresh', async () => {
    const test = worker([[TASK.id], []]);
    await test.hands.poll();
    for (let second = 0; second < 4; second++) {
      await test.hands.frames();
      test.add(1000);
    }
    expect(test.sendFrame).toHaveBeenCalledTimes(4);
    expect(test.sendFrame).toHaveBeenCalledWith(TASK.id, FRAME);
    // No pull said "watched" again: after BROWSER_WATCH_MS nothing more goes
    test.add(BROWSER_WATCH_MS);
    await test.hands.frames();
    await test.hands.frames();
    expect(test.sendFrame).toHaveBeenCalledTimes(4);
  });

  it('stops at once when Ava Brain says nobody watches, and sends nothing when no picture could be taken', async () => {
    const test = worker([[TASK.id]]);
    await test.hands.poll();
    test.frame.mockResolvedValueOnce(null);
    await test.hands.frames();
    expect(test.sendFrame).not.toHaveBeenCalled();
    test.sendFrame.mockResolvedValueOnce({ watched: false });
    await test.hands.frames();
    await test.hands.frames();
    expect(test.sendFrame).toHaveBeenCalledTimes(1);
  });

  it('takes one picture a call, in turn, however many cards are watched', async () => {
    const test = worker([[TASK.id, OTHER.id]], [TASK, OTHER]);
    await test.hands.poll();
    await test.hands.frames();
    await test.hands.frames();
    expect(test.frame).toHaveBeenCalledTimes(2);
    expect(test.sendFrame.mock.calls.map(call => call[0])).toEqual([TASK.id, OTHER.id]);
  });
});

describe('LiveDescriber.frame', () => {
  function describer(over: { paused?: boolean; active?: boolean; url?: string; taken?: string | null } = {}) {
    let paused = over.paused ?? false;
    const captureFrame = vi.fn(async () => (over.taken === undefined ? FRAME : over.taken));
    const live = new LiveDescriber({
      getThread: async id => ({ id, boundTabIds: [7] }) as ThreadRecord,
      messages: async () => [],
      isPaused: () => paused,
      currentTab: () => 7,
      tab: async () => ({
        title: 'Weather',
        url: over.url ?? 'https://weather.example/',
        active: over.active ?? true,
        windowId: 3,
      }),
      capture: async () => null,
      captureFrame,
      now: () => 0,
    });
    return { live, captureFrame, pause: () => void (paused = true) };
  }

  it('takes the page that shows in its window', async () => {
    const test = describer();
    expect(await test.live.frame('t')).toBe(FRAME);
    expect(test.captureFrame).toHaveBeenCalledWith(3, 7);
  });

  it('takes nothing while he has control, of a background tab, or of a page that is not a web page', async () => {
    for (const over of [{ paused: true }, { active: false }, { url: 'chrome://settings' }]) {
      const test = describer(over);
      expect(await test.live.frame('t')).toBeNull();
      expect(test.captureFrame).not.toHaveBeenCalled();
    }
  });

  it('takes no small picture either while he has control', async () => {
    const capture = vi.fn(async () => FRAME);
    const live = new LiveDescriber({
      getThread: async id => ({ id, boundTabIds: [7], status: 'running' }) as ThreadRecord,
      messages: async () => [],
      isPaused: () => true,
      currentTab: () => 7,
      tab: async () => ({ title: 'Weather', url: 'https://weather.example/', active: true, windowId: 3 }),
      capture,
      now: () => 0,
    });
    expect((await live.describe('t'))?.thumb).toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it('drops a picture over the size cap, and one taken as he paused', async () => {
    expect(
      await describer({ taken: `data:image/jpeg;base64,${'A'.repeat(BROWSER_FRAME_MAX)}` }).live.frame('t'),
    ).toBeNull();
    const test = describer();
    test.captureFrame.mockImplementationOnce(async () => {
      test.pause();
      return FRAME;
    });
    expect(await test.live.frame('t')).toBeNull();
  });
});
