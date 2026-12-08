import type { AvaBridge } from '../../shared/ipc';
import type { LiveEvent, LiveStartOptions } from '../../shared/live';
import type { TalkPhase } from './talk';

/**
 * Hands-free through Gemini Live (docs/desktop-voice.md, V7). His microphone streams up all the time; Gemini decides
 * when he started and finished, answers in its own voice, and says when he talked over her, which stops her at once.
 * Whatever needs Ava's tools goes through the chat (`ask`), so the chat shows it and everything she does is checked
 * there as when he types.
 */

export interface LiveTalkDeps {
  bridge: Pick<AvaBridge, 'liveStart' | 'liveAudio' | 'liveToolResult' | 'liveStop' | 'onLive'>;
  player: { play(base64: string): void; flush(): void; readonly playing: boolean; close(): void };
  // Sends his request to the chat and resolves with Ava's answer (or question) as text
  ask: (request: string) => Promise<string>;
  onPhase: (phase: TalkPhase) => void;
  onError: (message: string | null) => void;
  later?: (run: () => void, ms: number) => void;
}

// How often the end of her voice is checked once Gemini finished the turn
const SETTLE_MS = 150;

export class LiveTalk {
  private phase: TalkPhase = 'off';
  private unsubscribe: (() => void) | null = null;
  // Bumped by start and stop: a late answer from an older conversation is dropped
  private run = 0;
  // A start waiting on the main process: a stop must reach it too
  private starting = false;

  constructor(private readonly deps: LiveTalkDeps) {}

  get current(): TalkPhase {
    return this.phase;
  }

  /** Starts a conversation; false (with the reason) when the live voice cannot start, so the Mac's voice is used. */
  async start(options: LiveStartOptions): Promise<{ ok: true } | { ok: false; message: string }> {
    this.stop();
    const run = ++this.run;
    this.unsubscribe = this.deps.bridge.onLive(event => {
      if (run === this.run) this.receive(event, run);
    });
    this.starting = true;
    const reply = await this.deps.bridge.liveStart(options).catch(() => ({
      ok: false as const,
      message: 'The live voice did not start.',
    }));
    if (run !== this.run) return { ok: false, message: 'Stopped.' };
    this.starting = false;
    if (!reply.ok) {
      this.unsubscribe?.();
      this.unsubscribe = null;
      return reply;
    }
    this.set('listening');
    return { ok: true };
  }

  /** One frame of his microphone, 16 kHz. */
  frame(samples: Float32Array): void {
    if (this.phase !== 'off') this.deps.bridge.liveAudio(samples);
  }

  stop(): void {
    this.run++;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.deps.player.flush();
    if (this.phase !== 'off' || this.starting) void this.deps.bridge.liveStop().catch(() => undefined);
    this.starting = false;
    this.set('off');
  }

  private set(phase: TalkPhase): void {
    if (phase === this.phase) return;
    this.phase = phase;
    this.deps.onPhase(phase);
  }

  private receive(event: LiveEvent, run: number): void {
    switch (event.type) {
      case 'status':
        if (event.status === 'off') {
          if (event.error) this.deps.onError(event.error);
          this.stop();
        }
        // Back after a dropped connection: a request it was waiting on is answered in the chat
        if (event.status === 'listening' && this.phase === 'waiting') this.set('listening');
        return;
      case 'heard':
        if (this.phase === 'listening') this.set('hearing');
        return;
      case 'audio':
        this.deps.player.play(event.data);
        this.set('speaking');
        return;
      case 'interrupted':
        this.deps.player.flush();
        this.set('hearing');
        return;
      case 'turn':
        this.settle(run);
        return;
      case 'tool':
        this.set('waiting');
        this.deps.ask(event.request).then(
          answer => {
            if (run === this.run) this.deps.bridge.liveToolResult(event.id, { answer });
          },
          error => {
            if (run !== this.run) return;
            this.deps.bridge.liveToolResult(event.id, {
              error: error instanceof Error ? error.message.slice(0, 400) : 'Ava could not do that.',
            });
          },
        );
        return;
      case 'said':
        return;
    }
  }

  /** Gemini finished the turn: once her voice has played out, it is his turn. */
  private settle(run: number): void {
    const later = this.deps.later ?? ((go: () => void, ms: number) => void setTimeout(go, ms));
    const check = () => {
      if (run !== this.run || this.phase === 'off' || this.phase === 'waiting') return;
      if (this.deps.player.playing) return later(check, SETTLE_MS);
      this.set('listening');
    };
    check();
  }
}
