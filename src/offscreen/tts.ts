import { setAudioSinkId } from '@extension/shared';

export interface TtsPlayerCallbacks {
  onEnded: () => void;
  onError: (message: string) => void;
  // How far the clip has got, as a share of it, for a clip played with a track
  onProgress?: (track: string, share: number) => void;
}

/**
 * Plays audio the background already turned into speech (the Gemini engine). System voices never
 * reach here - they speak straight from the background through `chrome.tts`. One `<audio>` element,
 * one clip at a time; a `data:` URL needs no network fetch, which the offscreen document has no
 * reason to make.
 */
export class TtsPlayer {
  private readonly audio: HTMLAudioElement;
  private stopping = false;
  // The clip now playing: the reading it belongs to, and where in it to start once its length is known
  private track: string | null = null;
  private from = 0;

  constructor(private readonly callbacks: TtsPlayerCallbacks) {
    this.audio = new Audio();
    this.audio.addEventListener('ended', () => this.callbacks.onEnded());
    this.audio.addEventListener('loadedmetadata', () => {
      if (this.from > 0 && Number.isFinite(this.audio.duration))
        this.audio.currentTime = this.from * this.audio.duration;
    });
    this.audio.addEventListener('timeupdate', () => {
      const { currentTime, duration } = this.audio;
      if (this.track && !this.stopping && duration > 0) this.callbacks.onProgress?.(this.track, currentTime / duration);
    });
    this.audio.addEventListener('error', () => {
      if (this.stopping) return;
      this.callbacks.onError(this.audio.error?.message || 'Playback failed');
    });
  }

  /** Switches the speaker this plays through (Settings › Voice devices). */
  setOutputDevice(deviceId: string | null): void {
    void setAudioSinkId(this.audio, deviceId);
  }

  /** Plays a clip, from `from` (a share of it, 0 to 1), reporting its progress under `track`. */
  play(dataUrl: string, from = 0, track: string | null = null): void {
    this.stopping = false;
    this.from = from;
    this.track = track;
    this.audio.pause();
    this.audio.src = dataUrl;
    this.audio.currentTime = 0;
    void this.audio.play().catch(error => {
      if (!this.stopping) this.callbacks.onError(String(error));
    });
  }

  stop(): void {
    this.stopping = true;
    this.track = null;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
  }

  playing(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }
}
