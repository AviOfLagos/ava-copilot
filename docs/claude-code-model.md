# His Claude Code plan as Ava's model

Ava can answer Avi's chats with his own Claude Code plan (Pro or Max), on his own Mac. It is for his personal use only. It is not a feature to give to other people.

## How it works

- Ava Brain runs the official `claude` CLI that he installed and signed in to himself, in print mode: `claude -p --model sonnet|opus --output-format stream-json`. Code: `companion/src/models/claude-code.ts` (the runner) and `claude-code-model.ts` (an AI SDK model, so Ava's loop uses it like any other model).
- Ava never reads, copies, keeps or forwards Claude's sign-in. The CLI uses its own Keychain entry by itself. Ava has no claude.ai login of her own and never shows one. If he must sign in, Settings shows one line to run in Terminal: `claude auth login`.
- The status check runs `claude --version` and `claude auth status --json`. It reads only `loggedIn`, `authMethod` and `subscriptionType`. His email and organisation are never kept or passed on.
- The CLI gets none of Ava Brain's environment. It gets `HOME`, `USER`, the locale, a short `PATH` and nothing else, so no keys or tokens. An `ANTHROPIC_API_KEY` in Ava Brain's environment is dropped, so the answer always comes from his plan, never from API billing.
- Ava's system prompt goes in a 0600 file under Ava Brain's data folder (`--system-prompt-file`), not on the command line, because other programs can read command lines. The file is removed when the run ends.

## Tools: off, chat only (v1)

All of Claude Code's own tools are off: `--tools ""`, a `--disallowedTools` list as a second guard, `--strict-mcp-config` with an empty MCP config, `--setting-sources ""` (no hooks or settings from his files), `--disable-slash-commands`, and no `CLAUDE.md` or auto memory. The run happens in an empty folder. If the CLI's `init` event reports any tool or MCP server anyway, Ava stops the run before it answers (`tools-on`).

It answers window chats only. WhatsApp turns, memory learning, the twin's drafts, agents, jobs and helpers keep Settings' model and its tools. `ready()` still means "a model that can use Ava's tools"; `chatReady()` also counts the plan, and only the window's send routes use it.

Ava's own tools are not given to it either. The loop treats it as a model that takes no tools (`takesNoTools`), and the model refuses any call that brings tools. So in these chats Ava answers in words only, like the no-tools path from #442. Agents and helpers need tools, so they never run on it: they use Settings' model, or fail with a plain message if none is set.

**Why not expose Ava Brain as an MCP server to the CLI in v1.** Every tool call would have to pass Ava's permission layer from inside another agent's loop. That means approval codes, Auto mode, taint after outside content, `reviewAction`, and the #440 rules that Ava never edits her own code or loosens permissions. Claude Code has its own permission prompts and session state, so this needs a careful bridge (`--permission-prompt-tool`, per-turn taint, and stopping its own retries). That is too big to do safely in one step. Chat only is safe now, and the bridge can come later.

## Turning it on

- Settings › Models › "Your Claude Code plan" shows: found and signed in / found but not signed in / signed in with an API key / not installed. When something is missing, it shows the one line to paste in Terminal.
- "Use my Claude Code plan" (Sonnet) or "Use it with Opus". From then on, a chat that chose no other model answers with the plan. Settings' model stays as it is. "Stop using it" turns it off.
- A chat's model menu offers "Claude (your Claude Code plan) · Sonnet / Opus" only when the CLI is found and signed in, even when the plan is not the default.

## Usage limits

When the CLI says the plan is at its limit (a `rate_limit_event` with `status: rejected`, or a failed result that says so), Ava answers that turn with Settings' model. The answer begins with "(Your Claude Code plan reached its usage limit, so <model> answered this. It resets around <time>.)". Later turns go straight to that model until the reset time, or for 30 minutes if the CLI gave no time. With no other model set, he gets a plain message telling him to set one in Settings › Models. Settings shows the limit and who answers meanwhile.

## Anthropic's terms (checked 2026-12-17)

- Agent SDK overview (code.claude.com/docs/en/agent-sdk/overview): unless approved, Anthropic does not allow third-party developers to offer claude.ai login or rate limits for their products.
- Legal and compliance (code.claude.com/docs/en/legal-and-compliance): third-party developers may not offer Claude.ai login in their own apps. OAuth is for purchasers of Claude subscription plans. Advertised plan limits assume ordinary, individual use of Claude Code and the Agent SDK. Free, Pro, Max and Ultra plans fall under the Consumer Terms.

That is why this design drives his own, unmodified `claude` binary, signed in by him. Ava has no login, never touches the token, and the UI says the feature is for his personal use on his own Mac. Do not ship this to other users. A product offered to others must use API keys instead.

## Tests

`companion/src/__tests__/claude-code.test.ts` covers the runner with a fake `claude` script: its arguments, status, environment, the tools-on stop, limits and sign-out. It also covers the loop (chat only, no agents, the limit fallback) and the routes. The tests set `AVA_CLAUDE_BIN` to a path that does not exist, so no test runs the real CLI or touches an account. `desktop/src/renderer/__tests__/models-claude-code.test.ts` covers the Settings and menu wording.
