import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import type { BaseStorage } from '../base/types';
import { skillHash } from './external';
import type { SkillCandidate } from './external';
import { parseSkill, skillId } from './parse';
import type { ParsedSkill, SkillRecord, SkillReference, SkillSource, SkillVersion } from './parse';
import { MAX_SKILL_VERSIONS, mergeContentHash, mergeSkill } from './similar';
import accountSwitching from './builtin/account-switching.md?raw';
import chatApps from './builtin/chat-apps.md?raw';
import gmail from './builtin/gmail.md?raw';
import googleDrive from './builtin/google-drive.md?raw';
import googleForms from './builtin/google-forms.md?raw';
import whatsappWeb from './builtin/whatsapp-web.md?raw';

// The skills that ship with the extension: generic tips, never needed for the agent to work
export const BUILTIN_SKILL_FILES: Record<string, string> = {
  'chat-apps.md': chatApps,
  'account-switching.md': accountSwitching,
  'gmail.md': gmail,
  'google-forms.md': googleForms,
  'google-drive.md': googleDrive,
  'whatsapp-web.md': whatsappWeb,
};

export function builtinSkills(): SkillRecord[] {
  return Object.entries(BUILTIN_SKILL_FILES).map(([fileName, markdown]) => {
    const parsed = parseSkill(markdown, fileName);
    return { ...parsed, id: skillId(parsed.name), source: 'builtin', enabled: true, updatedAt: 0 };
  });
}

interface SkillsState {
  // The user's own skills: imported, taught or written
  skills: SkillRecord[];
  // Built-in skills the user turned off
  disabledBuiltins: string[];
}

const storage: BaseStorage<SkillsState> = createStorage<SkillsState>(
  'skills',
  { skills: [], disabledBuiltins: [] },
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

async function state(): Promise<SkillsState> {
  const value = await storage.get();
  return { skills: value?.skills ?? [], disabledBuiltins: value?.disabledBuiltins ?? [] };
}

/** Whether a skill someone else wrote still waits for the user to read it and turn it on. */
export function awaitingReview(skill: SkillRecord): boolean {
  return skill.trust === 'external' && (!skill.sha256 || skill.approvedSha256 !== skill.sha256);
}

/** An id no other skill has: the name's slug, then "-2", "-3"… */
function freeId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** What a skill says now, kept as a version before a change replaces it. */
export function versionOf(skill: SkillRecord, why: SkillVersion['why'], at: number): SkillVersion {
  return {
    at,
    why,
    name: skill.name,
    description: skill.description,
    urls: skill.urls,
    keywords: skill.keywords,
    body: skill.body,
    ...(skill.trust ? { trust: skill.trust } : {}),
    ...(skill.origin ? { origin: skill.origin } : {}),
    ...(skill.sha256 !== undefined ? { sha256: skill.sha256 } : {}),
    ...(skill.approvedSha256 !== undefined ? { approvedSha256: skill.approvedSha256 } : {}),
    ...(skill.references ? { references: skill.references } : {}),
    ...(skill.dropped ? { dropped: skill.dropped } : {}),
  };
}

/** A newer stamp than the record had, even in the same millisecond: the app's "base" checks compare these. */
const stampAfter = (previous?: { updatedAt: number }): number => Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1);

/** `next` with `previous` kept as its newest version (only when what it says changed), the oldest dropped past the cap. */
function keepVersion(previous: SkillRecord | undefined, next: SkillRecord, why: SkillVersion['why']): SkillRecord {
  if (!previous) return next;
  const older = previous.versions ?? [];
  const same =
    previous.name === next.name &&
    previous.description === next.description &&
    previous.body === next.body &&
    JSON.stringify(previous.urls) === JSON.stringify(next.urls) &&
    JSON.stringify(previous.keywords) === JSON.stringify(next.keywords) &&
    JSON.stringify(previous.references ?? []) === JSON.stringify(next.references ?? []);
  if (same) return { ...next, versions: older };
  return { ...next, versions: [versionOf(previous, why, next.updatedAt), ...older].slice(0, MAX_SKILL_VERSIONS) };
}

