import { describe, expect, it, vi } from 'vitest';
import { isViewPath } from '../../main/brain';
import { DESKTOP_MODELS_ROUTES } from '@protocol';
import type { DesktopModelsReply, ModelsMirror } from '@protocol';
import {
  brainLine,
  freshness,
  modelName,
  money,
  outOfStep,
  pendingRole,
  pendingSetting,
  providerHint,
  summary,
} from '../views/models/models-text';

vi.mock('../views/models/ModelsView', () => ({ ModelsView: () => null }));
vi.mock('../views/models/models.css', () => ({}));

// Made-up providers only: the repo is public
const mirror = {
  providers: [
    {
      id: 'openai',
      name: 'OpenAI',
      type: 'openai',
      baseUrl: null,
      local: false,
      hasKey: true,
      keyOptional: false,
      health: { status: 'error', checkedAt: 1, models: 0, error: 'Key refused' },
    },
  ],
  models: [],
  roles: [
    { role: 'smart', own: null, using: { providerId: 'openai', model: 'gpt-test' }, standIn: false, options: [] },
  ],
  light: { preferLocalLight: true, fallbackLocal: true },
  spend: { today: { key: 'today', costUsd: 0, tokens: 0, calls: 0 }, dailyCostCapUsd: 5, unpricedDailyTokenCap: 0 },
  usage: { days: [], models: [] },
  updatedAt: 1,
} as ModelsMirror;

const reply = (over: Partial<DesktopModelsReply> = {}): DesktopModelsReply => ({
  ok: true,
  mirror,
  receivedAt: 1000,
  pending: [],
  brain: { model: null, setAt: null, providerId: null, keySet: false, ready: false },
  keyNote: null,
  ...over,
});

describe('the Models view', () => {
  it('registers once, in the rail, and reaches only its own routes', async () => {
    const { listViews } = await import('../views/registry');
    await import('../views/register');
    expect(listViews().map(view => view.id)).toContain('models');
    for (const path of Object.values(DESKTOP_MODELS_ROUTES)) expect(isViewPath(path)).toBe(true);
  });

  it('says it in the extension’s words', () => {
    expect(summary(mirror)).toBe('0 models on · smart work: OpenAI · gpt-test');
    expect(summary({ ...mirror, providers: [] })).toContain('No provider yet');
    expect(providerHint(mirror.providers[0])).toBe('Cloud · Not answering · Key refused');
    expect(modelName(mirror, 'openai:org/model:tag')).toBe('OpenAI · org/model:tag');
    expect([money(0), money(0.004), money(1.5)]).toEqual(['$0', '<$0.01', '$1.50']);
  });

  it('says when the browser’s picture is old, and what Ava on this Mac uses', () => {
    expect(freshness(reply({ receivedAt: null }), 0)).toContain('kept by Ava in your browser');
    expect(freshness(reply(), 1000 + 60_000)).toBeNull();
    expect(freshness(reply(), 1000 + 10 * 60_000)).toContain('10 minutes ago');
    const model = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };
    expect(brainLine(reply().brain)).toContain('No model');
    expect(brainLine({ model, setAt: 1, providerId: null, keySet: false, ready: false })).toContain('needs its key');
    expect(brainLine({ model, setAt: 1, providerId: null, keySet: true, ready: true })).toBe(
      'Ava answers on this Mac with gpt-test at api.openai.com.',
    );
  });

  it('says when the browser’s Smart role and Ava’s model here differ', () => {
    const at = (model: string) => ({
      model: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model },
      setAt: 1,
      providerId: null,
      keySet: true,
      ready: true,
    });
    expect(outOfStep(reply({ brain: at('gpt-test') }))).toBeNull();
    expect(outOfStep(reply({ brain: at('gpt-other') }))).toContain('OpenAI · gpt-test');
  });

  it('shows a change that waits for the browser', () => {
    const waiting = reply({
      pending: [
        { id: 'a', at: 1, change: { kind: 'role', role: 'fast', target: null } },
        { id: 'b', at: 2, change: { kind: 'setting', key: 'fallbackLocal', value: false } },
      ],
    });
    expect(pendingRole(waiting, 'fast')?.id).toBe('a');
    expect(pendingRole(waiting, 'smart')).toBeNull();
    expect(pendingSetting(waiting, 'fallbackLocal')).toBe(false);
    expect(pendingSetting(waiting, 'preferLocalLight')).toBeNull();
  });
});
