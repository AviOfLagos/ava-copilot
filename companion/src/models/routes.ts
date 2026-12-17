import {
  brainAddressFor,
  DESKTOP_MODELS_ROUTES,
  desktopModelsUseRequestSchema,
  MIRROR_SETTINGS,
  MODELS_ROUTES,
  mirrorTargetSchema,
  modelsKeyRequestSchema,
  modelsPushRequestSchema,
  MIRROR_ROLES,
} from '@protocol';
import type { AssistantModel, BrainModelState, DesktopModelsCheckReply } from '@protocol';
import { z } from 'zod';
import { fail } from '../errors';
import type { ModelWatch } from './health';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { Assistant } from '../assistant/loop';
import type { ModelsStore } from './store';

type ModelsAssistant = Pick<Assistant, 'model' | 'ready' | 'setModel' | 'clearModel' | 'modelSetAt' | 'modelKey'>;

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

const sameModel = (a: AssistantModel | null, b: AssistantModel) =>
  Boolean(a) && a!.provider === b.provider && a!.baseUrl === b.baseUrl && a!.model === b.model;

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

export const isLocal = (url: string) => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** The names in a provider's list (`{ id }` or Ollama's `{ name }`), without Gemini's `models/` start. */
export function modelIds(listed: unknown[]): string[] {
  const ids = new Set<string>();
  for (const item of listed) {
    const entry = item as { id?: unknown; name?: unknown } | null;
    const raw = typeof entry?.id === 'string' ? entry.id : typeof entry?.name === 'string' ? entry.name : '';
    const id = raw.replace(/^models\//, '').trim();
    if (id && id.length <= 200 && /^[\w.:/@-]+$/.test(id)) ids.add(id);
    if (ids.size >= 500) break;
  }
  return [...ids];
}

/** Whether a provider's list holds the model; Ollama names one without a tag as its `:latest`. */
export function listsModel(ids: string[], model: string): boolean {
  const name = model.replace(/^models\//, '');
  return ids.some(id => id === name || (!name.includes(':') && id === `${name}:latest`));
}

/**
 * Asks Ava's model's own address which models it lists (`GET …/models`): it says whether the address and key answer,
 * and costs nothing. The key goes only to that address; the reply's body is never shown or kept.
 */
export async function checkModel(
  model: AssistantModel | null,
  key: string | null,
  fetchFn: typeof fetch,
): Promise<DesktopModelsCheckReply> {
  if (!model) return { ok: true, answering: false, models: 0, message: 'No model is set for Ava on this Mac yet.' };
  if (!key && !isLocal(model.baseUrl)) {
    return { ok: true, answering: false, models: 0, message: 'Its key is not in the Keychain: type it again.' };
  }
  try {
    const response = await fetchFn(`${model.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers: {
        ...(key ? { Authorization: `Bearer ${key}`, 'x-api-key': key } : {}),
        // Anthropic's list refuses a request that does not name its API version
        ...(originOf(model.baseUrl) === 'https://api.anthropic.com' ? { 'anthropic-version': '2023-06-01' } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: true, answering: false, models: 0, message: 'The provider refused the key.' };
    }
    if (!response.ok) {
      return { ok: true, answering: false, models: 0, message: `The provider answered ${response.status}.` };
    }
    const body = (await response.json().catch(() => null)) as { data?: unknown[]; models?: unknown[] } | null;
    const listed = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    const ids = modelIds(listed);
    // A local server answers even when the model itself is not there (30 Nov: Ollama without llama3.2). Only a local
    // server's list is whole: a cloud provider's is paged and leaves out aliases, so it says nothing about a model
    if (isLocal(model.baseUrl) && ids.length > 0 && !listsModel(ids, model.model)) {
      return {
        ok: true,
        answering: false,
        models: listed.length,
        message: `${model.model} is not installed at ${new URL(model.baseUrl).host}. Install it, or choose the browser’s model below.`,
        ids,
      };
    }
    return { ok: true, answering: true, models: listed.length, message: 'Answering.', ids };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      ok: true,
      answering: false,
      models: 0,
      message: timedOut ? 'No answer in 8 seconds.' : 'Nothing answered at its address.',
    };
  }
}

/**
 * Models in the Ava app (docs/desktop-port.md §3, models). The paired extension sends its picture and takes his
 * changes (auth 'api'); the window reads it, changes roles and settings, and sets Ava's model here (auth 'desktop').
 */
export function modelsRoutes(deps: {
  store: ModelsStore;
  assistant: ModelsAssistant;
  now: () => number;
  fetch: typeof fetch;
  // Keeps each check, his own included, for Today (#181)
  watch?: Pick<ModelWatch, 'record'>;
}): Route[] {
  const brainState = (): BrainModelState => {
    const setAt = deps.assistant.modelSetAt();
    const chosen = deps.store.chosenProvider();
    return {
      model: deps.assistant.model().model,
      setAt,
      // Only while Ava's model is still the one chosen then
      providerId: chosen && chosen.setAt === setAt ? chosen.providerId : null,
    };
  };
  const providerOf = (providerId: string) => {
    const provider = deps.store.mirror()?.mirror.providers.find(item => item.id === providerId);
    if (!provider) fail('not_found', 'The browser has no such provider. Open your browser so the list is current.');
    return provider;
  };
  const knownAddress = (model: AssistantModel) =>
    (deps.store.mirror()?.mirror.providers ?? []).some(provider => {
      const address = brainAddressFor(provider.type, provider.baseUrl);
      return address?.provider === model.provider && address.baseUrl === model.baseUrl;
    });
  // Ava on the Mac with no model yet takes the browser's main cloud model, with the key Chrome keeps for it (as
  // his "Use the key from Chrome" click does, docs/desktop-app.md §7.11). Once per model while Ava Brain runs: a key
  // Chrome cannot give is not asked for again and again, and a model that works is never replaced.
  const offered = new Set<string>();
  const offerBrowserModel = () => {
    // Only while no model was ever set here: his own choice, "forget the model" included, is never undone
    if (deps.assistant.ready() || deps.assistant.modelSetAt() !== null) return;
    const mirror = deps.store.mirror()?.mirror;
    if (!mirror || deps.store.pending(deps.now()).some(item => item.change.kind === 'useKey')) return;
    for (const role of ['smart', 'fast'] as const) {
      const using = mirror.roles.find(item => item.role === role)?.using;
      const provider = using ? mirror.providers.find(item => item.id === using.providerId) : undefined;
      if (!using || !provider || provider.local || !provider.hasKey || provider.health?.status === 'error') continue;
      if (!brainAddressFor(provider.type, provider.baseUrl)) continue;
      const id = `${provider.id}:${using.model}`;
      if (offered.has(id)) continue;
      offered.add(id);
      deps.store.queue({ kind: 'useKey', providerId: provider.id, model: using.model }, deps.now());
      return;
    }
  };
  return [
    {
      method: 'POST',
      path: MODELS_ROUTES.push,
      name: 'models.push',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 600_000,
      async handler({ body }) {
        const request = parse(modelsPushRequestSchema, body);
        if (request.mirror) deps.store.putMirror(request.mirror, deps.now());
        deps.store.ack(request.ack);
        let tookChoice = false;
        if (request.choice) {
          const before = brainState();
          // His later click in the app wins: the extension's change is taken only over the model it last saw, and only
          // at the address one of its providers has (nothing else ever becomes where his conversations go)
          if (before.setAt === request.choice.seenSetAt && knownAddress(request.choice.model)) {
            const current = deps.assistant.model();
            const keyLost =
              current.keySet &&
              current.model &&
              originOf(current.model.baseUrl) !== originOf(request.choice.model.baseUrl);
            if (sameModel(before.model, request.choice.model)) {
              tookChoice = true;
            } else if (!keyLost && (isLocal(request.choice.model.baseUrl) || current.keySet)) {
              // No key comes from the browser: a cloud choice is taken only where a key is kept already. A kept key is
              // never dropped by a choice made elsewhere, nor a working model swapped for one with no key: Ava's model here
              // stays, and the app shows the two apart until he chooses here
              try {
                await deps.assistant.setModel(request.choice.model, null);
                tookChoice = true;
              } catch {
                // An address Ava Brain does not reach (http:// on another machine): its model stays as it was
              }
            }
          }
        }
        offerBrowserModel();
        return json({ ok: true, changes: deps.store.pending(deps.now()), brain: brainState(), tookChoice });
      },
    },
    {
      method: 'POST',
      path: MODELS_ROUTES.key,
      name: 'models.key',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 4_000,
      async handler({ body }) {
        // Only the answer to his own click in the app: a key nobody asked for is refused, and never kept
        const request = parse(modelsKeyRequestSchema, body);
        const queued = deps.store.waiting(request.changeId, deps.now());
        if (queued?.change.kind !== 'useKey') fail('not_found', 'No key was asked for.');
        const { providerId, model: name } = queued.change;
        deps.store.ack([queued.id]);
        const provider = deps.store.mirror()?.mirror.providers.find(item => item.id === providerId);
        const address = provider ? brainAddressFor(provider.type, provider.baseUrl) : null;
        const note = (ok: boolean, text: string) => deps.store.setKeyNote({ at: deps.now(), ok, text });
        if (!provider || !address) {
          note(false, 'Your browser no longer has that provider.');
          return json({ ok: true });
        }
        const key = request.key?.trim();
        if (!key) {
          note(false, request.problem?.trim() || `Your browser has no key saved for ${provider.name}.`);
          return json({ ok: true });
        }
        try {
          await deps.assistant.setModel({ provider: address.provider, baseUrl: address.baseUrl, model: name }, key);
        } catch {
          note(false, `Ava Brain could not keep the key for ${provider.name}.`);
          return json({ ok: true });
        }
        deps.store.setChosenProvider(provider.id, deps.assistant.modelSetAt());
        note(true, `Ava on this Mac uses ${name} now, with ${provider.name}'s key from Chrome.`);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MODELS_ROUTES.read,
      name: 'desktop.models',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        const kept = deps.store.mirror();
        return json({
          ok: true,
          mirror: kept?.mirror ?? null,
          receivedAt: kept?.receivedAt ?? null,
          pending: deps.store.pending(deps.now()),
          brain: { ...brainState(), keySet: deps.assistant.model().keySet, ready: deps.assistant.ready() },
          keyNote: deps.store.keyNote(),
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MODELS_ROUTES.role,
      name: 'desktop.models.role',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(z.object({ role: z.enum(MIRROR_ROLES), target: mirrorTargetSchema.nullable() }), body);
        if (request.target) {
          const target = request.target;
          const role = deps.store.mirror()?.mirror.roles.find(item => item.role === request.role);
          if (!role?.options.includes(`${target.providerId}:${target.model}`)) {
            fail('invalid', 'That model is not on, or cannot do this work.');
          }
        }
        deps.store.queue({ kind: 'role', role: request.role, target: request.target }, deps.now());
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MODELS_ROUTES.setting,
      name: 'desktop.models.setting',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(z.object({ key: z.enum(MIRROR_SETTINGS), value: z.boolean() }), body);
        deps.store.queue({ kind: 'setting', key: request.key, value: request.value }, deps.now());
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MODELS_ROUTES.use,
      name: 'desktop.models.use',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        // His click: one of the browser's models becomes Ava's model here, with the key he typed for it
        const request = parse(desktopModelsUseRequestSchema, body);
        const provider = providerOf(request.providerId);
        const address = brainAddressFor(provider.type, provider.baseUrl);
        if (!address) fail('invalid', `Ava on this Mac cannot reach ${provider.name} yet. Choose another provider.`);
        const model = { provider: address.provider, baseUrl: address.baseUrl, model: request.model };
        if (request.fromBrowser) {
          if (provider.local) fail('invalid', `${provider.name} runs on this computer and needs no key.`);
          if (!provider.hasKey) fail('invalid', `Chrome has no key saved for ${provider.name}. Type one here instead.`);
          // The browser sends the key on its next round, to /v1/models/key, and only for this change
          deps.store.queue({ kind: 'useKey', providerId: provider.id, model: request.model }, deps.now());
          return json({ ok: true, waiting: true });
        }
        const key = request.key?.trim() || null;
        const current = deps.assistant.model();
        const keptForIt =
          current.keySet && current.model && originOf(current.model.baseUrl) === originOf(model.baseUrl);
        if (!key && !keptForIt && !isLocal(model.baseUrl)) {
          fail('invalid', `${provider.name} needs its key here: type it, and Ava Brain keeps it in the Keychain.`);
        }
        if (key || !sameModel(current.model, model)) await deps.assistant.setModel(model, key);
        deps.store.setChosenProvider(provider.id, deps.assistant.modelSetAt());
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_MODELS_ROUTES.check,
      name: 'desktop.models.check',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        const { model } = deps.assistant.model();
        const result = await checkModel(model, model ? await deps.assistant.modelKey() : null, deps.fetch);
        deps.watch?.record(result);
        return json(result);
      },
    },
  ];
}
