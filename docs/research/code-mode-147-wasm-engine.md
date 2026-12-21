# #147: does a WebAssembly JavaScript engine fit in the offscreen document?

**Answer: Yes. Use QuickJS (`quickjs-emscripten`, sync build).** It loads under Ava's real security rule with no manifest change, starts in tens of milliseconds, and an infinite loop and a large allocation are both stopped. Choose it over a sandbox page.

## Setup

`quickjs-emscripten` 0.32.0 with `@jitl/quickjs-wasmfile-release-sync`, bundled with esbuild into an extension page whose security rule is Ava's exact one: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';` (`wxt.config.ts:89`). Run in Chrome for Testing 1248 (Chromium), headless, 21 Dec 2026, on the dev Mac, three runs. Source: `docs/research/code-mode-147-spike/`. Not run in Avi's Brave: it was not touched; Brave is Chromium with the same WebAssembly rules, so repeat the run there once before shipping.

## Numbers

| What | Result |
|---|---|
| WebAssembly file | 503 KB (232 KB gzipped) |
| JavaScript glue, minified | about 52 KB |
| Load and compile the module | 16 to 50 ms |
| First runtime and context | 2 to 3 ms |
| Loop of 1,000,000 additions | 108 to 128 ms |
| 1,000 calls into a host function | 8 to 11 ms |
| 5 awaited host calls that resolve 20 ms later (a tool call) | about 110 ms, result correct |
| Page JavaScript heap with the engine loaded | about 2 MB |
| Memory cap set | 16 MB (`setMemoryLimit`) |

The plan guessed "about 1 MB"; the real cost is half of that.

## Limits are enforced

- **Infinite loop** (`while(true){}`): stopped by the interrupt handler after a 500 ms deadline, error `interrupted`.
- **Allocation bomb** (arrays pushed forever): stopped at the 16 MB cap in about 1.8 s, error `out of memory`. The page was not affected.
- **Nothing to reach:** inside the engine `fetch`, `XMLHttpRequest`, `chrome`, `localStorage`, `indexedDB`, `process`, `window`, `document`, `WebSocket` and `setTimeout` are all `undefined`. Only functions the host binds exist.
- `eval` exists inside the engine and is harmless there: it can only build code in the same empty world.

## What to do with it

1. **Run the engine in a Worker inside the offscreen document.** The interrupt handler only fires on the engine's own thread; a loop blocks that thread for the deadline (500 ms here). In a Worker the offscreen page stays responsive and a hard `terminate()` is a second kill switch.
2. **The sync build is enough for tool calls.** Host calls that return promises, awaited by the program, worked in the sync build. The larger asyncify build is not needed.
3. **No manifest change** and no new sandbox page: `wasm-unsafe-eval` is already allowed.
4. Plain JavaScript only; no TypeScript (as the plan says).

## Decision

Engine: QuickJS in the offscreen document (option B in `code-mode.md` §3.3). A sandbox page (option A) is not needed. Neither is blocked by this research: the open question for #139 is #145, whether the pilot pays at all (see `code-mode-145-tool-chains.md`).

## Not covered

Startup in Avi's Brave; peak memory of the whole WebAssembly instance (only the JS heap was read); behaviour when Chrome unloads the offscreen document mid-program (handled by the do-once keys in #140); a program written by a model.

## Reproduce

Bundle `entry.mjs` with esbuild into `ext/entry.js` (`--bundle --format=esm --loader:.wasm=file`), copy `emscripten-module.wasm` from `@jitl/quickjs-wasmfile-release-sync/dist` next to it with `manifest.json` and `t.html` (and an empty `sw.js`), then `SPIKE_DIR=<folder holding ext/> node run.mjs` from the repo root with Chrome for Testing installed.
