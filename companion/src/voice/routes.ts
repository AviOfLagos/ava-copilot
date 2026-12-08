import {
  DESKTOP_VOICE_ROUTES,
  VOICE_AUDIO_BASE64_MAX,
  desktopTranscribeRequestSchema,
  desktopVoiceDownloadRequestSchema,
  desktopVoiceRemoveRequestSchema,
  desktopSpeakRequestSchema,
  desktopSpeakCancelRequestSchema,
  desktopTurnRequestSchema,
  desktopLiveTokenRequestSchema,
  TURN_AUDIO_BASE64_MAX,
} from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { ListenModels } from './models';
import { samplesFromBase64 } from './transcribe';
import type { Transcriber } from './transcribe';
import type { Speech } from './speak';
import type { LiveTokens } from './live-token';
import type { TurnDetector } from './turn';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

/** The window's voice routes (auth 'desktop'): the speech models, and his words written down on this Mac. */
export function voiceRoutes(deps: {
  models: ListenModels;
  transcriber: Transcriber;
  speech: Speech;
  turn: TurnDetector;
  live: LiveTokens;
}): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.models,
      name: 'desktop.voice.models',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json({ ok: true, models: await deps.models.status() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.download,
      name: 'desktop.voice.download',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        // `confirmed: true` is required by the schema: the app sends it only from his click on the size it showed
        const request = parse(desktopVoiceDownloadRequestSchema, body);
        await deps.models.download(request.id);
        return json({ ok: true, models: await deps.models.status() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.remove,
      name: 'desktop.voice.remove',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(desktopVoiceRemoveRequestSchema, body);
        await deps.models.remove(request.id);
        return json({ ok: true, models: await deps.models.status() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.transcribe,
      name: 'desktop.voice.transcribe',
      auth: 'desktop',
      rate: 'desktop',
      maxBodyBytes: VOICE_AUDIO_BASE64_MAX + 2_000,
      async handler({ body }) {
        const request = parse(desktopTranscribeRequestSchema, body);
        const text = await deps.transcriber.transcribe(request.id, samplesFromBase64(request.audio), request.language);
        return json({ ok: true, text: text.slice(0, 10_000) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.speak,
      name: 'desktop.voice.speak',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const arrived = Date.now();
        const request = parse(desktopSpeakRequestSchema, body);
        const audio = await deps.speech.speak(request.text, request.voice, request.speed, arrived);
        return json({ ok: true, audio: audio.toString('base64') });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.speakCancel,
      name: 'desktop.voice.speak.cancel',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        deps.speech.cancel(parse(desktopSpeakCancelRequestSchema, body).before);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.turn,
      name: 'desktop.voice.turn',
      auth: 'desktop',
      rate: 'desktop',
      maxBodyBytes: TURN_AUDIO_BASE64_MAX + 2_000,
      async handler({ body }) {
        const request = parse(desktopTurnRequestSchema, body);
        return json({ ok: true, complete: await deps.turn.complete(samplesFromBase64(request.audio)) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_VOICE_ROUTES.liveToken,
      name: 'desktop.voice.live-token',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const token = await deps.live.mint(parse(desktopLiveTokenRequestSchema, body).model);
        return json({ ok: true, ...token });
      },
    },
  ];
}
