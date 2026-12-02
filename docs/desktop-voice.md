# Voice in the Ava app

Avi's words: "voice to text and text to voice, and then voice to voice". The extension has had all three for a long
time (offscreen recorder, local models, Gemini Live). The Ava app on the Mac has none: its chat is typed only. This is
the plan for giving the app its own voice. It works with Chrome closed, and it does not change the extension.

## Rules for every phase

- **Free and local by default.** Speaking uses the Mac's own voices, and listening uses a local model. No audio leaves
  the Mac unless Avi turns on a model that runs elsewhere. Nothing new is paid for without his OK.
- **It stays on this Mac.** Audio is caught and played in the app's window, which is Chromium. To be written down, a
  recording goes to Ava Brain on this Mac (V2) and is dropped once the words are out. Nothing is kept or sent on.
- **One conversation.** What he says goes into the chat on screen as an ordinary message, and what Ava answers is the
  ordinary answer. Spoken and typed Ava are the same Ava with the same history (as in the extension,
  `docs/voice-per-chat.md`).
- **His settings carry over.** "Read answers aloud" (off, when I used voice, always), the speaking rate and the
  language are the records Settings › Voice already shares with the extension (`tts-settings`, `voice-identity`).
- **The microphone is asked for on purpose.** The window's permission handler grants the microphone, and only to the
  app's own page. macOS asks once. Until the D8 signing step is done (`pnpm signing:setup`, docs/desktop-app.md
  §7.10), every new build is a new program to macOS, so it asks again after each update. The Ready screen shows when.

## V1: Ava speaks (text to voice)

- Each answer gets a speaker button. With "Read answers aloud" set to Always, an answer is read as it arrives. With
  "When I used voice", it is read only after a spoken message.
- Engine: the Mac's own voices (`speechSynthesis` in the window). They are free, offline and instant, and Avi can add
  better ones in System Settings › Accessibility › Spoken Content. Settings › Voice in the app gets a voice picker
  listing the Mac's voices for his language.
- Text is split into sentences (`splitSentences`, shared with the extension's local voice). Links, code and markdown
  marks are not read out.
- A player bar while it speaks, as in the extension (#241): pause/resume, skip to the next sentence, stop. Escape stops.
  Starting to talk or type stops it.
- Later, if the Mac voices are not good enough: Kokoro, the extension's local voice, runs in the window from the same
  pinned model catalog. That needs the model library (see V2), so it waits.

## V2: Ava listens (voice to text)

- A Talk button in the chat box. Click to start, click Stop (or press Enter to send at once), and the words land in
  the box to read over before sending. Escape drops the recording. It stops by itself just before a minute.
- Engine: a local speech model in Ava Brain (`companion/src/voice`), through transformers.js on onnxruntime-node:
  Moonshine base for English, Whisper base for his other languages. These are the extension's own pinned models
  (`src/shared/lib/voice-models/catalog.ts`): exact revisions and sha256 sums. It runs in Ava Brain, not the window,
  because the window's strict CSP (`connect-src 'none'`, no wasm from file://) stays as it is, and native code is
  several times faster. Measured: a 4-second sentence is written down in under a second, model load included.
- The window records with MediaRecorder, decodes at 16 kHz mono, and sends the samples over its own IPC
  (`ava.transcribe`, a minute at most) to `/desktop/v1/voice/transcribe`. The window's permission handler grants
  `media` for sound only, and only to the app's own page.
- The models are fetched once, after he clicks a button that shows the size (in the chat on the first click of Talk,
  or Settings › Voice › Voice input). The route refuses a download without `confirmed: true`. Ava Brain fetches only
  the catalog's addresses, checks each file's size and sum as it streams, and keeps them in
  `<data folder>/voice-models/<model>/`. A file that does not match is deleted with the rest of that model.
  transformers.js is set to never fetch anything itself.
- `@huggingface/transformers` 4.3.1 in companion/, the same version the extension pins (OK'd 2026-12-02). The app
  ships only this Mac's onnxruntime library (`package-mac.mjs` drops the others: 287 MB → about 85 MB), signed with
  Ava Brain's other native modules.
- "Read answers aloud: when I used voice" now reads the answer to a message he spoke.
- Fallback with no model: Gemini transcription, opt-in and off by default, labelled "audio goes to Google", on his
  own key. Not built yet: the local model is the default and works offline.

## V3: talking with Ava (voice to voice)

- A **Hands-free** button next to Talk. One click and it carries on: it listens, finds the end of what he said (a
  one-second pause), writes it down on this Mac (V2), sends it, reads Ava's answer aloud (V1, whatever "Read answers
  aloud" says), and listens again. A strip above the box says where the turn is (listening, hearing you, writing it
  down, thinking, speaking) and has **Stop**.
- The end of each turn is found by the extension's speech gate (`src/offscreen/vad.ts`, shared through the
  `@voice-gate` alias, unchanged). The loop is plain code, `desktop/src/renderer/voice/talk.ts` (`TalkLoop`), tested
  with synthetic audio and checked with a real spoken clip; `useTalk.ts` gives it the microphone (`LiveMic`, 16 kHz
  frames from a ScriptProcessor, since an AudioWorklet module is not served under the window's CSP), the chat and the
  voice.
- Talking over Ava stops her. While she speaks the gate wants a louder voice (0.05) held for 450 ms, so her own voice
  from the Mac's speakers does not count: the Mac voices are not echo-cancelled the way a call is. With headphones
  there is no echo at all.
- A cough or a knock is not a turn: under 300 ms of loud audio is dropped. Nothing he says while Ava thinks is taken.
  An answer that is not read (an error) gives the turn back after two seconds.
- **Stop**, **Escape**, or leaving the chat ends it, and the microphone is let go (macOS's orange dot goes).
- Anything said that would send, post, buy or delete still waits for his click, exactly as typed. Spoken words can
  come from a speaker in the room.
- Later, optionally: Gemini Live, the extension's live voice, for faster talk. It bills per second on his key, so it is
  his choice and off by default. Not built.

## Order

1. V1 alone: no new dependency, small, and useful at once.
2. V2: the model store and transcription in Ava Brain, the Talk button, and Settings › Voice › Voice input.
3. V3: the Hands-free loop on top of V1 and V2, nothing new to install.

Each is its own PR: a review subagent, green CI, merge, install, then a check on the installed app.

## Not in the app

The wake word, the meeting recorder, ambient listening and the voice health check stay in the extension. They are
about the browser's computer, tabs and calls.
