import { VOICE_MODEL_CATALOG } from '@voice-catalog';
import type { CatalogComponent, CatalogFile } from '@voice-catalog';
import type { VoiceModelId } from '@protocol';

/**
 * The files of every model the app may keep (docs/desktop-voice.md): the extension's own pinned listening models, and
 * Ava's natural voice. Each file is at an exact revision with its size and SHA-256 sum, so nothing else is fetched.
 *
 * Kokoro here is the full-precision model, not the extension's 8-bit one: measured in Ava Brain on an M3 (2026-12-07,
 * docs/desktop-voice.md "Choosing by measurement"), it makes speech about 3.5 times faster than it is spoken against
 * 2.5 times for 8-bit, and it is the same voice as Avi's own videos. The half-precision file is smaller but gave
 * silence (NaN) on 4 sentences in 40, so it is not used.
 */

const KOKORO =
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231';
const file = (path: string, bytes: number, sha256: string): CatalogFile => ({
  path,
  url: `${KOKORO}/${path}`,
  bytes,
  sha256,
});

export const KOKORO_COMPONENT: CatalogComponent = {
  id: 'kokoro',
  files: [
    file('config.json', 44, 'df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f'),
    file('tokenizer.json', 3497, '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34'),
    file('tokenizer_config.json', 113, 'be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20'),
    file('onnx/model.onnx', 325532232, '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb'),
    file('voices/af_heart.bin', 522240, 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b'),
    file('voices/am_michael.bin', 522240, '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1'),
    file('voices/bf_emma.bin', 522240, '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73'),
    file('voices/bm_george.bin', 522240, 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc'),
  ],
};

// Pipecat's Smart Turn v3.2 (BSD 2-Clause), the CPU build: hears from the sound of his voice whether he finished
const SMART_TURN = 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93';
export const SMART_TURN_FILE = 'smart-turn-v3.2-cpu.onnx';
export const SMART_TURN_COMPONENT = {
  // The extension's catalog type names its own components; this one is the app's alone
  id: 'smart-turn',
  files: [
    {
      path: SMART_TURN_FILE,
      url: `${SMART_TURN}/${SMART_TURN_FILE}`,
      bytes: 8679182,
      sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f',
    },
  ],
} as unknown as CatalogComponent;

export type AppVoiceCatalog = Record<VoiceModelId, CatalogComponent>;

export const APP_VOICE_CATALOG: AppVoiceCatalog = {
  'moonshine-base': VOICE_MODEL_CATALOG['moonshine-base'],
  'whisper-base': VOICE_MODEL_CATALOG['whisper-base'],
  kokoro: KOKORO_COMPONENT,
  'smart-turn': SMART_TURN_COMPONENT,
};
