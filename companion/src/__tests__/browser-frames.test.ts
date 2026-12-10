import { BROWSER_WATCH_MS } from '@protocol';
import { describe, expect, it } from 'vitest';
import { BrowserHands } from '../assistant/capabilities/browser';
import { BrowserFrames, ENDED_KEPT } from '../assistant/capabilities/browser-frames';
import type { EndedBrowserTask } from '../assistant/capabilities/browser-frames';
import { AvaStore } from '../assistant/store';

const CHAT = 'dc_abcdefgh12';
const FRAME = 'data:image/jpeg;base64,AAAA';
const THUMB = 'data:image/jpeg;base64,BBBB';

function setup() {
  let now = 1000;
  const ended: EndedBrowserTask[] = [];
  const hands = new BrowserHands(
    () => now,
    () => undefined,
    item => void ended.push(item),
  );
  const stop = new AbortController();
  const run = hands
    .capability()
    .run({ task: 'Read the weather page' }, { conversation: CHAT, signal: stop.signal } as never);
  const [task] = hands.pull().tasks;
  return { hands, ended, run, stop, id: task.id, add: (ms: number) => void (now += ms) };
}

describe('Frames for the live card (docs/agent-ui/spec.md §3.5)', () => {
  it('asks the browser for frames only while the window says it is watching', () => {
    const { hands, id, add } = setup();
    expect(hands.pull().watched).toEqual([]);
    expect(hands.frame(id, FRAME)).toBe(false);
    expect(hands.watch(id)).toBe(true);
    expect(hands.watch('bt_nosuchtask1')).toBe(false);
    expect(hands.pull().watched).toEqual([id]);
    expect(hands.frame(id, FRAME)).toBe(true);
    add(BROWSER_WATCH_MS + 1);
    expect(hands.pull().watched).toEqual([]);
    expect(hands.frame(id, FRAME)).toBe(false);
  });

  it('takes no frame while he has control', () => {
    const { hands, id } = setup();
    hands.watch(id);
    hands.frame(id, FRAME);
    hands.command(id, 'pause');
    expect(hands.pull().watched).toEqual([]);
    expect(hands.frame(id, THUMB)).toBe(false);
    // The picture from before he took over stays; the one sent while paused was not kept
    expect(hands.live(CHAT)[0].frame).toBe(FRAME);
    hands.command(id, 'resume');
    hands.watch(id);
    expect(hands.frame(id, THUMB)).toBe(true);
  });

  it('keeps no small picture taken while he has control, so none can be the last one kept', async () => {
    const { hands, id, run, ended } = setup();
    const progress = (thumb: string | null) => ({
      id,
      progress: { status: 'running' as const, activity: '', steps: [], page: { title: 'W', site: 'w.example' }, thumb },
    });
    hands.progress([progress(FRAME)]);
    hands.command(id, 'pause');
    hands.progress([progress(THUMB)]);
    expect(hands.live(CHAT)[0].progress?.thumb).toBe(FRAME);
    hands.command(id, 'stop');
    await run;
    expect(ended[0].frame).toBe(FRAME);
  });

  it('sends the window a frame once: the one it already has is left out', () => {
    const { hands, id } = setup();
    hands.watch(id);
    hands.frame(id, FRAME);
    const [first] = hands.live(CHAT);
    expect(first).toMatchObject({ frame: FRAME, frameAt: 1000 });
    const [again] = hands.live(CHAT, { [id]: 1000 });
    expect(again.frameAt).toBe(1000);
    expect('frame' in again).toBe(false);
    expect(hands.live(CHAT, { [id]: 5 })[0].frame).toBe(FRAME);
  });

  it('hands over the last picture when the task finishes, or is stopped', async () => {
    const done = setup();
    done.hands.watch(done.id);
    done.hands.frame(done.id, FRAME);
    done.hands.done(done.id, { ok: true, answer: 'Sunny.' });
    await done.run;
    expect(done.ended).toEqual([
      expect.objectContaining({ id: done.id, conversation: CHAT, outcome: 'finished', frame: FRAME, startedAt: 1000 }),
    ]);
    const stopped = setup();
    stopped.hands.progress([
      {
        id: stopped.id,
        progress: {
          status: 'running',
          activity: '',
          steps: [],
          page: { title: 'W', site: 'weather.example' },
          thumb: THUMB,
        },
      },
    ]);
    stopped.hands.command(stopped.id, 'stop');
    await stopped.run;
    // No larger frame was ever taken: the small picture is the last one
    expect(stopped.ended[0]).toMatchObject({ outcome: 'stopped', frame: THUMB, site: 'weather.example' });
  });
});

describe('BrowserFrames', () => {
  const ended = (over: Partial<EndedBrowserTask> = {}): EndedBrowserTask => ({
    id: 'bt_aaaaaaaa01',
    conversation: CHAT,
    task: 'Read the weather page',
    startedAt: 1,
    endedAt: 2,
    outcome: 'finished',
    site: 'weather.example',
    frame: FRAME,
    ...over,
  });

  it('keeps the last picture of a window chat’s tasks, a few per chat, and deletes them with the chat', () => {
    const frames = new BrowserFrames(new AvaStore(':memory:').database);
    frames.keep(ended());
    frames.keep(ended({ frame: THUMB }));
    expect(frames.forChat(CHAT)).toEqual([
      {
        id: 'bt_aaaaaaaa01',
        task: 'Read the weather page',
        startedAt: 1,
        endedAt: 2,
        outcome: 'finished',
        site: 'weather.example',
        frame: THUMB,
      },
    ]);
    for (let at = 0; at < ENDED_KEPT + 3; at++)
      frames.keep(ended({ id: `bt_bbbbbbbb${String(at).padStart(2, '0')}`, endedAt: 10 + at }));
    const kept = frames.forChat(CHAT);
    expect(kept).toHaveLength(ENDED_KEPT);
    expect(kept.at(-1)?.id).toBe(`bt_bbbbbbbb${String(ENDED_KEPT + 2).padStart(2, '0')}`);
    // WhatsApp, jobs and helpers have no card: nothing is kept for them
    frames.keep(ended({ id: 'bt_cccccccc01', conversation: 'wa:2348000000000' }));
    frames.keep(ended({ id: 'bt_cccccccc02', conversation: 'hp:hp_00000001' }));
    expect(frames.forChat('wa:2348000000000')).toEqual([]);
    expect(frames.forChat('hp:hp_00000001')).toEqual([]);
    frames.deleteChat(CHAT);
    expect(frames.forChat(CHAT)).toEqual([]);
  });
});
