import type { KokoroVoice } from '@protocol';

/** Between Ava Brain and its voice thread (kokoro-worker.ts). */
export interface KokoroRequest {
  id: number;
  text: string;
  voice: KokoroVoice;
  speed: number;
}

export type KokoroResult = { id: number; samples: Float32Array } | { id: number; error: string };
