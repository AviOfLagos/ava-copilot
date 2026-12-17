import type { AssistantModel } from '@protocol';

/**
 * The model providers Settings offers (D7a). Each speaks the OpenAI chat API at its address; Ava Brain's loop uses
 * any of them the same way. A local one (Ollama, LM Studio) needs no key and sends nothing off this Mac.
 */
export interface ModelChoice {
  id: string;
  label: string;
}

export interface ModelPreset {
  provider: string;
  label: string;
  baseUrl: string;
  // The provider's current top models, best first; the first is where the form starts. Once its key is kept, the
  // provider's own list is offered too, and "Another model" takes any name
  models: ModelChoice[];
  needsKey: boolean;
}

// Checked against each provider's models page on 2026-11-30
export const MODEL_PRESETS: ModelPreset[] = [
  {
    provider: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen · everyday work and agents' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon · strongest reasoning' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon · fast, mid-priced' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash · fast' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite · cheapest' },
    ],
    needsKey: true,
  },
  {
    provider: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 · best for most work' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 · balanced' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 · fast' },
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 · hardest reasoning' },
    ],
    needsKey: true,
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol · everyday work and agents' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra · hardest reasoning' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra · fast' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna · cheapest' },
    ],
    needsKey: true,
  },
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [
      { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5' },
      { id: 'google/gemini-4-neon', label: 'Gemini 4 Neon' },
    ],
    needsKey: true,
  },
  {
    provider: 'ollama',
    label: 'Ollama (on this Mac)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: [{ id: 'qwen3.8', label: 'Qwen 3.8' }],
    needsKey: false,
  },
  {
    provider: 'lmstudio',
    label: 'LM Studio (on this Mac)',
    baseUrl: 'http://127.0.0.1:1234/v1',
    models: [],
    needsKey: false,
  },
  { provider: 'custom', label: 'Another (OpenAI-compatible)', baseUrl: '', models: [], needsKey: true },
];

/**
 * Models their providers have retired or are retiring, by the start of their name. A model kept from before shows
 * why it may stop answering, so he picks another before it does.
 */
const RETIRING: { prefix: RegExp; note: string }[] = [
  { prefix: /^(models\/)?gemini-(1\.|2\.0|2\.5-(pro|flash)$)/, note: 'Google is retiring this model.' },
  { prefix: /^(gpt-[34]|gpt-5(-|$)|gpt-5\.[123]\b|gpt-5\.4-nano)/, note: 'OpenAI is retiring this model.' },
  { prefix: /^claude-(instant|[23]|(3-5|3-7)-)/, note: 'Anthropic has retired this model.' },
];

export function retiringNote(model: string): string | null {
  const name = model.trim().replace(/^[a-z-]+\//, '');
  return RETIRING.find(item => item.prefix.test(name))?.note ?? null;
}

// Names a provider lists that are not for talking to: speech, pictures, video, embeddings
const NOT_CHAT =
  /(embed|tts|image|imagen|veo|audio|live|realtime|transcribe|whisper|dall-e|moderation|computer-use|aqa)/i;

/** The dropdown's models: the top ones first, then the provider's own list and the browser's, each once. */
// Local model families that cannot take tools (Ollama refuses them with "does not support tools"): they still
// answer in plain words, but cannot look up, open pages, send or remember. Ava Brain asks them without tools.
const NO_TOOLS =
  /^(?:[\w.-]+\/)?(?:gemma\d*n?|llama2|codellama|tinyllama|phi[23](?:\.\d)?|orca-mini|vicuna|starcoder2?)(?:[:\-_.]|$)/i;

/** Whether a model is one known to take no tools (shown as "talks only" in the pickers). */
export function takesNoTools(id: string): boolean {
  return NO_TOOLS.test(id);
}

export function modelChoices(preset: ModelPreset, ...more: string[][]): ModelChoice[] {
  const seen = new Set(preset.models.map(item => item.id));
  const extra: ModelChoice[] = [];
  for (const id of more.flat()) {
    if (!id || seen.has(id) || retiringNote(id) || NOT_CHAT.test(id)) continue;
    seen.add(id);
    extra.push({ id, label: takesNoTools(id) ? `${id} · talks only, no tools` : id });
  }
  extra.sort((a, b) => a.id.localeCompare(b.id));
  return [...preset.models, ...extra];
}

export const presetFor = (provider: string): ModelPreset =>
  MODEL_PRESETS.find(preset => preset.provider === provider) ?? MODEL_PRESETS[MODEL_PRESETS.length - 1];

/** What to send for the form, or why not. */
export function modelFromForm(form: { provider: string; baseUrl: string; model: string }): AssistantModel | string {
  const baseUrl = form.baseUrl.trim();
  const model = form.model.trim();
  if (!model) return 'Say which model.';
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'The address must start with https://.';
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol === 'http:' && !local) return 'Use https:// for a model that is not on this Mac.';
  } catch {
    return 'The address is not a web address.';
  }
  return { provider: form.provider, baseUrl, model };
}

/** The address's origin, or '' when it is not one. */
export function originOf(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).origin;
  } catch {
    return '';
  }
}
