import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  COMPANION_DEFAULT_PORT,
  COMPANION_HOST,
  DESKTOP_ROUTES,
  DESKTOP_TOKEN_FILE,
  DESKTOP_VOICE_ROUTES,
  TWIN_SLOW_ROUTES,
  desktopTranscribeReplySchema,
  desktopSpeakReplySchema,
  desktopTurnReplySchema,
  desktopLiveTokenReplySchema,
  desktopReplySchema,
  desktopStatusSchema,
  keysViewReplySchema,
  desktopAgentsViewReplySchema,
  desktopAgentCommandReplySchema,
  modelStatusReplySchema,
} from '@protocol';
import type {
  AssistantModel,
  DesktopAgentCommandRequest,
  DesktopReply,
  DesktopStatus,
  KokoroVoice,
  ListenModelId,
} from '@protocol';
import { z } from 'zod';

/**
 * The app's line to Ava Brain on this Mac (docs/desktop-app.md): the desktop token from Ava Brain's data folder,
 * sent with no Origin. Only the main process holds it; the window asks through IPC. Ava Brain writes a new token
 * at every start, so a refused call reads the file again once.
 */

export interface BrainLocation {
  base: string;
  tokenPath: string;
}

/** Where Ava Brain listens and keeps its token: the same variables as Ava Brain's own config. */
export function brainLocation(env: NodeJS.ProcessEnv = process.env, home = homedir()): BrainLocation {
  const port = Number(env.AVI_BRAIN_PORT ?? COMPANION_DEFAULT_PORT);
  const dataDir = env.AVI_BRAIN_HOME ?? join(home, 'Library', 'Application Support', 'Avi Brain');
  return {
    base: `http://${COMPANION_HOST}:${Number.isInteger(port) ? port : COMPANION_DEFAULT_PORT}`,
    tokenPath: join(dataDir, DESKTOP_TOKEN_FILE),
  };
}

export class BrainError extends Error {
  constructor(
    readonly kind: 'off' | 'auth' | 'refused',
    message: string,
    // Ava Brain's HTTP status, when it answered
    readonly status?: number,
  ) {
    super(message);
  }
}

const okSchema = z.object({ ok: z.literal(true) });
const sendReplySchema = z.object({ ok: z.literal(true), id: z.string(), browserOpen: z.boolean() });
const messagesReplySchema = z.object({
  ok: z.literal(true),
  replies: z.array(desktopReplySchema),
  browserOpen: z.boolean(),
  lastSeq: z.number().int().nonnegative(),
});

export interface BrainClientDeps {
  location: BrainLocation;
  fetch?: typeof fetch;
  readToken?: (path: string) => Promise<string>;
  newRequestId?: () => string;
  // Ava Brain lacks a route this app uses (an older build answers): told so the app can start the matching one.
  // Returns true when it is doing that
  onOlder?: () => boolean;
}

// What Ava Brain's router says for a path it does not have (companion/src/http/server.ts). Any other 404 is a route
// that exists and said "not found" itself (no Gemini key for live voice, an unknown chat): its own words are shown
const NO_SUCH_ROUTE = 'There is nothing here.';

export type AgentClick = Omit<DesktopAgentCommandRequest, 'requestId'>;

export class BrainClient {
  private token: string | null = null;
  private readonly fetch: typeof fetch;
  private readonly readToken: (path: string) => Promise<string>;
  private readonly newRequestId: () => string;

  constructor(private readonly deps: BrainClientDeps) {
    this.fetch = deps.fetch ?? fetch;
    this.readToken = deps.readToken ?? (async path => (await readFile(path, 'utf8')).trim());
    this.newRequestId = deps.newRequestId ?? (() => crypto.randomUUID());
  }

  status(): Promise<DesktopStatus> {
    return this.call(DESKTOP_ROUTES.status, {}, desktopStatusSchema);
  }

  send(chatId: string, text: string) {
    return this.call(DESKTOP_ROUTES.send, { requestId: this.newRequestId(), chatId, text }, sendReplySchema);
  }

