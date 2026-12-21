# Ava Brain agent evals (offline)

Each eval starts the real eve agent from a **saved conversation** (`t.session({ history })`) and grades only the next
answer, so the earlier turns cost no model call. The model is a scripted stand-in and Ava Brain's internal API is a
stand-in too (`stand-in.ts`), so nothing needs a key or the network and CI runs them.

Run: `pnpm test:evals` (in `companion/`). Fixtures are invented; keep it that way, the repo is public.

- `history/reads-saved-conversation`: the saved turns and the profile instructions reach the model; one call.
- `history/asks-before-posting`: a post waits for his click and nothing runs before it.
- `history/reads-without-asking`: a known-safe read runs at once, after a saved tool exchange.

To grade a real model's wording, add `t.judge(...)` evals against a live profile; they are not run in CI (#48).
`AVI_BRAIN_EVALS=1` (set by `evals.config.ts` only) lets `eve eval` read the agent's info; Ava Brain never sets it.
