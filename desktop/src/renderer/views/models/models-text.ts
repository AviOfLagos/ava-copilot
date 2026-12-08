import { brainAddressFor } from '@protocol';
import type { DesktopModelsReply, MirrorProvider, MirrorRole, ModelsMirror } from '@protocol';

/**
 * The Models view's words (docs/desktop-port.md §3, models), the same as the extension's Models page so he finds
 * things in the same place in both. Plain functions, tested on their own.
 */

export const ROLE_WORDS: Record<MirrorRole, { label: string; hint: string }> = {
  fast: { label: 'Fast', hint: 'Quick, cheap steps: browsing, short answers.' },
  smart: { label: 'Smart', hint: 'Planning and hard questions. Also Ava’s model on this Mac.' },
  vision: { label: 'Vision', hint: 'Reads screenshots and images.' },
  local: { label: 'Local', hint: 'Private work that never leaves this computer.' },
  embed: { label: 'Embeddings', hint: 'Search by meaning in memory.' },
  transcribe: { label: 'Transcription', hint: 'Turns recordings into text.' },
  realtime: { label: 'Live voice', hint: 'Spoken conversations and live captions.' },
  tts: { label: 'Speech', hint: 'Reads answers aloud.' },
  search: { label: 'Web search', hint: 'Answers that look things up on the web.' },
  image: { label: 'Pictures', hint: 'Makes pictures from a description. Most cost a few cents each.' },
};

export const TABS = [
  { id: 'models', label: 'Models' },
  { id: 'roles', label: 'Roles' },
  { id: 'local', label: 'Local' },
  { id: 'usage', label: 'Usage' },
] as const;
export type ModelsTab = (typeof TABS)[number]['id'];

export const providerName = (mirror: ModelsMirror, id: string): string =>
  mirror.providers.find(item => item.id === id)?.name ?? id;

/** "OpenAI · gpt-5" for "<providerId>:<model>" or a target. */
export function modelName(mirror: ModelsMirror, target: { providerId: string; model: string } | string): string {
  const [providerId, ...rest] = typeof target === 'string' ? target.split(':') : [target.providerId, target.model];
  return `${providerName(mirror, providerId)} · ${typeof target === 'string' ? rest.join(':') : target.model}`;
}

export function summary(mirror: ModelsMirror): string {
  if (mirror.providers.length === 0) return 'No provider yet. Add a key in the browser’s Models page, or start Ollama.';
  const smart = mirror.roles.find(item => item.role === 'smart')?.using;
  return `${mirror.models.length} models on · smart work: ${smart ? modelName(mirror, smart) : 'Automatic (none available yet)'}`;
}

export function healthWord(provider: MirrorProvider): string {
  if (!provider.health || provider.health.status === 'unknown') return 'Not checked';
  return provider.health.status === 'ok' ? 'Answering' : 'Not answering';
}

export function providerHint(provider: MirrorProvider): string {
  const parts = [provider.local ? 'Local' : 'Cloud'];
  if (provider.health?.models) parts.push(`${provider.health.models} models`);
  parts.push(healthWord(provider));
  if (provider.health?.status === 'error' && provider.health.error) parts.push(provider.health.error);
  return parts.join(' · ');
}

export function keyWord(provider: MirrorProvider): string {
  if (provider.keyOptional && !provider.hasKey) return 'No key needed';
  return provider.hasKey ? 'Key in the browser' : 'No key';
}

export function money(usd: number): string {
  if (usd === 0) return '$0';
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
}

export function tokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}k`;
  return String(count);
}

/** The price per million tokens, in and out, or nothing when unknown. */
export function price(input: number | null, output: number | null): string | null {
  if (input === null && output === null) return null;
  return `${input === null ? '?' : money(input)} in · ${output === null ? '?' : money(output)} out per 1M tokens`;
}

// The browser sends at least once a minute while open; after this its picture is said to be old
export const STALE_MS = 3 * 60_000;

/** A line saying how current the browser's picture is, or null when it is current. */
export function freshness(reply: Pick<DesktopModelsReply, 'receivedAt'>, now: number): string | null {
  if (reply.receivedAt === null) {
    return 'Your models are kept by Ava in your browser. Open your browser and they show up here.';
  }
  const age = now - reply.receivedAt;
  if (age < STALE_MS) return null;
  const minutes = Math.round(age / 60_000);
  const when = minutes < 90 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`;
  return `This is how it looked ${when}, when your browser was last open. What you change here is done once your browser opens.`;
}

/** What Ava on this Mac uses now, in words. */
export function brainLine(brain: DesktopModelsReply['brain']): string {
  if (!brain.model) return 'No model is set for Ava on this Mac: chat waits for the browser.';
  if (!brain.ready) return `${brain.model.model} at ${hostOf(brain.model.baseUrl)} needs its key here.`;
  return `Ava answers on this Mac with ${brain.model.model} at ${hostOf(brain.model.baseUrl)}.`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Whether a pending change from this window waits for the browser for this role. */
export const pendingRole = (reply: DesktopModelsReply, role: MirrorRole) =>
  reply.pending.find(item => item.change.kind === 'role' && item.change.role === role) ?? null;

export const pendingSetting = (reply: DesktopModelsReply, key: 'preferLocalLight' | 'fallbackLocal') => {
  const found = reply.pending.find(item => item.change.kind === 'setting' && item.change.key === key);
  return found && found.change.kind === 'setting' ? found.change.value : null;
};

/**
 * When the browser's Smart role and Ava's model here differ (a key kept here is never dropped by a choice made in the
 * browser, so they can), what to say; null when they agree or there is nothing to compare.
 */
export function outOfStep(reply: DesktopModelsReply): string | null {
  const mirror = reply.mirror;
  const role = mirror?.roles.find(item => item.role === 'smart');
  const smart = role?.own ?? role?.using ?? null;
  if (!mirror || !smart || !reply.brain.model) return null;
  const provider = mirror.providers.find(item => item.id === smart.providerId);
  const address = provider ? brainAddressFor(provider.type, provider.baseUrl) : null;
  if (address && address.baseUrl === reply.brain.model.baseUrl && smart.model === reply.brain.model.model) return null;
  return `Ava on this Mac uses ${reply.brain.model.model}, but the browser’s Smart role uses ${modelName(mirror, smart)}. Choose ${modelName(mirror, smart)} below so both use one model (a cloud model asks for its key once).`;
}
