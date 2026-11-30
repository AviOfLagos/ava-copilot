import {
  activeModelIds,
  fitsRole,
  getDefaultDisplayNameFromProviderId,
  getProviderTypeByProviderId,
  isKeyOptional,
  isLocalProvider,
  lastDays,
  pickRoleModel,
  providerHasKey,
  summarizeUsage,
} from '@extension/storage';
import type {
  ModelCatalogEntry,
  ModelConfig,
  ModelSettingsRecord,
  ProviderConfig,
  ProviderHealth,
  RoleTarget,
  UsageEvent,
  UsageRow,
  UsageTotals,
} from '@extension/storage';
import {
  brainAddressFor,
  MIRROR_MODELS_MAX,
  MIRROR_PROVIDERS_MAX,
  MIRROR_ROLES,
} from '@src/shared/lib/protocol/companion';
import type {
  AssistantModel,
  ModelsChange,
  ModelsMirror,
  ModelsPushReply,
  ModelsPushRequest,
} from '@src/shared/lib/protocol/companion';

/**
 * The extension's models in the Ava app (docs/desktop-port.md §3, models): a picture of its providers, models, roles
 * and usage for Ava Brain (never a key), his changes from the app made here, and Ava's model on the Mac kept in step
 * with the Smart role. Plain code; the wiring to storage is in models-wire.ts.
 */

export interface ModelsInputs {
  providers: Record<string, ProviderConfig>;
  catalog: ModelCatalogEntry[];
  health: Record<string, ProviderHealth>;
  settings: ModelSettingsRecord;
  agentModels: Partial<Record<'planner' | 'navigator', ModelConfig>>;
  speechToText: { provider: string; modelName: string } | null;
  dailyCostCapUsd: number | null;
  today: UsageTotals;
  // The last 30 days
  events: UsageEvent[];
  now: number;
}

const row = (usage: UsageRow) => ({
  key: usage.key,
  costUsd: usage.costUsd,
  tokens: usage.inputTokens + usage.outputTokens,
  calls: usage.calls,
});

const typeOf = (providers: Record<string, ProviderConfig>, id: string) =>
  providers[id]?.type ?? getProviderTypeByProviderId(id);

/** The picture Ava Brain keeps. Keys are left out: only whether one is saved. */
export function buildModelsMirror(inputs: ModelsInputs): ModelsMirror {
  const { providers, catalog, health, settings } = inputs;
  const active = activeModelIds(providers, catalog);
  const models = catalog.filter(entry => active.has(entry.id)).slice(0, MIRROR_MODELS_MAX);
  const roles = MIRROR_ROLES.map(role => {
    const pick = (own: boolean) =>
      pickRoleModel({
        role,
        providers,
        catalog,
        health,
        settings: own ? settings : { ...settings, roles: {}, pinnedEmbed: null },
        agentModels: inputs.agentModels,
        speechToText: inputs.speechToText,
        activeOnly: true,
      });
    const using = pick(true);
    const own = settings.roles[role] ?? null;
    return {
      role,
      own: own ? { providerId: own.providerId, model: own.model } : null,
      using: using ? { providerId: using.providerId, model: using.model } : null,
      standIn: Boolean(using?.standIn),
      options: models.filter(entry => fitsRole(entry, role)).map(entry => `${entry.providerId}:${entry.model}`),
    };
  });
  const days = lastDays(30, new Date(inputs.now));
  return {
    providers: Object.entries(providers)
      .slice(0, MIRROR_PROVIDERS_MAX)
      .map(([id, config]) => {
        const type = typeOf(providers, id);
        const seen = health[id];
        return {
          id,
          name: (config.name || getDefaultDisplayNameFromProviderId(id)).slice(0, 200),
          type,
          baseUrl: config.baseUrl?.trim() || null,
          local: isLocalProvider({ ...config, type }),
          hasKey: providerHasKey(config),
          keyOptional: isKeyOptional(type),
          health: seen
            ? {
                status: seen.status,
                checkedAt: seen.checkedAt ?? null,
                models: Math.max(0, Math.floor(seen.models ?? 0)),
                error: seen.error?.slice(0, 300) ?? null,
              }
            : null,
        };
      }),
    models: models.map(entry => ({
      providerId: entry.providerId,
      model: entry.model.slice(0, 200),
      label: (entry.label || entry.model).slice(0, 200),
      local: entry.local,
      tags: entry.modalities.slice(0, 20).map(tag => tag.slice(0, 30)),
      inputUsdPerM: entry.inputUsdPerM,
      outputUsdPerM: entry.outputUsdPerM,
    })),
    roles,
    light: { preferLocalLight: settings.preferLocalLight, fallbackLocal: settings.fallbackLocal.enabled },
    spend: {
      today: {
        key: 'today',
        costUsd: inputs.today.costUsd,
        tokens: inputs.today.inputTokens + inputs.today.outputTokens,
        calls: inputs.today.calls,
      },
      dailyCostCapUsd: inputs.dailyCostCapUsd,
      unpricedDailyTokenCap: settings.unpricedDailyTokenCap,
    },
    usage: {
      days: summarizeUsage(inputs.events, 'day', days).slice(-31).map(row),
      models: summarizeUsage(inputs.events, 'model').slice(0, 30).map(row),
    },
    updatedAt: inputs.now,
  };
}

