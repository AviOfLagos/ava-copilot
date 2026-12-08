import { describe, expect, it, vi } from 'vitest';
import { closeReason, LiveVoice, liveStartSchema, pcm16Base64 } from '../live';
import type { LiveSocket } from '../live';
import type { liveSetup } from '../../shared/live';
import type { LiveEvent } from '../../shared/live';

class FakeSocket implements LiveSocket {
  sent: unknown[] = [];
  closed: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000) {
    this.closed = code;
  }
  server(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code = 1006, reason = '') {
    this.onclose?.({ code, reason });
  }
}

const OPTIONS = { model: 'gemini-3.8-live', voice: 'Aoede', language: 'en-NG', patience: 'normal' as const };

function setup() {
  const sockets: FakeSocket[] = [];
  const events: LiveEvent[] = [];
  const timers: Array<() => void> = [];
  const token = vi.fn(async () => ({ token: `auth_tokens/t${sockets.length}`, endpoint: 'wss://example.test/live' }));
  const live = new LiveVoice({
    token,
    socket: url => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    emit: event => void events.push(event),
    later: run => void timers.push(run),
  });
  return { live, sockets, events, timers, token };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

async function started() {
  const made = setup();
  const starting = made.live.start(OPTIONS);
  await flush();
  const socket = made.sockets[0];
  socket.onopen?.();
  socket.server({ setupComplete: {} });
  await starting;
  return { ...made, socket };
}

describe('the live voice in the main process (V7)', () => {
  it('opens Gemini Live with a one-use token from Ava Brain, never a key', async () => {
    const { socket, token, events } = await started();
    expect(token).toHaveBeenCalledWith('gemini-3.8-live');
    expect(socket.url).toBe('wss://example.test/live?access_token=auth_tokens%2Ft0');
    expect(socket.url).not.toContain('key=');
    const setupMessage = socket.sent[0] as ReturnType<typeof liveSetup>;
    expect(setupMessage.setup.model).toBe('models/gemini-3.8-live');
    expect(setupMessage.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Aoede');
    expect(setupMessage.setup.realtimeInputConfig.activityHandling).toBe('START_OF_ACTIVITY_INTERRUPTS');
    expect(setupMessage.setup.tools[0].functionDeclarations[0].name).toBe('ask_ava');
    expect(setupMessage.setup.systemInstruction.parts[0].text).toContain('Nigerian English');
    expect(events).toContainEqual({ type: 'status', status: 'listening' });
  });

  it('streams his voice as 16 kHz PCM and passes her voice, his barge-in and the turn to the window', async () => {
    const { live, socket, events } = await started();
    live.audio(new Float32Array([0, 1, -1]));
    const audio = socket.sent[1] as { realtimeInput: { audio: { mimeType: string; data: string } } };
    expect(audio.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
    expect([...Buffer.from(audio.realtimeInput.audio.data, 'base64')]).toEqual([0, 0, 0xff, 0x7f, 0x00, 0x80]);
    socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } } });
    socket.server({ serverContent: { interrupted: true } });
    socket.server({ serverContent: { inputTranscription: { text: 'wait' }, turnComplete: true } });
    expect(events.slice(-4)).toEqual([
      { type: 'audio', data: 'AAA=' },
      { type: 'interrupted' },
      { type: 'heard', text: 'wait' },
      { type: 'turn' },
    ]);
  });

  it("hands a tool call to the window and sends Ava's answer back; refuses any other tool", async () => {
    const { live, socket, events } = await started();
    socket.server({
      toolCall: {
        functionCalls: [
          { id: 'c1', name: 'ask_ava', args: { request: 'What is on my calendar Thursday?' } },
          { id: 'c2', name: 'delete_everything', args: {} },
        ],
      },
    });
    expect(events).toContainEqual({ type: 'tool', id: 'c1', request: 'What is on my calendar Thursday?' });
    expect(socket.sent).toContainEqual({
      toolResponse: {
        functionResponses: [{ id: 'c2', name: 'delete_everything', response: { error: 'Unknown tool.' } }],
      },
    });
    live.toolResult('c1', { answer: 'Design review at two.' });
    expect(socket.sent.at(-1)).toEqual({
      toolResponse: {
        functionResponses: [{ id: 'c1', name: 'ask_ava', response: { answer: 'Design review at two.' } }],
      },
    });
  });

  it('carries on in a new session with a fresh token when the connection drops, then gives up plainly', async () => {
    const { socket, sockets, timers, token, events } = await started();
    socket.server({ sessionResumptionUpdate: { resumable: true, newHandle: 'h1' } });
    socket.drop();
    expect(events.at(-1)).toEqual({ type: 'status', status: 'reconnecting' });
    timers.shift()!();
    await flush();
    expect(token).toHaveBeenCalledTimes(2);
    sockets[1].onopen?.();
    expect((sockets[1].sent[0] as { setup: { sessionResumption: unknown } }).setup.sessionResumption).toEqual({
      handle: 'h1',
    });
    // Three more drops without ever getting back: it stops and says so
    for (let i = 1; i <= 3; i++) {
      sockets[i].onopen?.();
      sockets[i].drop();
      await flush();
      timers.shift()?.();
      await flush();
    }
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'off' });
  });

  it('fails the start with a plain reason when Google closes before listening', async () => {
    const { live, sockets } = setup();
    const starting = live.start(OPTIONS);
    await flush();
    sockets[0].drop(1008, 'API key not valid');
    await expect(starting).rejects.toThrow('Google refused the Gemini key.');
    // Nothing is left half-open
    expect(live.on).toBe(false);
  });

  it('a stop while waiting for Gemini ends the start instead of leaving it hanging', async () => {
    const { live, sockets } = setup();
    const starting = live.start(OPTIONS);
    await flush();
    sockets[0].onopen?.();
    live.stop();
    await expect(starting).rejects.toThrow('stopped');
    expect(sockets[0].closed).toBe(1000);
  });

  it('a stop while the token is being made is not reported as a started conversation', async () => {
    const { live } = setup();
    const starting = live.start(OPTIONS);
    live.stop();
    await expect(starting).rejects.toThrow('stopped');
  });

  it('does not send an answer for a call from a connection that is gone', async () => {
    const { live, socket } = await started();
    socket.server({ toolCall: { functionCalls: [{ id: 'old', name: 'ask_ava', args: { request: 'x' } }] } });
    socket.drop();
    live.toolResult('old', { answer: 'late' });
    expect(socket.sent.some(message => JSON.stringify(message).includes('late'))).toBe(false);
  });

  it('reads binary frames as well as text', async () => {
    const { socket, events } = await started();
    socket.onmessage?.({
      data: new TextEncoder().encode(JSON.stringify({ serverContent: { turnComplete: true } })).buffer,
    });
    expect(events.at(-1)).toEqual({ type: 'turn' });
  });

  it('checks what the window asks for', () => {
    expect(liveStartSchema.safeParse(OPTIONS).success).toBe(true);
    expect(liveStartSchema.safeParse({ ...OPTIONS, voice: 'x"; drop' }).success).toBe(false);
    expect(liveStartSchema.safeParse({ ...OPTIONS, model: '../evil' }).success).toBe(false);
    expect(closeReason(1011, 'Quota exceeded')).toContain('limit');
    expect(pcm16Base64(new Float32Array([2]))).toBe(Buffer.from([0xff, 0x7f]).toString('base64'));
  });
});
