import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentProfileSchema } from '@protocol';
import type { AgentProfile, ModelConfig } from '@protocol';
import type { KeyStore } from '../workflows/keys';
import { rightsOf } from './guard';
import type { SessionRights } from './guard';
import { setAsideUnreadable } from '../data/set-aside';

/**
 * The agent profiles sessions run as, and their models. A profile (instructions, tools, sandbox limits)
 * is kept on disk so a session waiting for an approval survives a restart; a model's key only in memory
 * (KeyStore), so after a restart the extension sends it again with its next request.
 */
export class ProfileRegistry {
  private readonly profiles = new Map<string, AgentProfile>();
  private readonly models = new Map<string, Omit<ModelConfig, 'apiKey'>>();
  // Each session's profile and the rights it started with (guard.ts): a later sync never widens them
  private readonly sessions = new Map<string, { profileId: string; rights: SessionRights | null }>();
  private readonly path: string;

  constructor(
    dataDir: string,
    private readonly keys: KeyStore,
  ) {
    this.path = join(dataDir, 'profiles.json');
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8')) as {
        profiles?: unknown[];
        models?: Record<string, Omit<ModelConfig, 'apiKey'>>;
        sessions?: Record<string, string | { profileId: string; rights: SessionRights | null }>;
      };
      for (const raw of saved.profiles ?? []) {
        const parsed = agentProfileSchema.safeParse(raw);
        if (parsed.success) this.profiles.set(parsed.data.id, parsed.data);
      }
      for (const [id, model] of Object.entries(saved.models ?? {})) this.models.set(id, model);
      for (const [session, entry] of Object.entries(saved.sessions ?? {})) {
        // A session saved before rights were kept starts with the profile as it is now
        if (typeof entry === 'string') {
          const profile = this.profiles.get(entry);
          this.sessions.set(session, { profileId: entry, rights: profile ? rightsOf(profile) : null });
        } else if (entry && typeof entry.profileId === 'string') this.sessions.set(session, entry);
      }
    } catch (error) {
      // First start; or a file that could not be read, set aside so the next save does not replace it
      setAsideUnreadable(this.path, error);
    }
  }

  private async save(): Promise<void> {
    const temporary = `${this.path}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify({
        profiles: [...this.profiles.values()],
        models: Object.fromEntries(this.models),
        sessions: Object.fromEntries([...this.sessions].slice(-500)),
      }),
      { mode: 0o600 },
    );
    await rename(temporary, this.path);
  }

  async put(profile: AgentProfile, model: ModelConfig): Promise<void> {
    this.profiles.set(profile.id, profile);
    this.models.set(profile.id, {
      provider: model.provider,
      baseUrl: model.baseUrl,
      model: model.model,
      contextWindow: model.contextWindow,
    });
    if (model.apiKey) await this.keys.set(`profile:${profile.id}`, model.apiKey, false);
    else await this.keys.delete(`profile:${profile.id}`);
    await this.save();
  }

  profile(id: string): AgentProfile | undefined {
    return this.profiles.get(id);
  }

  async model(id: string): Promise<(Omit<ModelConfig, 'apiKey'> & { apiKey?: string }) | undefined> {
    const model = this.models.get(id);
    if (!model) return undefined;
    const apiKey = (await this.keys.get(`profile:${id}`)) ?? undefined;
    return { ...model, apiKey };
  }

  async bind(sessionId: string, profileId: string): Promise<void> {
    const profile = this.profiles.get(profileId);
    this.sessions.set(sessionId, { profileId, rights: profile ? rightsOf(profile) : null });
    await this.save();
  }

  profileOf(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.profileId;
  }

  /** The rights a session started with; null when none were kept (then it may use nothing). */
  rightsOf(sessionId: string): SessionRights | null {
    return this.sessions.get(sessionId)?.rights ?? null;
  }
}
