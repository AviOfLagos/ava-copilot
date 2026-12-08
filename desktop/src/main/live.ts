import { z } from 'zod';
import { LIVE_ASK_TOOL, LIVE_VOICE_NAME, liveSetup } from '../shared/live';
import type { LiveEvent, LiveStartOptions } from '../shared/live';

/**
 * Talking with Ava through Gemini Live (docs/desktop-voice.md, V7). The main process holds the socket: the window's
 * content security policy allows no network, and the Gemini key never leaves Ava Brain, which mints a one-use token
 * for each connection. The window streams his microphone here and plays what comes back; Gemini hears when he starts
 * to talk over her and says so (`interrupted`), so the window stops her at once.
 */

// What the window may ask for: nothing it sends reaches Google unchecked
export const liveStartSchema = z.object({
  model: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,80}$/),
  voice: z.string().regex(LIVE_VOICE_NAME),
  language: z.string().regex(/^[a-zA-Z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/),
  patience: z.enum(['quick', 'normal', 'patient']),
});
export const liveToolResultSchema = z.union([
  z.object({ answer: z.string().max(8000) }).strict(),
  z.object({ error: z.string().max(500) }).strict(),
]);

export interface LiveSocket {
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}

export interface LiveVoiceDeps {
  // A one-use token from Ava Brain for this model
  token: (model: string) => Promise<{ token: string; endpoint: string }>;
  socket: (url: string) => LiveSocket;
  emit: (event: LiveEvent) => void;
  later?: (run: () => void, ms: number) => void;
  log?: (message: string, detail?: Record<string, string | number | boolean | null | undefined>) => void;
}

// Reconnects in a row before it gives up and says so
const MAX_FAILURES = 3;

interface ServerMessage {
  setupComplete?: unknown;
  serverContent?: {
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
    interrupted?: boolean;
    turnComplete?: boolean;
  };
  toolCall?: { functionCalls?: { id: string; name: string; args?: Record<string, unknown> }[] };
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  goAway?: unknown;
}

/** Float samples at 16 kHz to what Live reads: 16-bit little-endian PCM, base64. */
export function pcm16Base64(samples: Float32Array): string {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] || 0));
    out.writeInt16LE(Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), i * 2);
  }
  return out.toString('base64');
}

export class LiveVoice {
  private socket: LiveSocket | null = null;
  private options: LiveStartOptions | null = null;
  private handle: string | null = null;
  private ready = false;
  private failures = 0;
  // Bumped by every start and stop: a socket or token from an older session is ignored
  private session = 0;
  private cancelConnect: (() => void) | null = null;
  private calls = new Set<string>();

  constructor(private readonly deps: LiveVoiceDeps) {}

  get on(): boolean {
    return this.options !== null;
  }

  /** Opens a conversation; resolves once Gemini is listening, or rejects with a plain reason. */
  async start(options: LiveStartOptions): Promise<void> {
    this.stop();
    this.options = options;
    this.handle = null;
    this.failures = 0;
    const session = ++this.session;
    this.deps.emit({ type: 'status', status: 'connecting' });
    try {
      await this.connect(session);
    } catch (error) {
      if (session === this.session) this.options = null;
      throw error;
    }
    // Stopped while it was connecting: not a conversation
    if (session !== this.session) throw new Error('stopped');
  }

