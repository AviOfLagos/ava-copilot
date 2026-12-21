# Extension performance baseline

Measured 2026-12-21 on `feat/restyle` at `36781aa7` (v0.2.7), production build (`pnpm build`), Chrome for Testing
headless on an Apple Silicon Mac that was also running other builds, so timings carry noise: compare builds A/B in
one sitting rather than against these absolute numbers.

Reproduce. Never run node or python on `dist/` itself: snare reads minified bundles as payloads and blocks it.

- **Sizes:** `BUNDLE_REPORT=1 pnpm build` writes `.output/bundle-report/*.json` from the build in memory
  (`scripts/perf/bundle-report.ts`): every file's size, the JavaScript each entry loads up front, and what it is made
  of by package. `du -sh dist` and `ls -l dist/background.js` give the totals.
- **Runtime:** `PERF_RUNS=7 PERF_IDLE_MINUTES=10 PERF_JSON=<file> node --test e2e/perf/extension.perf.mjs` after
  `pnpm build`. It's a test on the e2e harness: a scripted model on localhost, nothing leaves the machine,
  notifications held. It isn't part of `pnpm test:e2e`.

## Sizes (`dist/`)

| What | Size |
| --- | --- |
| Whole build | 69.3 MB, 61 files |
| Speech runtime (`ort-wasm-simd-threaded.{jsep,asyncify}.wasm`, two variants) | 53.9 MB |
| Vosk worker (`vosk/vosk-worker.js`, "Hey Ava") | 4.3 MB |
| Speech workers (`tts.worker`, `asr.worker`) | 2.0 MB + 0.55 MB |
| Locales (en, pt_BR, zh_TW) | 1.0 MB |
| All JavaScript | 14.0 MB |

Per entry, the JavaScript a page or worker must load before it runs (entry script plus the chunks it preloads):

| Entry | JS loaded up front |
| --- | --- |
| Service worker (`background.js`, one file) | 4,603 KB |
| Side panel (`sidepanel.html`) | 2,512 KB |
| Settings (`options.html`) | 1,656 KB |
| Workflows page (`workflows.html`) | 714 KB |
| Graph page (`graph.html`) | 467 KB |
| Offscreen document (`offscreen.html`) | 190 KB |
| Content script (`content-scripts/content.js`, every frame of every page) | 3 KB |

What the biggest bundles hold (from a source-map build):

- **Service worker** (3.7 MB mapped): puppeteer-core 468 KB, `@ai-sdk/openai` 298 KB, chromium-bidi 173 KB,
  `src/storage/lib` 155 KB, `@ai-sdk/google` 139 KB, `@ai-sdk/anthropic` 120 KB, `ai` 101 KB, zod 100 KB, ajv 98 KB,
  dexie 96 KB, OpenRouter 88 KB, `@ai-sdk/xai` 80 KB.
- **Side panel** eager chunks: `sidepanel` 734 KB (parse5 121 KB, streamdown 80 KB, marked 46 KB, micromark…),
  a shared chunk named `live-orb` 954 KB (storage, settings sections, every place's screens, motion), `WorkflowsPlace`
  400 KB (zod, `@xyflow/react`, dagre, croner), `theme` 224 KB (react-dom, d3), `GraphView` 147 KB
  (react-force-graph). Nothing in the panel was lazy-loaded.

## Runtime

| Measure | Value | How |
| --- | --- | --- |
| Side panel open | 783–1,970 ms (median of 7; the spread is machine load); 102–286 ms in the later A/B rounds on a quieter machine | `sidepanel.html` in a tab, navigation start → chat box drawn |
| Side panel DOMContentLoaded | 518–1,066 ms | Navigation Timing |
| Service worker start | 151–273 ms; 64–120 ms in the later A/B rounds | stop the worker, wake it with a port, until its top-level script has run |
| Service worker memory | 17.6 MB JS heap | `Runtime.getHeapUsage` at idle |
| Side panel memory | 18.6–23.3 MB JS heap | after it settles |
| Alarms | 9 alarms, 545 wake-ups an hour | `chrome.alarms.getAll()` |
| Worker at idle (10 min, no pages open) | awake 100% of the time, 0 restarts | `ServiceWorker.workerVersionUpdated` |
| Content script on page load | +1.4 ms script time per page (1.9 vs 0.5 ms), every frame | CDP `ScriptDuration`, fixture page with vs without the extension |

Alarms at idle: `jobs` 30 s, `desktop-remote-keepalive` 30 s, `meeting-autojoin` 30 s, `ambient-check` 1 min,
`wake-check` 1 min, `calendar-check` 1 min, `morning-brief` 15 min, `tasks-expiry` 1 h, `ambient-retention` 6 h. Three
30-second alarms mean the worker never reaches Chrome's 30-second idle stop, so it is never asleep.

## After

Filled in as each change merges (A/B in one sitting, same machine).

| Change | Before | After |
| --- | --- | --- |
| #494 lazy panel places, Knowledge, Settings | panel JS up front 2,512 KB; Settings page 1,656 KB; panel open 213 ms, DOMContentLoaded 127 ms | 1,861 KB; 1,133 KB; 111 ms, 63 ms |
| #496 drop the empty content script | 1 content script in every frame; +1.2 ms script per page load | none; +0.4 ms (0.3 ms with no extension) |
| #497 stub chromium-bidi | `background.js` 4,603 KB, worker heap 17.5 MB | 4,431 KB, 17.3 MB; start time unchanged within noise |

Not done here, filed instead: alarms keep the worker awake (#498), lazy Settings sections (#499), features shipped in
both the extension and the app (#500, for Avi), and dead files / locales (#501).
