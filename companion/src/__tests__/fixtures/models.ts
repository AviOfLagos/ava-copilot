import type { ModelsMirror } from '@protocol';

// Made-up providers only: the repo is public
export function mirror(changes: Partial<ModelsMirror> = {}): ModelsMirror {
  const row = (key: string) => ({ key, costUsd: 0.12, tokens: 3400, calls: 4 });
  return {
    providers: [
      {
        id: 'openai',
        name: 'OpenAI',
        type: 'openai',
        baseUrl: null,
        local: false,
        hasKey: true,
        keyOptional: false,
        health: { status: 'ok', checkedAt: 1000, models: 12, error: null },
      },
      {
        id: 'ollama',
        name: 'Ollama',
        type: 'ollama',
        baseUrl: 'http://localhost:11434',
        local: true,
        hasKey: false,
        keyOptional: true,
        health: null,
      },
    ],
    models: [
      {
        providerId: 'openai',
        model: 'gpt-test',
        label: 'GPT test',
        local: false,
        tags: ['chat'],
        inputUsdPerM: 1,
        outputUsdPerM: 4,
      },
      {
        providerId: 'ollama',
        model: 'llama-test',
        label: 'llama-test',
        local: true,
        tags: ['chat'],
        inputUsdPerM: null,
        outputUsdPerM: null,
      },
    ],
    roles: [
      {
        role: 'smart',
        own: { providerId: 'openai', model: 'gpt-test' },
        using: { providerId: 'openai', model: 'gpt-test' },
        standIn: false,
        options: ['openai:gpt-test', 'ollama:llama-test'],
      },
    ],
    light: { preferLocalLight: true, fallbackLocal: true },
    spend: { today: row('today'), dailyCostCapUsd: 5, unpricedDailyTokenCap: 2_000_000 },
    usage: { days: [row('2026-11-28')], models: [row('openai:gpt-test')] },
    updatedAt: 1000,
    ...changes,
  };
}
