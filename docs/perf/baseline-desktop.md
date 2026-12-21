# Desktop app and Ava Brain performance baseline

Measured 2026-12-21 on `feat/restyle`: **before** at `36781aa7`, **after** with #503–#506 (`abf47b71`). Built with
`pnpm package:mac` in a worktree, Apple Silicon Mac that was also running other builds, so compare A/B in one sitting.
Nothing touched the installed Ava: every run used a scratch home, data folder and port (47812–47814).

How it was measured (rigs kept in the session notes folder, `perf/`):

- **Window**: the built `dist/main.cjs` run by the repo's Electron with `launchctl`, the `ava://` handler, login items,
  notifications and the microphone prompt blocked, against a scratch Ava Brain. "Usable" is the chat box on screen and
  enabled, timed from process start.
- **Brain**: the app's bundled brain (`Contents/Resources/brain`) run with Ava's own binary as Node, timed to its first
  answer on `/v1/health`; CPU and memory from `ps` over the process tree.
- **Time to first token**: `/desktop/v1/chats/send` to a scratch brain whose model is a stand-in on loopback that
  answers at once, so the numbers are Ava Brain's own overhead.

## Headline

| What | Before | After | PR |
| --- | --- | --- | --- |
| Ava.app on disk | 709 MB | **484 MB** | #503 |
| Bundled Ava Brain | 449 MB | 227 MB | #503 |
| Window idle CPU, 5 min (window not in front) | 17.1% | **0.7%** | #506 |
| Window idle CPU, 30 s, in front | 14.1% | ~9% | #506 |
| Window cold start to a usable chat box (median, A/B interleaved) | ~273 ms | ~253 ms | #505 |
| `dist/main.cjs` | 1.84 MB | 1.32 MB | #505 |
| Chat list query, 32k messages (warm) | 36.7 ms | 10.2 ms | #504 |

## Everything measured

| What | Before | After |
| --- | --- | --- |
| Window: Electron ready / window created / page loaded / usable (ms, median) | 145 / 309 / 457 / 535 (first sitting, under load) | 84 / 162 / 238 / 322 |
| Window memory (browser + GPU + utility + page) | 202 + 92 + 47 + 139 MB | 199 + 99 + 47 + 139 MB |
| Brain first answer, warm (median of 3) | 249 ms | 256 ms |
| Brain first answer, first launch of a freshly copied app | 8.5 s (one run) | 0.3 s (one run) |
| Brain idle CPU, 5 min | 0.17% | 0.11% |
| Brain memory | 90–325 MB between runs (eve starts in the background); no change attributable | same |
| Brain: send → model called / answer stored (median of 7) | 3 ms / 17 ms | 3 ms / 15 ms |
| Brain: first chat after start, send → model called | 61 ms | 20 ms |

Where the window's idle CPU went: the rail orb's breath animated `box-shadow`, repainting every frame
(renderer 6.6% + GPU 6.7%). Any running CSS animation costs about 5% here even on the compositor, so the breath now
holds still while the window is not in front.

Where the brain's warm start goes: ~1 s of module loading in the instrumented run, ~250 ms to the first health answer
uninstrumented. Nothing waits on the network before it listens.

## Waste found and not fixed (issues filed)

- #508 The window reads Ava Brain by polling: answers every 1.5 s even when hidden, the running turn every 300 ms,
  status 5 s, Inbox 15 s, tasks 10 s/60 s, look 15 s. A push channel would cut idle wakeups and up to 300 ms of
  first-token delay on screen.
- #509 The bundled brain still carries build tools pulled in by eve (vite, rolldown, esbuild, lightningcss: ~60 MB).
- #510 The window is one 853 KB script (575 KB of it Ava's own pages); lazy-loading Settings and Knowledge would trim start.
- Dead code is thin: knip finds no unused files in `desktop/`, and in `companion/` only files that are entry points
  (`keys/mask.ts`) or documentation (`permissions/auto.ts`). Most "unused exports" are exported for tests. No TODOs or
  feature flags are left in either package.
