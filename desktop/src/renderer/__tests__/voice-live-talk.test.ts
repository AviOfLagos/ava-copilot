import { describe, expect, it, vi } from 'vitest';
import { LiveTalk } from '../voice/live-talk';
import { pcm16ToFloat } from '../voice/live-player';
import { repliesTo } from '../chat';
import type { LiveEvent } from '../../shared/live';
import type { TalkPhase } from '../voice/talk';

const OPTIONS = { model: 'gemini-3.8-live', voice: 'Aoede', language: 'en-US', patience: 'normal' as const };

function setup(start: { ok: true } | { ok: false; message: string } = { ok: true }) {
  let listener: (event: LiveEvent) => void = () => undefined;
  const bridge = {
    liveStart: vi.fn(async () => start),
    liveAudio: vi.fn(),
    liveToolResult: vi.fn(),
    liveStop: vi.fn(async () => undefined),
    onLive: vi.fn((next: (event: LiveEvent) => void) => {
      listener = next;
      return () => (listener = () => undefined);
    }),
  };
  const player = { play: vi.fn(), flush: vi.fn(), playing: false, close: vi.fn() };
  const phases: TalkPhase[] = [];
  const timers: Array<() => void> = [];
  const ask = vi.fn(async (request: string) => `done: ${request}`);
  const talk = new LiveTalk({
    bridge,
    player,
    ask,
    onPhase: phase => void phases.push(phase),
    onError: vi.fn(),
    later: run => void timers.push(run),
  });
  return { talk, bridge, player, phases, timers, ask, emit: (event: LiveEvent) => listener(event) };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Hands-free through the live voice (V7)', () => {
  it('streams his microphone, plays her voice, and stops her the moment he talks over her', async () => {
    const { talk, bridge, player, phases, emit } = setup();
    expect(await talk.start(OPTIONS)).toEqual({ ok: true });
    talk.frame(new Float32Array(4));
    expect(bridge.liveAudio).toHaveBeenCalledTimes(1);
    emit({ type: 'heard', text: 'hi' });
    emit({ type: 'audio', data: 'AAA=' });
    expect(player.play).toHaveBeenCalledWith('AAA=');
    emit({ type: 'interrupted' });
    expect(player.flush).toHaveBeenCalled();
    expect(phases).toEqual(['listening', 'hearing', 'speaking', 'hearing']);
  });

  it('goes back to listening only once her voice has played out', () => {
    const made = setup();
    void made.talk.start(OPTIONS);
    return settle().then(() => {
      made.emit({ type: 'audio', data: 'AAA=' });
      made.player.playing = true;
      made.emit({ type: 'turn' });
      expect(made.talk.current).toBe('speaking');
      made.player.playing = false;
      made.timers.shift()!();
      expect(made.talk.current).toBe('listening');
    });
  });

  it('asks Ava through the chat for anything that needs her tools, and gives Gemini her answer', async () => {
    const { talk, bridge, ask, emit } = setup();
    await talk.start(OPTIONS);
    emit({ type: 'tool', id: 'c1', request: 'Move my 2pm to Friday' });
    expect(talk.current).toBe('waiting');
    await settle();
    expect(ask).toHaveBeenCalledWith('Move my 2pm to Friday');
    expect(bridge.liveToolResult).toHaveBeenCalledWith('c1', { answer: 'done: Move my 2pm to Friday' });
  });

  it('drops an answer that arrives after he stopped', async () => {
    const { talk, bridge, ask, emit } = setup();
    let finish: (text: string) => void = () => undefined;
    ask.mockImplementation(() => new Promise<string>(resolve => (finish = resolve)));
    await talk.start(OPTIONS);
    emit({ type: 'tool', id: 'c1', request: 'x' });
    talk.stop();
    finish('late');
    await settle();
    expect(bridge.liveToolResult).not.toHaveBeenCalled();
    expect(bridge.liveStop).toHaveBeenCalled();
  });

  it('tells the main process to stop even while it is still connecting', async () => {
    const { talk, bridge } = setup();
    let finish: (reply: { ok: true }) => void = () => undefined;
    bridge.liveStart.mockImplementation(() => new Promise(resolve => (finish = resolve)));
    const starting = talk.start(OPTIONS);
    talk.stop();
    expect(bridge.liveStop).toHaveBeenCalled();
    finish({ ok: true });
    expect(await starting).toEqual({ ok: false, message: 'Stopped.' });
    expect(talk.current).toBe('off');
  });

  it('says why when the live voice cannot start, so the Mac voice takes over', async () => {
    const { talk, bridge } = setup({ ok: false, message: 'Live voice uses your Gemini key.' });
    expect(await talk.start(OPTIONS)).toEqual({ ok: false, message: 'Live voice uses your Gemini key.' });
    talk.frame(new Float32Array(4));
    expect(bridge.liveAudio).not.toHaveBeenCalled();
  });

  it('reads her 16-bit PCM', () => {
    const samples = pcm16ToFloat(btoa(String.fromCharCode(0x00, 0x00, 0xff, 0x7f, 0x00, 0x80)));
    expect(samples[0]).toBe(0);
    expect(samples[1]).toBeCloseTo(1, 3);
    expect(samples[2]).toBe(-1);
  });
});