  /**
   * The answers after `after`. Ava Brain numbers them from 1 again when it restarts: when its newest is below
   * `after`, the window's place is gone, so everything it has now is read and `restarted` says so.
   */
  async replies(after: number): Promise<{ replies: DesktopReply[]; restarted: boolean }> {
    const reply = await this.call(DESKTOP_ROUTES.messages, { after }, messagesReplySchema);
    if (reply.lastSeq >= after) return { replies: reply.replies, restarted: false };
    const again = await this.call(DESKTOP_ROUTES.messages, { after: 0 }, messagesReplySchema);
    return { replies: again.replies, restarted: true };
  }

  /** The Keys view (#61): asks waiting for him, live runs, the activity log, the agents and their switches. */
  keys() {
    return this.call(DESKTOP_ROUTES.keys, {}, keysViewReplySchema);
  }

  keysAnswer(id: string, answer: 'done' | 'cant') {
    return this.call(DESKTOP_ROUTES.keysAnswer, { requestId: this.newRequestId(), id, answer }, okSchema);
  }

  keysAgent(name: string, off: boolean) {
    return this.call(DESKTOP_ROUTES.keysAgent, { requestId: this.newRequestId(), name, off }, okSchema);
  }

  /** The Agents screen (#38): the extension's agents as it last sent them, and how his last clicks went. */
  agents() {
    return this.call(DESKTOP_ROUTES.agents, {}, desktopAgentsViewReplySchema);
  }

  agentCommand(command: AgentClick) {
    return this.call(
      DESKTOP_ROUTES.agentsCommand,
      { requestId: this.newRequestId(), ...command },
      desktopAgentCommandReplySchema,
    );
  }

  /** Ava's model on this Mac (D7a), with the capabilities and whether each is connected. Never the key. */
  model() {
    return this.call(DESKTOP_ROUTES.model, {}, modelStatusReplySchema);
  }

  /** His click in Settings; the key goes on to the Keychain. null forgets the model and its key. */
  setModel(model: AssistantModel | null, key?: string) {
    return this.call(DESKTOP_ROUTES.modelSet, { requestId: this.newRequestId(), model, key }, modelStatusReplySchema);
  }

  /**
   * A feature view's own route (docs/desktop-port.md): any `/desktop/v1/…` route of Ava Brain, its reply as Ava Brain
   * gave it. The view checks the shape it expects; the desktop token stays here.
   */
  view(path: string, body: unknown): Promise<unknown> {
    if (!isViewPath(path)) return Promise.reject(new BrainError('refused', 'That is not a route of the Ava window.'));
    // A view's long work (reading a large export, a draft from a model on this Mac) is given the time it takes
    return this.call(path, body ?? {}, z.unknown(), true, SLOW_VIEWS.has(path) ? SLOW_VIEW_TIMEOUT_MS : undefined);
  }

  /** His recorded words, written down on this Mac by the local speech model (docs/desktop-voice.md, V2). */
  transcribe(id: ListenModelId, language: string, samples: Float32Array) {
    const audio = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
    // The first use loads the model, and a minute of speech takes a few seconds to write down
    return this.call(
      DESKTOP_VOICE_ROUTES.transcribe,
      { id, language, audio },
      desktopTranscribeReplySchema,
      true,
      TRANSCRIBE_TIMEOUT_MS,
    );
  }

  /** A sentence in Ava's natural voice (Kokoro, docs/desktop-voice.md, V4), made on this Mac: a WAV file. */
  async speak(text: string, voice: KokoroVoice, speed: number): Promise<Uint8Array> {
    // The first sentence also loads the model (about a second)
    const reply = await this.call(
      DESKTOP_VOICE_ROUTES.speak,
      { text, voice, speed },
      desktopSpeakReplySchema,
      true,
      SPEAK_TIMEOUT_MS,
    );
    return new Uint8Array(Buffer.from(reply.audio, 'base64'));
  }

