/**
 * The live voice's setup (docs/desktop-voice.md, V7), shared by the main process (which sends it) and the window
 * (Settings › Voice). Gemini Live with native audio: it hears him and answers in its own voice, in real time.
 */

// The Live model the extension's voice also uses (src/storage/lib/settings/meetingSettings.ts)
export const LIVE_MODEL = 'gemini-3.8-live';
export const LIVE_ASK_TOOL = 'ask_ava';

// The extension's default (Settings › Voice › Live voice, shared with it); his choice there wins
export const DEFAULT_LIVE_VOICE = 'Aoede';
// A Gemini prebuilt voice name: one capitalised word
export const LIVE_VOICE_NAME = /^[A-Z][a-z]{2,20}$/;
export const liveVoiceOf = (name: string | null | undefined): string =>
  name && LIVE_VOICE_NAME.test(name) ? name : DEFAULT_LIVE_VOICE;

export interface LiveStartOptions {
  model: string;
  voice: string;
  // BCP-47, his language (Settings › Voice)
  language: string;
  // How long a pause ends his turn
  patience: 'quick' | 'normal' | 'patient';
}

export type LiveEvent =
  | { type: 'status'; status: 'connecting' | 'listening' | 'reconnecting' | 'off'; error?: string }
  // 16-bit PCM at 24 kHz, base64: her voice
  | { type: 'audio'; data: string }
  // He started talking over her: what is queued stops now
  | { type: 'interrupted' }
  | { type: 'heard'; text: string }
  | { type: 'said'; text: string }
  | { type: 'turn' }
  // She needs Ava's tools: the window asks the chat and answers with liveToolResult
  | { type: 'tool'; id: string; request: string };

export const LIVE_OUTPUT_RATE = 24_000;

const SILENCE_MS = { quick: 700, normal: 1200, patient: 2000 } as const;

/** What she is told: who she is, how to talk, and that everything she does goes through Ava's chat. */
export function liveInstructions(language: string): string {
  const nigerian = /^en-NG$/i.test(language)
    ? ' He speaks Nigerian English: expect a Nigerian accent, Nigerian names and places, and Pidgin words; understand them as English.'
    : '';
  return [
    'You are Ava, his personal assistant, talking with him out loud on his Mac. Sound like a warm, quick, capable person on a call: short sentences, natural rhythm, no lists, no markdown, never read out links or ids.',
    `He speaks ${language}.${nigerian}`,
    `You can do things only through the ${LIVE_ASK_TOOL} tool: his calendar, email, messages, files, tasks, the web, his browser, remembering things, anything about his work or accounts. Whenever he asks for something like that, or for a fact you are not sure of, call ${LIVE_ASK_TOOL} with his request in his own words and full detail. Before calling it, say a few words such as "One moment, I'll check" so he is not left in silence.`,
    `When ${LIVE_ASK_TOOL} answers, tell him the result in one to three spoken sentences, and offer the next step if there is one. If it asks him a question or needs his approval, ask him plainly; his yes goes back through ${LIVE_ASK_TOOL}. Never invent a result.`,
    'If he talks over you, stop and listen. If you did not catch him, ask him to say it again.',
  ].join('\n');
}

/** The session's first message. */
export function liveSetup(options: LiveStartOptions, resumeHandle: string | null) {
  return {
    setup: {
      model: `models/${options.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: liveVoiceOf(options.voice) } } },
      },
      systemInstruction: { parts: [{ text: liveInstructions(options.language) }] },
      realtimeInputConfig: {
        automaticActivityDetection: {
          // Slow to decide he started, so a cough or a trace of her own voice does not cut her off
          startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
          endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
          silenceDurationMs: SILENCE_MS[options.patience] ?? SILENCE_MS.normal,
          prefixPaddingMs: 200,
        },
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      tools: [
        {
          functionDeclarations: [
            {
              name: LIVE_ASK_TOOL,
              description:
                "Asks Ava's assistant, which has all of his tools, accounts and memory, to do or find something. Returns its answer as text.",
              parameters: {
                type: 'OBJECT',
                properties: {
                  request: { type: 'STRING', description: 'What he asked for, in his own words, with every detail.' },
                },
                required: ['request'],
              },
            },
          ],
        },
      ],
      sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
      contextWindowCompression: { slidingWindow: {} },
    },
  };
}
