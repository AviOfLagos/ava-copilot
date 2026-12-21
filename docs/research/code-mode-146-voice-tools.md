# #146: can the voice engine change its tool list after a session starts?

**Answer: No, not inside one connection.** Tools are fixed when the session starts. Voice can be trimmed, not loaded on demand. A reconnect carries a new setup, but whether the service honours changed tools on a resumed session is not documented and was not tested.

## Documentation (read 21 Dec 2026)

- Live API reference, `BidiGenerateContentSetup`: "Message to be sent in the first (and only in the first) `BidiGenerateContentClientMessage`. Contains configuration that will apply for the duration of the streaming RPC." `tools` is a field of it. https://ai.google.dev/api/live
- Besides the setup, the client can send three message kinds: `clientContent`, `realtimeInput` and `toolResponse`. The reference lists no message that adds or replaces tools. `clientContent` only appends conversation turns.
- Tool use guide: function declarations are "part of the session configuration". https://ai.google.dev/gemini-api/docs/live-tools
- Session resumption: a new connection passes the last `handle` in `setup.sessionResumption`. Handles live 2 hours (1 hour for `gemini-live-1` with no client). The docs say nothing about changing `tools` on resume.

## How Ava does it

`voiceSetup` (`src/offscreen/voice.ts:110`) puts the whole tool list into the one setup message: `tools: [{ functionDeclarations: options.tools }]`. The list is built once per session (`src/background/voice/manager.ts:404`: `VOICE_TOOLS` plus `registeredVoiceTools()`). A reconnect after a dropped socket or `goAway` sends the same setup again with the resume handle.

## Test result

**Not run against the live service.** It needs a Gemini key, and the instructions for this task forbid using Avi's keys. The answer rests on the documentation and the message list. A test with a throwaway key is a small job: open a session with tool A, resume with a setup carrying tool B, ask the model to call B.

## Economy voice is different

The economy mode (`src/background/voice/engines/economy.ts:119`) is an ordinary model call per turn with a `ToolSet`, so its tools can change every turn. Only Gemini Live is fixed.

## Effect on the code-mode plan

- `code-mode.md` §3.5 voice row ("tools are fixed at session setup (not confirmed)") is now confirmed by the documentation; updated.
- #137 (`find_action`) must leave Live voice out: trim its 64 declarations (about 5.6k tokens, #130) at session start, and let `do_task` carry heavy work as it does today.
- #138, #139, #140 are not affected: voice never runs programs itself.
