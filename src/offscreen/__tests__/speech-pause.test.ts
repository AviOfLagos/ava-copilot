import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceSession } from '../voice';
import type { VoiceEvents } from '../voice';
import type { LineSpeech } from '../lines';

/** Pause, play and stop for what a Live conversation is saying, and dictation silencing it. */

const AUDIO = btoa(String.fromCharCode(...new Uint8Array(4800)));

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => unknown) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
}

function setup() {
  vi.stubGlobal('WebSocket', FakeSocket);
  const sources: { stopped: boolean }[] = [];
  const output = {
    state: 'running',
    currentTime: 0,
    outputLatency: 0,
    baseLatency: 0,
    destination: {},
    suspend: vi.fn(async () => void (output.state = 'suspended')),
    resume: vi.fn(async () => void (output.state = 'running')),
    close: vi.fn(async () => {}),
    createBuffer: (_: number, length: number, rate: number) => ({ duration: length / rate, copyToChannel() {} }),
    createBufferSource: () => {
      const source = {
        stopped: false,
        onended: null,
        connect() {},
        start() {},
        stop() {
          source.stopped = true;
        },
      };
      sources.push(source);
      return source;
    },
  };
  const events = {
    onTurn: vi.fn(),
    onTool: vi.fn(),
    onStatus: vi.fn(),
    onUsage: vi.fn(),
    onSpeechPaused: vi.fn(),
  } satisfies VoiceEvents;
  const speech: LineSpeech = { speak: async () => {}, stop: () => {} };
  const session = new VoiceSession(
    { endpoint: 'wss://x', apiKey: 'k', model: 'm', instructions: '', tools: [] },
    events,
    speech,
  );
  const inner = session as unknown as { output: unknown; open: (url: string) => void };
  inner.output = output;
  inner.open('wss://x');
  const socket = FakeSocket.last;
  const receive = (message: unknown) => socket.onmessage?.({ data: JSON.stringify(message) });
  const audio = () => receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: AUDIO } }] } } });
  return { session, events, output, sources, receive, audio };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pausing what a Live conversation says', () => {
  it('pauses where it is and goes on with Play', async () => {
    const t = setup();
    await t.receive({ setupComplete: {} });
    await t.audio();
    t.session.pauseSpeech();
    expect(t.output.suspend).toHaveBeenCalled();
    expect(t.events.onSpeechPaused).toHaveBeenLastCalledWith(true);
    expect(t.sources[0].stopped).toBe(false);
    t.session.resumeSpeech();
    expect(t.output.state).toBe('running');
    expect(t.events.onSpeechPaused).toHaveBeenLastCalledWith(false);
  });

  it('is silenced by dictation, which also holds an answer that begins meanwhile', async () => {
    const t = setup();
    await t.receive({ setupComplete: {} });
    t.session.holdMic(true);
    await t.audio();
    expect(t.output.state).toBe('suspended');
    // Play waits until the microphone is given back
    t.session.resumeSpeech();
    expect(t.output.state).toBe('suspended');
    t.session.holdMic(false);
    expect(t.output.state).toBe('suspended');
    t.session.resumeSpeech();
    expect(t.output.state).toBe('running');
  });

  it('stops the answer, drops the rest of that turn, and hears the next one', async () => {
    const t = setup();
    await t.receive({ setupComplete: {} });
    await t.audio();
    t.session.pauseSpeech();
    t.session.stopSpeech();
    expect(t.sources[0].stopped).toBe(true);
    expect(t.output.state).toBe('running');
    expect(t.events.onStatus).toHaveBeenLastCalledWith('listening', undefined);
    await t.audio();
    expect(t.sources).toHaveLength(1);
    await t.receive({ serverContent: { turnComplete: true } });
    await t.audio();
    expect(t.sources).toHaveLength(2);
    t.session.stop();
  });
});
