import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pruneBrainModules } from '../../../scripts/brain-prune.mjs';

let root: string;
const file = (path: string, text = 'x') => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('pruneBrainModules', () => {
  it('takes out what Ava Brain never loads and keeps what it runs', () => {
    root = mkdtempSync(join(tmpdir(), 'brain-prune-'));
    file('onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'wasm'.repeat(100));
    file('onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib', 'lib');
    file('onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.30.0.dylib', 'lib');
    file('onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node', 'node');
    file('@huggingface/transformers/dist/transformers.node.mjs');
    file('@huggingface/transformers/dist/transformers.node.mjs.map');
    file('@huggingface/transformers/types/transformers.d.ts');
    file('zod/index.d.cts');
    file('zod/index.cjs');
    file('ai/dist/index.d.mts');
    file('ai/dist/index.mjs');

    const removed = pruneBrainModules(root);

    for (const gone of [
      'onnxruntime-web',
      'onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.30.0.dylib',
      '@huggingface/transformers/dist/transformers.node.mjs.map',
      '@huggingface/transformers/types/transformers.d.ts',
      'zod/index.d.cts',
      'ai/dist/index.d.mts',
    ])
      expect(existsSync(join(root, gone)), gone).toBe(false);
    for (const kept of [
      'onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib',
      'onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node',
      '@huggingface/transformers/dist/transformers.node.mjs',
      'zod/index.cjs',
      'ai/dist/index.mjs',
    ])
      expect(existsSync(join(root, kept)), kept).toBe(true);
    expect(removed.paths).toHaveLength(6);
    expect(removed.bytes).toBeGreaterThan(400);
  });

  it('keeps the versioned library where the one the binding loads is missing', () => {
    root = mkdtempSync(join(tmpdir(), 'brain-prune-'));
    file('onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.30.0.dylib', 'lib');
    pruneBrainModules(root);
    expect(existsSync(join(root, 'onnxruntime-node/bin/napi-v6/darwin/arm64/libonnxruntime.1.30.0.dylib'))).toBe(true);
  });

  it('does not follow a link out of the folder', () => {
    root = mkdtempSync(join(tmpdir(), 'brain-prune-'));
    const outside = mkdtempSync(join(tmpdir(), 'brain-prune-outside-'));
    writeFileSync(join(outside, 'kept.d.ts'), 'x');
    mkdirSync(join(root, 'pkg'), { recursive: true });
    symlinkSync(outside, join(root, 'pkg/linked'));
    pruneBrainModules(root);
    expect(existsSync(join(outside, 'kept.d.ts'))).toBe(true);
    rmSync(outside, { recursive: true, force: true });
  });
});
