// Bundles Ava Brain into one file, dist/nex-brain.mjs. Its own sources, the shared protocol and the
// extension's workflow engine (engine, spec, templates, errors, retry) are compiled in; npm packages stay
// external and load from companion/node_modules.
import { chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(here, '..');
const outfile = resolve(here, 'dist/nex-brain.mjs');

await build({
  absWorkingDir: here,
  entryPoints: [resolve(here, 'src/main.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  tsconfig: resolve(here, 'tsconfig.json'),
  // Applied before any tsconfig paths, so the extension's own aliases (which reach React code) never apply
  alias: {
    '@protocol': resolve(repo, 'src/shared/lib/protocol/companion.ts'),
    // The twin (docs/twin): its own package, compiled in from source
    '@twin': resolve(repo, 'twin/src/index.ts'),
    '@engine': resolve(repo, 'src/background/workflows'),
    // The extension's pinned voice models (docs/desktop-voice.md, V2): the same files and sums
    '@voice-catalog': resolve(repo, 'src/shared/lib/voice-models/catalog.ts'),
    '@extension/shared': resolve(here, 'src/engine/shared.ts'),
    '@extension/storage': resolve(here, 'src/engine/storage-types.ts'),
  },
  external: ['zod', 'croner', 'ai', '@ai-sdk/*', '@modelcontextprotocol/*', 'eve', 'eve/*', 'baileys', '@huggingface/transformers'],
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'none',
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
console.log(`Built ${outfile}`);

// The Ava Keys masker: its own small file, node built-ins only, installed as ~/.ava-keys/mask (src/keys/install.ts)
const maskfile = resolve(here, 'dist/ava-keys-mask.mjs');
await build({
  absWorkingDir: here,
  entryPoints: [resolve(here, 'src/keys/mask.ts')],
  outfile: maskfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  logLevel: 'warning',
});
console.log(`Built ${maskfile}`);
