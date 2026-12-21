# #145: how many runs chain three or more non-browser tool calls?

**Answer: not known yet. No go and no stop for the read-only pilot (#139).** The data that exists cannot separate browser steps from data-tool calls, and there is too little of it. A two-number counter (#484) fixes that, and a week of use then gives the share.

## What was measured

Source: the local run log in Ava Brain (`ava.db`, table `run_log`, `companion/src/runs/store.ts`). It is content-free by design: kind, model, tokens, time, outcome, `steps`, retries. I read counts only, no words. The Brain's trace files (`companion/src/traces`) hold full page text and answers, so I did not open them.

| Run kind | Runs | 3 or more steps | 5 or more steps | Average steps |
|---|---:|---:|---:|---:|
| chat | 10 | 2 | 1 | 1.3 |
| job (routine, agent) | 7 | 4 | 3 | 3.1 |
| helper | 3 | 0 | 0 | 1.0 |
| whatsapp | 0 | - | - | - |
| **all** | **20** | **6 (30%)** | **4 (20%)** | **1.9** |

Window: 9 to 21 December 2026, one Mac. Eight of the 20 runs have 0 steps.

## Why this is not an answer

- `steps` counts model steps, browser actions included. A run with 3 steps may be three clicks. So 30% is an upper bound for "three or more non-browser calls", not the share.
- 20 runs is too few, and none came from WhatsApp, the channel #137 values most.
- The extension's runs (the navigator in the browser) are not in this log at all. The usage meter there records tokens by role and chat, not tools (`src/background/usage/meter.ts`).
- The "average tokens spent on in-between results" the issue asks for needs the same counters. Not computable.

## The signal that exists

Jobs (routines and agents) chain the most: 4 of 7 had three or more steps. That fits the plan's claim that routines are the best fit for code mode. One kind, seven runs, so weak evidence.

## Against the thresholds in code-mode.md §3.6

The first threshold is "less than about one run in five chains three or more non-browser calls". The upper bound (30%) is above it, the real share is unknown, so the threshold is neither passed nor failed.

## Follow-up

[#484](https://github.com/AviOfLagos/ava-copilot/issues/484): add `nonBrowserCalls` and `longestChain` to each run-log line, content-free, and report the share by kind. Re-read this note after a week of use.

## Effect on the plan

#139 says "do only if the research says it pays". It does not say that yet, so #139 and #140 stay blocked. #138 (typed plans) and #137 (find_action) do not depend on this number, and #137 is unaffected.