  /** How sure the end-of-turn model is that he finished (docs/desktop-voice.md, V6): the last 8 s of what he said. */
  async endOfTurn(samples: Float32Array): Promise<number> {
    const last = samples.subarray(Math.max(0, samples.length - 8 * 16_000));
    const audio = Buffer.from(last.buffer, last.byteOffset, last.byteLength).toString('base64');
    // A pause is not waited on: an answer later than this is no use
    const reply = await this.call(DESKTOP_VOICE_ROUTES.turn, { audio }, desktopTurnReplySchema, true, 1500);
    return reply.complete;
  }

  /** A one-use Gemini Live token for one connection (V7): Ava Brain mints it with his Gemini key, which stays there. */
  async liveToken(model: string): Promise<{ token: string; endpoint: string }> {
    const reply = await this.call(DESKTOP_VOICE_ROUTES.liveToken, { model }, desktopLiveTokenReplySchema, true, 15_000);
    return { token: reply.token, endpoint: reply.endpoint };
  }

  /** He stopped her: Ava Brain drops the sentences asked for before now that it has not made yet. */
  async speakCancel(before: number): Promise<void> {
    await this.call(DESKTOP_VOICE_ROUTES.speakCancel, { before }, z.object({ ok: z.literal(true) }));
  }

  private async call<S extends z.ZodType>(
    path: string,
    body: unknown,
    schema: S,
    again = true,
    timeoutMs = 8000,
  ): Promise<z.infer<S>> {
    if (!this.token) {
      try {
        this.token = await this.readToken(this.deps.location.tokenPath);
      } catch {
        throw new BrainError('off', 'Ava Brain is not running on this Mac.');
      }
    }
    let response: Response;
    try {
      response = await this.fetch(`${this.deps.location.base}${path}`, {
        method: 'POST',
        // No Origin: Node's fetch sends none, and Ava Brain refuses one on these routes
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new BrainError('off', 'Ava Brain is not running on this Mac.');
    }
    if (response.status === 401 && again) {
      // Ava Brain started again since: its token is new
      this.token = null;
      return this.call(path, body, schema, false, timeoutMs);
    }
    if (response.status === 404) {
      const reply = (await response.json().catch(() => null)) as { error?: { message?: unknown } } | null;
      const message = reply?.error?.message;
      if (typeof message === 'string' && message && message !== NO_SUCH_ROUTE) {
        throw new BrainError('refused', message.slice(0, 300), 404);
      }
      throw new BrainError(
        'refused',
        this.deps.onOlder?.()
          ? 'Ava Brain is restarting to match this app. Try again in a moment.'
          : 'This Ava Brain is older than the app. Update it.',
      );
    }
    if (!response.ok) {
      const reply = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new BrainError(
        response.status === 401 ? 'auth' : 'refused',
        reply?.error?.message ?? `Ava Brain said ${response.status}.`,
        response.status,
      );
    }
    return schema.parse(await response.json());
  }
}

// A view's route: under /desktop/v1/, lowercase words and slashes only (no dots, no query, no way out of the prefix)
export const VIEW_PATH = /^\/desktop\/v1\/[a-z0-9-]+(?:\/[a-z0-9-]+){0,4}$/;
export const VIEW_BODY_MAX = 512_000;
const TRANSCRIBE_TIMEOUT_MS = 90_000;
const SPEAK_TIMEOUT_MS = 30_000;
const SLOW_VIEWS = new Set<string>(TWIN_SLOW_ROUTES);
const SLOW_VIEW_TIMEOUT_MS = 5 * 60_000;

// The window's own routes have their own IPC, each with its own checks (checkModelSet, isAgentName…): not through here
const BUILT_IN = Object.values(DESKTOP_ROUTES).filter(route => route.startsWith('/desktop/v1/'));

export function isViewPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    VIEW_PATH.test(path) &&
    !BUILT_IN.some(route => path === route || path.startsWith(`${route}/`))
  );
}
