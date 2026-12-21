import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
// eslint-plugin-import cannot read eve's conditional exports map; the names exist (tsc checks them)
// eslint-disable-next-line import/named
import { defineAgent, defineDynamic } from 'eve';
import { askUnlessKnownSafe } from './lib/approval-policy';
import { loadModel, profileIdOf } from './lib/avi-brain';

/**
 * Ava Brain's one generic worker agent. Each session runs as one of the user's agent profiles: Ava Brain
 * puts the profile id on the session, and the model, instructions and tools come from it.
 */
/**
 * When eve summarises older steps so a long task keeps going (#327): a fraction of the profile's context window. Below
 * eve's 0.9, because our profiles are often local models with small windows (32k by default) and one tool result can
 * be large, so the summary needs room before the next step overflows.
 */
const COMPACTION_THRESHOLD = 0.75;

export default defineAgent({
  compaction: { threshold: COMPACTION_THRESHOLD },
  // Only the profile's tools: no eve sandbox shell, no host-side web_fetch
  defaultTools: false,
  // One rule under every tool's own approval (eve keeps the stricter): a tool not on the known-safe list asks first
  approval: askUnlessKnownSafe,
  // Runs before every model call. The model is any OpenAI-compatible endpoint, and the context window is given so eve
  // never asks the AI Gateway catalog. The key is fetched (loadModel keeps it in memory for 30 s), never put in a memo,
  // so it never enters the session or eve's store.
  model: defineDynamic(async ctx => {
    const model = await loadModel(profileIdOf(ctx));
    const provider = createOpenAICompatible({ name: model.provider, baseURL: model.baseUrl, apiKey: model.apiKey });
    return { model: provider.chatModel(model.model), modelContextWindowTokens: model.contextWindow };
  }),
});
