import type { AssistantModel } from '@protocol';

/**
 * The model providers Settings offers (D7a). Each speaks the OpenAI chat API at its address; Ava Brain's loop uses
 * any of them the same way. A local one (Ollama, LM Studio) needs no key and sends nothing off this Mac.
 */
export interface ModelPreset {
  provider: string;
  label: string;
  baseUrl: string;
  // A model to start from; he can type another
  model: string;
  needsKey: boolean;
}

export const MODEL_PRESETS: ModelPreset[] = [
  { provider: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini', needsKey: true },
  {
    provider: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-5-5',
    needsKey: true,
  },
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-5.5',
    needsKey: true,
  },
  {
    provider: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    needsKey: true,
  },
  {
    provider: 'ollama',
    label: 'Ollama (on this Mac)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    needsKey: false,
  },
  {
    provider: 'lmstudio',
    label: 'LM Studio (on this Mac)',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    needsKey: false,
  },
  { provider: 'custom', label: 'Another (OpenAI-compatible)', baseUrl: '', model: '', needsKey: true },
];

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