describe("finding Ava's answer to a live request", () => {
  const you = (id: string, text: string, at: number) => ({ id, role: 'you' as const, text, at });
  const ava = (id: string, text: string, at: number) => ({ id, role: 'ava' as const, text, at });

  it('waits until the request itself is in the chat, so an earlier answer is never taken for it', () => {
    const lines = [you('1', 'earlier question', 100), ava('2', 'earlier answer', 200)];
    expect(repliesTo(lines, 'move my 2pm', 150)).toBeNull();
    const sent = [...lines, you('3', 'move my 2pm', 300)];
    expect(repliesTo(sent, 'move my 2pm', 150)).toBeNull();
    expect(repliesTo([...sent, ava('4', 'Moved to Friday.', 400)], 'move my 2pm', 150)).toBe('Moved to Friday.');
  });

  it('stops at his next message', () => {
    const lines = [you('1', 'x', 100), ava('2', 'one', 110), you('3', 'typed', 120), ava('4', 'two', 130)];
    expect(repliesTo(lines, 'x', 100)).toBe('one');
  });
});

describe('What was said is kept in the chat (#434)', () => {
  function withRecord() {
    let listener: (event: LiveEvent) => void = () => undefined;
    const bridge = {
      liveStart: vi.fn(async () => ({ ok: true as const })),
      liveAudio: vi.fn(),
      liveToolResult: vi.fn(),
      liveStop: vi.fn(async () => undefined),
      onLive: vi.fn((next: (event: LiveEvent) => void) => {
        listener = next;
        return () => (listener = () => undefined);
      }),
    };
    const record = vi.fn();
    const talk = new LiveTalk({
      bridge,
      player: { play: vi.fn(), flush: vi.fn(), playing: false, close: vi.fn() },
      ask: vi.fn(async () => 'done'),
      onPhase: vi.fn(),
      onError: vi.fn(),
      record,
      later: () => undefined,
    });
    return { talk, record, emit: (event: LiveEvent) => listener(event) };
  }

  it('keeps his words then hers when a turn ends, joined from Gemini’s pieces', async () => {
    const { talk, record, emit } = withRecord();
    await talk.start(OPTIONS);
    emit({ type: 'heard', text: 'Remind me' });
    emit({ type: 'heard', text: ' about  Sam.' });
    emit({ type: 'said', text: 'I will.' });
    emit({ type: 'turn' });
    expect(record).toHaveBeenCalledWith([
      { role: 'user', text: 'Remind me about Sam.' },
      { role: 'assistant', text: 'I will.' },
    ]);
    // A turn with nothing said keeps nothing
    emit({ type: 'turn' });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('keeps his words before a request goes to the chat, what she said before he cut in, and what was said before Stop', async () => {
    const { talk, record, emit } = withRecord();
    await talk.start(OPTIONS);
    emit({ type: 'heard', text: 'Check my inbox' });
    emit({ type: 'tool', id: 'c1', request: 'Read his inbox' });
    expect(record).toHaveBeenLastCalledWith([{ role: 'user', text: 'Check my inbox' }]);
    emit({ type: 'said', text: 'You have two new' });
    emit({ type: 'interrupted' });
    expect(record).toHaveBeenLastCalledWith([{ role: 'assistant', text: 'You have two new' }]);
    emit({ type: 'heard', text: 'Thanks, stop there' });
    talk.stop();
    expect(record).toHaveBeenLastCalledWith([{ role: 'user', text: 'Thanks, stop there' }]);
    // Words from after Stop belong to no conversation
    emit({ type: 'heard', text: 'late' });
    talk.stop();
    expect(record).toHaveBeenCalledTimes(3);
  });
});

describe('repliesTo and voice lines (#434)', () => {
  it('reads past what was said aloud to her answer', () => {
    const lines = [
      { id: 'a', role: 'you' as const, text: 'Read his inbox', at: 10 },
      { id: 'b', role: 'you' as const, text: 'and the calendar', at: 11, voice: true as const },
      { id: 'c', role: 'ava' as const, text: 'Two new emails.', at: 12 },
    ];
    expect(repliesTo(lines, 'Read his inbox', 10)).toBe('Two new emails.');
  });
});