  private async connect(session: number): Promise<void> {
    const options = this.options;
    if (!options || session !== this.session) return;
    const { token, endpoint } = await this.deps.token(options.model);
    if (session !== this.session) return;
    const socket = this.deps.socket(`${endpoint}?access_token=${encodeURIComponent(token)}`);
    this.socket = socket;
    this.ready = false;
    // Calls this socket asked for: an answer to one from an older socket is not sent on a new one
    this.calls.clear();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        this.cancelConnect = null;
        if (error) reject(error);
        else resolve();
      };
      // stop() ends a connection still waiting for Gemini
      this.cancelConnect = () => settle(new Error('stopped'));
      socket.onopen = () => socket.send(JSON.stringify(liveSetup(options, this.handle)));
      socket.onmessage = event => {
        if (this.socket !== socket || session !== this.session) return;
        const message = parse(event.data);
        if (!message) return;
        if (message.setupComplete) {
          this.ready = true;
          this.failures = 0;
          this.deps.emit({ type: 'status', status: 'listening' });
          settle();
        }
        this.receive(socket, message);
      };
      socket.onerror = () => undefined;
      socket.onclose = event => {
        if (this.socket !== socket || session !== this.session) return settle(new Error('stopped'));
        this.socket = null;
        this.ready = false;
        this.deps.log?.('live voice closed', { code: event.code, reason: event.reason.slice(0, 120) });
        // Before Gemini said it was listening: the start fails, plainly
        if (!settled) return settle(new Error(closeReason(event.code, event.reason)));
        this.reconnect(session);
      };
    });
  }

  private reconnect(session: number): void {
    if (session !== this.session || !this.options) return;
    if (++this.failures > MAX_FAILURES) {
      this.deps.emit({ type: 'status', status: 'off', error: 'The live voice lost its connection. Start again.' });
      this.options = null;
      return;
    }
    this.deps.emit({ type: 'status', status: 'reconnecting' });
    const wait = 500 * 2 ** (this.failures - 1);
    (this.deps.later ?? setTimeout)(() => {
      this.connect(session).catch(error => {
        if (session !== this.session) return;
        this.deps.log?.('live voice reconnect failed', { why: error instanceof Error ? error.message : 'error' });
        this.reconnect(session);
      });
    }, wait);
  }

  private receive(socket: LiveSocket, message: ServerMessage): void {
    const content = message.serverContent;
    if (content?.inputTranscription?.text) this.deps.emit({ type: 'heard', text: content.inputTranscription.text });
    if (content?.outputTranscription?.text) this.deps.emit({ type: 'said', text: content.outputTranscription.text });
    for (const part of content?.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) this.deps.emit({ type: 'audio', data: part.inlineData.data });
    }
    if (content?.interrupted) this.deps.emit({ type: 'interrupted' });
    if (content?.turnComplete) this.deps.emit({ type: 'turn' });
    for (const call of message.toolCall?.functionCalls ?? []) {
      const request = typeof call.args?.request === 'string' ? call.args.request.slice(0, 4000) : '';
      if (call.name === LIVE_ASK_TOOL && request.trim()) {
        this.calls.add(call.id);
        this.deps.emit({ type: 'tool', id: call.id, request });
      } else {
        this.respond(socket, call.id, call.name, { error: 'Unknown tool.' });
      }
    }
    if (message.sessionResumptionUpdate?.resumable && message.sessionResumptionUpdate.newHandle) {
      this.handle = message.sessionResumptionUpdate.newHandle;
    }
    // The service is about to end the session: a new one carries on from the handle
    if (message.goAway) socket.close(1000);
  }

  /** His voice, 16 kHz mono. Dropped while the connection is not ready. */
  audio(samples: Float32Array): void {
    if (!this.ready || !this.socket) return;
    this.socket.send(
      JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: pcm16Base64(samples) } } }),
    );
  }

  /** What Ava did for an `ask_ava` call, said back to Gemini so it can tell him. */
  toolResult(id: string, result: { answer: string } | { error: string }): void {
    // The connection the call came on is gone: the answer is in the chat, and the new session goes on from there
    if (!this.socket || !this.calls.delete(id)) return;
    this.respond(this.socket, id, LIVE_ASK_TOOL, result);
  }

  private respond(socket: LiveSocket, id: string, name: string, response: unknown): void {
    socket.send(JSON.stringify({ toolResponse: { functionResponses: [{ id, name, response }] } }));
  }

  stop(): void {
    this.session++;
    this.options = null;
    this.ready = false;
    this.calls.clear();
    this.cancelConnect?.();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      try {
        socket.close(1000);
      } catch {
        // already closed
      }
      this.deps.emit({ type: 'status', status: 'off' });
    }
  }
}

function parse(data: unknown): ServerMessage | null {
  try {
    const text = typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString('utf8');
    return JSON.parse(text) as ServerMessage;
  } catch {
    return null;
  }
}

/** A close before the session started, in plain words. */
export function closeReason(code: number, reason: string): string {
  if (/api key|permission|unauthori[sz]ed|forbidden/i.test(reason)) return 'Google refused the Gemini key.';
  if (/quota|exhausted|rate/i.test(reason)) return 'The Gemini key is over its limit for now.';
  if (/model|not found|not supported/i.test(reason)) return 'Google does not offer that live voice model to this key.';
  return code === 1006 ? 'Google could not be reached for the live voice.' : 'Google ended the live voice.';
}