/** Ava Brain's address for the Smart choice, or null when Ava Brain cannot reach that provider. */
export function brainModelFor(
  providers: Record<string, ProviderConfig>,
  target: RoleTarget | null,
): AssistantModel | null {
  if (!target || !providers[target.providerId]) return null;
  const address = brainAddressFor(typeOf(providers, target.providerId), providers[target.providerId].baseUrl ?? null);
  return address ? { ...address, model: target.model } : null;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
function sameAddress(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    const host = (url: URL) => (LOOPBACK.has(url.hostname) ? 'loopback' : url.hostname);
    const path = (url: URL) => url.pathname.replace(/\/+$/, '');
    return (
      left.protocol === right.protocol &&
      host(left) === host(right) &&
      left.port === right.port &&
      path(left) === path(right)
    );
  } catch {
    return false;
  }
}

/** The extension's provider at Ava's model's address, as a Smart choice, or null when it has none there. */
export function localTargetFor(
  providers: Record<string, ProviderConfig>,
  model: AssistantModel | null,
  // The provider he chose it from in the app, when he did: it wins over another at the same address
  providerId: string | null = null,
): RoleTarget | null {
  if (!model) return null;
  const order = providerId && providers[providerId] ? [providerId, ...Object.keys(providers)] : Object.keys(providers);
  for (const id of order) {
    const address = brainAddressFor(typeOf(providers, id), providers[id].baseUrl ?? null);
    if (address && sameAddress(address.baseUrl, model.baseUrl)) return { providerId: id, model: model.model };
  }
  return null;
}

export interface ModelsSyncState {
  // The Smart choice last seen here, "<providerId>:<model>" ('' for Automatic); undefined before the first tick
  lastSmart?: string;
  // When Ava's model was last set, as Ava Brain last said (null: never); undefined before the first tick
  lastBrainSetAt?: number | null;
  // What was last sent, and when
  sentHash: string | null;
  sentAt: number;
  // App changes made here, to tell Ava Brain on the next push
  ack: string[];
}
export const DEFAULT_MODELS_SYNC_STATE: ModelsSyncState = { sentHash: null, sentAt: 0, ack: [] };

// A picture is read at most this often unless something changed here; and sent again after this, even unchanged
export const MIRROR_READ_MS = 10_000;
export const MIRROR_RESEND_MS = 60_000;

export interface ModelsSyncDeps {
  read: () => Promise<{ mirror: ModelsMirror; providers: Record<string, ProviderConfig>; smart: RoleTarget | null }>;
  push: (request: ModelsPushRequest) => Promise<ModelsPushReply>;
  // Makes his change from the app (a role or a setting), the same as the Models page would
  apply: (change: ModelsChange, providers: Record<string, ProviderConfig>) => Promise<void>;
  // His "use the key from Chrome" in the app: sends that provider's key to Ava Brain, for this change only
  sendKey: (changeId: string, providerId: string) => Promise<void>;
  setSmart: (target: RoleTarget) => Promise<void>;
  getState: () => Promise<ModelsSyncState>;
  setState: (state: ModelsSyncState) => Promise<void>;
  now: () => number;
}

const keyOf = (target: RoleTarget | null) => (target ? `${target.providerId}:${target.model}` : '');
const hashOf = (mirror: ModelsMirror) => JSON.stringify({ ...mirror, updatedAt: 0 });

export class ModelsSync {
  private readAt = 0;
  private dirty = true;
  private last: Awaited<ReturnType<ModelsSyncDeps['read']>> | null = null;

  constructor(private readonly deps: ModelsSyncDeps) {}

  /** One paired tick: send the picture when it changed, make his changes, keep Ava's model and Smart in step. */
  async tick(): Promise<void> {
    const now = this.deps.now();
    const state = { ...DEFAULT_MODELS_SYNC_STATE, ...(await this.deps.getState()) };
    if (this.dirty || !this.last || now - this.readAt >= MIRROR_READ_MS) {
      this.last = await this.deps.read();
      this.readAt = now;
      this.dirty = false;
    }
    const { mirror, providers, smart } = this.last;
    const first = state.lastSmart === undefined || state.lastBrainSetAt === undefined;
    const smartKey = keyOf(smart);

    const hash = hashOf(mirror);
    const send = hash !== state.sentHash || now - state.sentAt >= MIRROR_RESEND_MS;
    const chosen = !first && smartKey !== state.lastSmart ? brainModelFor(providers, smart) : null;
    const reply = await this.deps.push({
      mirror: send ? mirror : null,
      ack: state.ack,
      ...(chosen ? { choice: { model: chosen, seenSetAt: state.lastBrainSetAt ?? null } } : {}),
    });

    const next: ModelsSyncState = {
      ...state,
      sentHash: send ? hash : state.sentHash,
      sentAt: send ? now : state.sentAt,
      ack: [],
      lastSmart: smartKey,
      lastBrainSetAt: reply.brain.setAt,
    };
    for (const queued of reply.changes) {
      if (queued.change.kind === 'useKey') {
        // Ava Brain drops the change once it has the answer; a send that failed is tried again next tick (Ava Brain
        // drops it after 10 minutes), and never holds up his other changes
        try {
          await this.deps.sendKey(queued.id, queued.change.providerId);
        } catch {
          // Tried again next tick
        }
        continue;
      }
      await this.deps.apply(queued.change, providers);
      next.ack.push(queued.id);
      this.dirty = true;
    }
    // Ava's model was set in the app since the last look, and the extension's choice did not go over it: Smart follows
    if (!first && !reply.tookChoice && reply.brain.setAt !== state.lastBrainSetAt) {
      const target = localTargetFor(providers, reply.brain.model, reply.brain.providerId);
      // Read again: a choice made here since the last read is later than Ava's model, and goes there next tick
      const fresh = target ? keyOf((await this.deps.read()).smart) : smartKey;
      if (target && keyOf(target) !== smartKey && fresh === smartKey) {
        await this.deps.setSmart(target);
        next.lastSmart = keyOf(target);
        this.dirty = true;
      }
    }
    await this.deps.setState(next);
  }
}
