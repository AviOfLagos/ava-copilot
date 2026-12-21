// What Ava Brain's packages carry that it never loads, taken out of the app (scripts/package-mac.mjs). Each rule
// here was checked against what Node resolves when Ava Brain runs; the packaging step loads the speech runtime from
// the trimmed folder afterwards, so a rule that went too far stops the build instead of shipping.
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Whole packages Node never loads in Ava Brain:
// - onnxruntime-web is the browser build of the speech runtime. @huggingface/transformers' Node build
//   (dist/transformers.node.mjs) has the part of it that it uses compiled in and runs onnxruntime-node.
export const UNUSED_PACKAGES = ['onnxruntime-web'];

// onnxruntime-node's library is there twice as whole files (the release has a link that the install copies):
// its binding loads libonnxruntime.1.dylib (otool -L), never the versioned copy.
const ONNX_VERSIONED = /^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/;

// Files no running program reads: source maps (only a debugger reads them) and type declarations
const NOT_RUN = /\.(map|d\.ts|d\.mts|d\.cts)$/;

const sizeOf = path => {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0);
};

const remove = (path, removed) => {
  removed.bytes += sizeOf(path);
  removed.paths.push(path);
  rmSync(path, { recursive: true, force: true });
};

/** Takes the unused parts out of a node_modules folder; returns what went. Never follows a link. */
export function pruneBrainModules(modules) {
  const removed = { bytes: 0, paths: [] };
  for (const name of UNUSED_PACKAGES) {
    const path = join(modules, name);
    if (existsSync(path)) remove(path, removed);
  }
  const onnx = join(modules, 'onnxruntime-node/bin/napi-v6');
  if (existsSync(onnx)) {
    for (const platform of readdirSync(onnx)) {
      for (const arch of readdirSync(join(onnx, platform))) {
        const dir = join(onnx, platform, arch);
        const files = readdirSync(dir);
        // Only where the library it loads is there too
        if (!files.includes('libonnxruntime.1.dylib')) continue;
        for (const file of files.filter(name => ONNX_VERSIONED.test(name))) remove(join(dir, file), removed);
      }
    }
  }
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && NOT_RUN.test(entry.name)) remove(path, removed);
    }
  };
  walk(modules);
  return removed;
}