export const skillStore = {
  ...storage,

  /** Every skill: the user's own, then the built-in ones they did not replace. */
  async all(): Promise<SkillRecord[]> {
    const { skills, disabledBuiltins } = await state();
    const own = new Set(skills.map(skill => skill.id));
    const builtins = builtinSkills()
      .filter(skill => !own.has(skill.id))
      .map(skill => ({ ...skill, enabled: !disabledBuiltins.includes(skill.id) }));
    return [...skills, ...builtins];
  },

  /** The skills that may load: turned on, and for one someone else wrote, turned on as it reads now. */
  async enabled(): Promise<SkillRecord[]> {
    return (await skillStore.all()).filter(skill => skill.enabled && !awaitingReview(skill));
  },

  async get(id: string): Promise<SkillRecord | undefined> {
    return (await skillStore.all()).find(skill => skill.id === id);
  },

  /**
   * Saves a skill someone else wrote, turned off, for the user to review. Installing the same link again replaces
   * that skill (and it waits for review again); otherwise it never takes the name of a skill already here, not even
   * a built-in one, so it can never stand in for the user's own.
   */
  async install(candidate: SkillCandidate, options: { approved?: boolean } = {}): Promise<SkillRecord> {
    // Approved: he read exactly this content in the Ava app and clicked to add it, so it is on and counts as read
    const approved = options.approved === true;
    const current = await state();
    // The same link installed again in the browser replaces its skill. Never for pasted text or his files (their
    // "origin" is not unique), and never for a skill he approved in the app: that is a new skill, or a merge
    const linked = ['url', 'github', 'gist'].includes(candidate.origin.kind);
    const same =
      linked && !approved
        ? current.skills.find(
            skill => skill.trust === 'external' && skill.origin?.url && skill.origin.url === candidate.origin.url,
          )
        : undefined;
    const taken = new Set([
      ...current.skills.filter(skill => skill !== same).map(skill => skill.id),
      ...builtinSkills().map(skill => skill.id),
    ]);
    if (approved && (await skillHash(candidate)) !== candidate.sha256) {
      throw new Error('This skill changed since you read it. Read it again before adding it.');
    }
    const record: SkillRecord = keepVersion(
      same,
      {
        id: same?.id ?? freeId(skillId(candidate.name), taken),
        name: candidate.name,
        description: candidate.description,
        urls: candidate.urls,
        keywords: candidate.keywords,
        body: candidate.body,
        source: 'imported',
        enabled: approved,
        updatedAt: stampAfter(same),
        trust: 'external',
        origin: { ...candidate.origin, installedAt: Date.now() },
        sha256: candidate.sha256,
        approvedSha256: approved ? candidate.sha256 : null,
        references: candidate.references,
        dropped: candidate.dropped,
      },
      'update',
    );
    await storage.set({ ...current, skills: [record, ...current.skills.filter(skill => skill.id !== record.id)] });
    return record;
  },

  /**
   * "Turn on" on the review card: turns the skill on, as long as it still reads as the user saw it.
   *
   * @throws When the skill changed since the card was shown, or is gone
   */
  async approve(id: string, sha256: string): Promise<void> {
    const current = await state();
    const skill = current.skills.find(item => item.id === id);
    if (!skill) throw new Error('That skill is no longer here.');
    if (skill.trust === 'external' && skill.sha256 !== sha256) {
      throw new Error('This skill changed since you read it. Read it again before turning it on.');
    }
    await storage.set({
      ...current,
      skills: current.skills.map(item =>
        item.id === id
          ? { ...item, enabled: true, approvedSha256: item.sha256 ?? null, updatedAt: stampAfter(item) }
          : item,
      ),
    });
  },

  /**
   * "Use this version" after "Check for update": the newer text the user just read in the diff replaces the old.
   * It stays on or off as it was, and counts as read.
   */
  async applyUpdate(id: string, candidate: SkillCandidate): Promise<SkillRecord> {
    const current = await state();
    const skill = current.skills.find(item => item.id === id);
    if (!skill || skill.trust !== 'external') throw new Error('That skill is no longer here.');
    const record: SkillRecord = keepVersion(
      skill,
      {
        ...skill,
        name: candidate.name,
        description: candidate.description,
        urls: candidate.urls,
        keywords: candidate.keywords,
        body: candidate.body,
        references: candidate.references,
        dropped: candidate.dropped,
        sha256: candidate.sha256,
        approvedSha256: candidate.sha256,
        updatedAt: stampAfter(skill),
      },
      'update',
    );
    await storage.set({ ...current, skills: current.skills.map(item => (item.id === id ? record : item)) });
    return record;
  },

  /**
   * Adds a skill from its Markdown, replacing one with the same name. A user skill named like a
   * built-in one replaces it. Only the user's edit of an installed skill (`editOf` its id) replaces it and counts
   * as read; any other skill with its name (an imported file, a taught draft) gets a name of its own.
   *
   * @throws When the file is not a valid skill
   */
  async save(
    markdown: string,
    source: SkillSource,
    fileName = '',
    options: { editOf?: string } = {},
  ): Promise<SkillRecord> {
    const parsed = parseSkill(markdown, fileName);
    const current = await state();
    let id = skillId(parsed.name);
    const named = current.skills.find(skill => skill.id === id);
    if (named?.trust === 'external' && options.editOf !== id) {
      id = freeId(id, new Set([...current.skills.map(skill => skill.id), ...builtinSkills().map(skill => skill.id)]));
    }
    const previous = current.skills.find(skill => skill.id === id);
    let record: SkillRecord = { ...parsed, id, source, enabled: true, updatedAt: stampAfter(previous) };
    if (previous?.trust === 'external') {
      // Edited by the user, an installed skill is still mostly someone else's words: it keeps where it came from
      // and stays wrapped as untrusted, and the user's own edit counts as read
      const references = previous.references ?? [];
      const sha256 = await skillHash({ ...parsed, references });
      record = { ...previous, ...record, sha256, approvedSha256: sha256 };
    }
    record = keepVersion(previous, { ...record, versions: previous?.versions }, 'edit');
    await storage.set({ ...current, skills: [record, ...current.skills.filter(skill => skill.id !== record.id)] });
    return record;
  },

  /**
   * "Update it instead": what `incoming` adds goes into his skill `id` (see mergeSkill), and the skill as it was is
   * kept as a version. Made on the copy he saw (`base` is its updatedAt). Words someone else wrote make the whole
   * skill someone else's (wrapped as untrusted when it loads), approved as he read it: `sha256`, when given, must be
   * the merged text's hash (mergeContentHash), so what is saved is exactly the diff he approved. It stays on or off as it was.
   *
   * @throws When the skill is gone or changed, is built-in, or the merge is not what he read
   */
  async merge(
    id: string,
    incoming: ParsedSkill & { references?: SkillReference[]; origin?: SkillCandidate['origin'] },
    options: { base: number; external: boolean; sha256?: string },
  ): Promise<SkillRecord> {
    const current = await state();
    const skill = current.skills.find(item => item.id === id);
    if (!skill) throw new Error('That skill is no longer here.');
    if (skill.updatedAt !== options.base) throw new Error('This skill changed a moment ago. Look again.');
    // Merging into a skill he has not read would count its unread words as read
    if (awaitingReview(skill)) throw new Error('Read this skill in Skills and turn it on before adding to it.');
    const { skill: merged, changed } = mergeSkill(skill, incoming);
    if (!changed) return skill;
    const external = skill.trust === 'external' || options.external;
    if (options.sha256 !== undefined && options.sha256 !== (await mergeContentHash(merged))) {
      throw new Error('This update is not the one you read. Look again.');
    }
    const sha256 = external ? await skillHash(merged) : undefined;
    const now = stampAfter(skill);
    let record: SkillRecord = {
      ...skill,
      ...merged,
      updatedAt: now,
    };
    if (external) {
      record = {
        ...record,
        trust: 'external',
        origin: skill.origin ?? (incoming.origin ? { ...incoming.origin, installedAt: now } : undefined),
        sha256,
        approvedSha256: sha256,
      };
    }
    record = keepVersion(skill, record, 'merge');
    await storage.set({ ...current, skills: current.skills.map(item => (item.id === id ? record : item)) });
    return record;
  },

  /**
   * Back to an earlier version (his click on Restore): everything it said, and whether he had read it, as it was. The
   * skill as it is now becomes a version, so this too can be undone. It stays on or off as it is.
   *
   * @throws When the skill or the version is gone
   */
  async restore(id: string, at: number): Promise<SkillRecord> {
    const current = await state();
    const skill = current.skills.find(item => item.id === id);
    const version = skill?.versions?.find(item => item.at === at);
    if (!skill || !version) throw new Error('That version is no longer here.');
    const now = stampAfter(skill);
    const rest = (skill.versions ?? []).filter(item => item !== version);
    const record: SkillRecord = {
      id: skill.id,
      source: skill.source,
      enabled: skill.enabled,
      updatedAt: now,
      name: version.name,
      description: version.description,
      urls: version.urls,
      keywords: version.keywords,
      body: version.body,
      ...(version.trust ? { trust: version.trust } : {}),
      ...(version.origin ? { origin: version.origin } : {}),
      ...(version.sha256 !== undefined ? { sha256: version.sha256 } : {}),
      ...(version.approvedSha256 !== undefined ? { approvedSha256: version.approvedSha256 } : {}),
      ...(version.references ? { references: version.references } : {}),
      ...(version.dropped ? { dropped: version.dropped } : {}),
      versions: [versionOf(skill, 'restore', now), ...rest].slice(0, MAX_SKILL_VERSIONS),
    };
    await storage.set({ ...current, skills: current.skills.map(item => (item.id === id ? record : item)) });
    return record;
  },

  /** @throws When turning on a skill someone else wrote that the user has not reviewed */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const current = await state();
    const own = current.skills.find(skill => skill.id === id);
    if (enabled && own && awaitingReview(own)) {
      throw new Error('Read this skill in Skills and turn it on from its review card.');
    }
    if (own) {
      await storage.set({
        ...current,
        skills: current.skills.map(skill => (skill.id === id ? { ...skill, enabled } : skill)),
      });
      return;
    }
    const disabled = new Set(current.disabledBuiltins);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    await storage.set({ ...current, disabledBuiltins: [...disabled] });
  },

  /** Removes a user skill. A built-in skill it replaced comes back. */
  async remove(id: string): Promise<void> {
    const current = await state();
    await storage.set({ ...current, skills: current.skills.filter(skill => skill.id !== id) });
  },
};
