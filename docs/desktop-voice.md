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
- Talking over Ava pauses her. If what he said turns out to be nothing, or her own words heard back, she carries on;
  otherwise she stops and his words are sent. See "Her voice is never his" below.
- A cough or a knock is not a turn: under 300 ms of loud audio is dropped. Nothing he says while Ava thinks is taken.
  An answer that is not read (an error) gives the turn back after two seconds.
- **Stop**, **Escape**, or leaving the chat ends it, and the microphone is let go (macOS's orange dot goes).
- Anything said that would send, post, buy or delete still waits for his click, exactly as typed. Spoken words can
  come from a speaker in the room.
- Later, optionally: Gemini Live, the extension's live voice, for faster talk. It bills per second on his key, so it is
  his choice and off by default. Not built.

## Her voice is never his (fixed 2026-12-02)

Avi saw Hands-free write Ava's own voice down as his. The cause: `speechSynthesis` hands the words to macOS, which
plays them outside Chromium. Chromium's echo canceller (asked for on every microphone) only removes sound Chromium
itself played, so her voice reached the microphone whole. Measured on the MacBook Air's speakers at volume 88, the same
sentence: played by macOS, the microphone heard her at a median RMS of 0.047 and peaks of 0.48 (39 of 83 frames over
the old 0.05 bar for talking over her); played by the window, a median of 0.0002 and a peak of 0.009, about 45 dB less.
Fed back into the loop, the old code sent her sentence as his message; the new one does not even write it down.

Three layers, each enough on its own most of the time:

1. **She is played by the window.** `src/main/say.ts` renders each sentence with the Mac's own voices
   (`/usr/bin/say -o … --data-format=LEI16@22050`, the words on stdin, his chosen voice or his language's), and
   `voice/player.ts` plays it through Web Audio, two sentences rendered ahead so there is no gap (about 0.7 s before
   the first word). Same voices, same controls, free and offline. If a line cannot be rendered, the rest of it goes to
   the system voice as before.
2. **A double-talk guard** (`voice/echo.ts`, Geigel's rule from phone echo cancellers). The window knows how loud she
   is playing at every moment, so while she plays the microphone counts as him only when it is three times (about
   10 dB) above what her voice has been reaching it. It starts cautious and learns that share as she speaks, never
   from moments he may be talking, so loud speakers raise the bar and headphones lower it. His voice must fill 300 ms
   of a 700 ms window (speech dips between syllables), and the 400 ms before is kept so his first word is not cut.
   Her echo lingers 300 ms after she stops (the extension's `ECHO_TAIL_MS`, `src/offscreen/voice.ts`).
3. **Her words heard back are dropped.** Whatever is written down is compared, word pair by word pair, with what she
   said in the last 30 s; mostly hers means not his (short commands like "stop" and "wait" always count as his).

Talking over her pauses rather than stops her, and she resumes when it was not him: LiveKit Agents' "false
interruption" handling (`resume_false_interruption`) and Pipecat's interruption strategies. Considered and not taken:
Silero VAD through `@ricky0123/vad-web` (onnxruntime-web needs wasm and an AudioWorklet module, which the window's
CSP does not serve from file://; the extension's speech gate plus the guard above is enough once the echo is
cancelled), and a realtime speech model (OpenAI Realtime, Gemini Live) for turn-taking, which bills per second.

Checked with real audio through this Mac's speakers: an Electron page played her sentence both ways while recording
the microphone, and a second voice played by macOS (a person in the room, as far as the canceller knows) talked over
her. Fed into `TalkLoop`: her voice alone is never written down; the second voice paused her 0.4 s after it began and
was sent. Tests: `desktop/src/renderer/__tests__/voice-{talk,echo,player}.test.ts`, `desktop/src/main/__tests__/say.test.ts`.

## Microphone and speaker

Settings › Voice › Voice output has **Microphone** and **Speaker** (`voice/devices.ts`), kept in the window like the Mac
voice. Nothing chosen means the Mac's default; a chosen device that is unplugged falls back to the default, and the row
says so. Every microphone in the app asks for the echo canceller. Her voice plays on the chosen speaker
(`AudioContext.setSinkId`), and "Hear it" now plays the way the chat does (rendered Mac voice, chosen speaker).

## Hands-free settings and Check voice

Settings › Voice › Hands-free:

- **How long Ava waits for you to finish** is the extension's `turnPatience` (meeting-settings, shared with Chrome). In
  the app it sets the pause that ends his turn in Hands-free: Quick 0.7 s, Normal 1 s, Let me think 1.8 s.
- **Check voice** is the app's "Check this computer" (`voice/check.ts`). It needs no talking and plays nothing aloud:
  the microphone is opened once (which one, echo cancelling on), Ava's voice renders a sentence (how fast against its
  length), and the local speech model writes that sound down (share of the words right, and how long it took). Each
  line says what to do when something is off.

Not in the app yet: the extension's vocabulary (its words live in the extension's own database, not in Ava Brain) and
its voice presets (they choose between engines the app does not have).

## V4: a voice that sounds like a person (2026-12-07)

Avi called the app's voice "the browser-nonsense voice". The cause was found in the code, not the engine: with no
voice chosen, the window took the first local voice for his language from the Mac's list, and the first `en_US` voice
there is **Albert**, a 1990s joke voice (`say -v ?` lists them alphabetically). Every answer was read in it.

- **Natural voice (default).** Kokoro-82M with the `af_heart` voice, the one Avi uses for his build-in-public videos,
  made by Ava Brain on this Mac (`companion/src/voice/speak.ts`, `kokoro-worker.ts`). It runs in a worker thread of its
  own on onnxruntime-node (native, several cores), with eSpeak NG phonemes (`phonemizer`, Apache-2.0 wrapper), the
  extension's own text fixes (`@voice-text`). The thread is needed twice over: the model keeps a core busy, and the
  phoneme library sets process-wide crash handlers, which must not be Ava Brain's. The model is let go after ten
  quiet minutes (it holds about 650 MB) and loads again in half a second.
- **Downloaded on one click, with the size shown**: Settings › Voice › Voice output › Natural voice, "Download 328 MB"
  (`/desktop/v1/voice/download` still refuses without `confirmed: true`). Pinned files with sizes and SHA-256 sums
  (`companion/src/voice/catalog.ts`). Until it is there, nothing waits: the main process reads with the Mac voice.
- **Played by the window**, as before: the main process asks Ava Brain for each sentence (`ava:speak` with
  `kokoro:<voice>`, `src/main/voice-engine.ts`) and the window plays the WAV through Web Audio, so the echo canceller,
  the double-talk guard, barge-in and the player bar work unchanged. A sentence the natural voice cannot say (not
  downloaded, Ava Brain off, a broken output) is read by the Mac voice instead.
- **The Mac voice fallback never picks a joke voice** (`src/shared/mac-voices.ts`): voices he added (Premium,
  Enhanced) first, then the good built-in ones (Daniel, Samantha, Karen, Moira, Tessa, Rishi), the old flat Siri-era
  ones after, joke voices only if he chooses one by name.
- Settings › Voice › Voice in this app lists the natural voices (Heart, Michael, Emma, George) above the Mac's own.

### Choosing by measurement

Apple M3, 8 cores, 16 GB, macOS 26.7, measured in Ava Brain's own runtime (Node 24, transformers.js 4.3.1,
onnxruntime-node 1.30). Test audio is synthetic only (Kokoro and Mac voices reading ten assistant-style sentences, four
of them with Nigerian-English words and phrasing, each clean and with a "radio" of other speech and hiss about 12 dB
under): no real voices. No Nigerian-accented synthetic voice exists on this Mac, so the Nigerian rows test the words,
not the accent; a check with his own voice is still due.

**Speaking**

| Engine | First short sentence | Real-time factor | Download | Quality |
|---|---|---|---|---|
| Mac `say` (Albert / Samantha) | 0.5–0.7 s for a whole line | n/a | none | robotic / dated |
| Kokoro 8-bit (extension's file) | 0.79 s | 0.40 | 92 MB | good |
| Kokoro half precision | 0.54 s | 0.27 | 163 MB | **4 of 40 sentences came out as silence (NaN)**: not used |
| **Kokoro full precision** | **0.46 s** (0.41 s through the built thread) | **0.24–0.30** | 328 MB | best; Avi's own voice |
| Gemini TTS (cloud) | not measured: no key for Ava is reachable from a build session | | none | |

Through a scratch Ava Brain's HTTP route: first sentence after start 1.0 s (model load included), "Sure, I can help with
that." 0.45 s, a 100-character sentence 1.55 s for 6 s of speech.

**Listening** (word error rate, lower is better; time per 4-second sentence)

| Engine | All | Clean | Radio | Nigerian words | Median time | Download |
|---|---|---|---|---|---|---|
| **Apple SpeechTranscriber (macOS 26, on device)** | **4.9 %** | 4.8 % | 5.0 % | 10.2 % | **0.12 s** | none (part of macOS) |
| Moonshine base (today's default) | 5.6 % | 5.0 % | 6.2 % | 10.2 % | 0.15 s | 67 MB |
| Whisper base | 5.7 % | 5.3 % | 6.1 % | 9.9 % | 0.60 s | 80 MB |

All three trip on the same words ("Abeg", "naira", "Ikeja"); vocabulary hints did not change Apple's result.

**End of turn**: Pipecat's Smart Turn v3.2 (BSD-2, 8.7 MB) runs in 60 ms on one core. On synthetic speech it calls a
finished sentence finished 94 % of the time and a sentence stopped at a pause between words unfinished 39 %
(synthetic voices end every fragment with falling pitch, so this is a floor, not its real rate).

## V5: the Mac listens itself (2026-12-07)

- His words are written down by **Apple's on-device SpeechTranscriber** (macOS 26), through `ava-listen`
  (`desktop/native/ava-listen.swift`), a small helper the app carries in `Contents/Resources/bin`, built by
  `package-mac.mjs` with the Mac's Swift compiler and signed with the app. The main process runs it once per thing he
  said (`src/main/listen.ts`): the samples go in on stdin, the words come back, a private temporary file is deleted.
  0.19 s a sentence including the helper's start; the most accurate of the three measured (see "Choosing by
  measurement"), and it knows Nigerian English (`en-NG`) and many other languages.
- Nothing to download: Talk and Hands-free start at once, with no model question. The model in Ava Brain (V2) is used
  only where the Mac cannot listen: macOS before 26, a language macOS has not installed (Ava never asks macOS to
  download one), or the helper failing; Settings › Voice › Voice input says which.
- macOS 26.7 did not ask for speech-recognition permission. `NSSpeechRecognitionUsageDescription` is set in case a later
  version does.

## V6: knowing when he has finished (2026-12-07, #35)

- Hands-free used to wait for a fixed pause (1 s on "normal") and then answer, so it cut in on a slow thinker and lagged
  on a quick one. Now, at a **400 ms** pause, the app sends the last 8 s of what he said to Ava Brain's
  `/desktop/v1/voice/turn`, which runs **Smart Turn v3.2** (`companion/src/voice/turn.ts`, onnxruntime-node, one
  thread) and answers how likely it is that he finished.
- Likely finished (0.5, or 0.7 on "patient"): Ava answers at once. Likely mid-thought: she waits for
  max(his pause setting, 2.5 s). He speaks again: the verdict is dropped. Ava Brain off, slow (over 1.5 s) or the
  model not downloaded: the plain pause decides, as before (`src/renderer/voice/talk.ts`).
- The model is one click in Settings › Voice › Hands-free ("Smart pauses", 8.7 MB, checked sums).
- Checked through a scratch Ava Brain: 12 of 12 whole synthetic sentences judged finished, about 60 ms an answer. Of the
  same sentences cut at 55 %, 7 of 12 were judged unfinished; most of the others stop on a phrase that is itself
  complete ("How far with the report?").

## V7: the live voice (Gemini Live, 2026-12-08)

Avi heard Kokoro and the Mac's voices and called them robotic. Hands-free now talks through **Gemini Live with native
audio** by default: Gemini hears him and answers in its own voice in real time, and he can talk over her.

- **Key stays in Ava Brain.** The app's main process asks Brain's `/desktop/v1/voice/live-token`, which mints a
  one-use ephemeral token, locked to the Live model, with his Gemini key from Settings › Models
  (`companion/src/voice/live-token.ts`). The main process opens the Live socket with that token (`desktop/src/main/live.ts`).
  The window's CSP allows no network, so the socket cannot live there.
- **Audio.** The window streams the microphone (16 kHz, echo-cancelled) to main over IPC. It plays her 24 kHz voice
  with Web Audio on his chosen speaker (`voice/live-player.ts`), so Chromium's echo canceller removes her voice from
  the mic. Gemini's own activity detection decides turns (the "How long Ava waits" setting maps to its silence
  length). When he starts talking, it sends `interrupted`, and the window drops what is queued at once.
- **Tools.** Live has one tool, `ask_ava`. His request goes to the chat as his message, so it runs Ava's normal
  assistant with every tool, approval and gate. Her answer, question or note comes back as text, and Live says it in
  a sentence or two. A request still running after 3 minutes is reported as "in the chat".
- **Voice.** The Settings › Voice › Live voice setting, shared with the extension. The default is Aoede.
- **Fallback.** No Gemini model in Settings › Models, no key, offline, or a refused key: the note says why, and
  Hands-free uses the voices on this Mac (V3–V6). Settings › Voice › Hands-free voice picks "On this Mac" for good.
- Privacy: while Live is on, his voice goes to Google. The setting says so.

## Order

1. V1 alone: no new dependency, small, and useful at once.
2. V2: the model store and transcription in Ava Brain, the Talk button, and Settings › Voice › Voice input.
3. V3: the Hands-free loop on top of V1 and V2, nothing new to install.

Each is its own PR: a review subagent, green CI, merge, install, then a check on the installed app.

## Not in the app

The wake word, the meeting recorder, ambient listening and the voice health check stay in the extension. They are
about the browser's computer, tabs and calls.

## V8: the floor (#45)

One voice at a time. Everything the app says goes through `desktop/src/renderer/voice/floor.ts` (plain code, tested in
`voice-floor.test.ts`): a request for his click first, then an answer to him, then an update. After an agent speaks,
another agent waits for his reply or the pause (2 minutes). Stop silences whoever speaks and holds the queue until his
next message; Quiet and Do not disturb speak nothing (the line is only kept as a caption); each agent can be muted;
a line he asks for with the speaker button plays at once. The speaking widget (`Player` in `App.tsx`) shows who speaks,
Pause/Play, Skip, Stop, Quiet and Hide, and stays up while Quiet is on so he can turn the voice back on. Today only Ava
and her chat speak in the app; agents plug in with `voice.speak(id, text, { who, kind })`. Not built yet: a settings
field for the pause, a mute button on each agent's card, and replay from the feed.

## Default recogniser in the extension (#42)

The extension's default recogniser is Moonshine **base**, the most accurate local one measured (5.6 % against Whisper
base's 5.7 %, and four times faster; `storage/lib/settings/voiceMeasured.ts`). A test fails if the default is not the
best measured, or if it is a recogniser nobody measured (Moonshine tiny). Settings already says it is English-only.
Still due: the same table from Avi's own recordings with a radio in the background.

## V8 follow-ups (#45, #42)

- Settings › Voice › Hands-free has **Wait before another agent speaks** (No wait, 1, 2, 5, 10 minutes; default 2).
  Each helper row in a chat has **Mute** / **Unmute** for its voice. Both are kept in the window
  (`voice/floor-prefs.ts`) and picked up by the chat's voice at once.
- **Captions** (under the chat's player) lists the last lines said or held back, with who said them, and **Replay**
  plays one again at once.
- The "every control works" test is `voice-floor.test.ts` and `voice-floor-prefs.test.ts`: two agents, a busy run of
  say / skip / stop / quiet / mute, and one voice at most at any moment. It is not an Electron end-to-end test.
- **Listening eval (#42):** `companion/src/voice/wer.ts` scores recognisers by word error rate and speed, and says which
  should be the default. Still needed: recordings of Avi's own voice with a radio playing, each with the words said, run
  through every recogniser; the result goes into `src/storage/lib/settings/voiceMeasured.ts`, which a test already
  holds the default to.

## Listening sounds do not stop her (#35)

While Hands-free is speaking and he says only "mm-hm", "uh huh", "I see", "got it" (`isBackchannel`; "yes" and "okay" are not counted, they may answer her question),
`src/offscreen/voice-intents.ts`), she carries on and does not answer it. "Yeah but wait" is still an interruption.
Not done: semantic end-of-turn on the extension's Gemini Live path (needs `inputTranscription` timing measured on a
real Live session first), false-interruption resume there, and the tone hint.
