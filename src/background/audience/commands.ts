import type { ActiveHours, AudienceCaps, AudiencePlatform, TargetProfile, WorkspaceAudience } from '@extension/storage';
import { checkReply } from './draft';
import { addToList, addFound } from './engine';
import type { AudienceStoreLike } from './engine';
import { clampCaps, cleanHours } from './pace';
import { freeFireAllowed, PLATFORM_POLICIES, policyOf } from './policy';
import type { PlatformPolicy } from './policy';
import { cleanHandle, cleanProfile, handleFromUrl, isEmptyTarget, scoreAccount, SCORE_THRESHOLD } from './profile';
import { emptyStyle, learnApproved, learnRejected } from './style';

/**
 * His clicks, from the Ava app (through the workspaces picture) or any later screen: each a plain change to the
 * workspace's record, refused with a plain sentence when it cannot be made. Nothing here runs a browser step; the
 * engine's next tick does.
 */

export interface CommandDeps {
  store: AudienceStoreLike;
  now: () => number;
  ensureAgent: (workspaceId: string, known: string | null) => Promise<string>;
  profileFromWords: (workspaceId: string, words: string) => Promise<TargetProfile>;
  openForUser: (url: string) => Promise<void>;
  stopRun: (runId: string) => Promise<void>;
  policies?: Record<AudiencePlatform, PlatformPolicy>;
}

export interface AudienceSettings {
  enabled?: boolean;
  description?: string;
  profile?: TargetProfile;
  platforms?: AudiencePlatform[];
  freeFire?: boolean;
  caps?: AudienceCaps;
  hours?: ActiveHours;
}

const log = (audience: WorkspaceAudience, now: number, kind: 'start' | 'stop' | 'approve' | 'skip', detail: string) =>
  audience.log.push({ at: now, kind, platform: null, handle: null, url: null, ok: true, detail });

export async function saveSettings(deps: CommandDeps, workspaceId: string, change: AudienceSettings): Promise<void> {
  const policies = deps.policies ?? PLATFORM_POLICIES;
  const current = await deps.store.get(workspaceId);
  const platforms = change.platforms ? [...new Set(change.platforms)] : current.platforms;
  const profile = change.profile ? cleanProfile(change.profile) : current.profile;
  const enabling = change.enabled === true && !current.enabled;
  // On after this change (switched on now, or left on): it needs someone to reach and somewhere to reach them
  const onAfter = change.enabled ?? current.enabled;
  if (onAfter && isEmptyTarget(profile)) throw new Error('Describe who to reach first, then switch it on.');
  if (onAfter && !platforms.length) throw new Error('Pick at least one platform first.');
  if (change.freeFire === true && !freeFireAllowed(platforms, policies)) {
    const locked = platforms.find(platform => !policies[platform].unattended.length) ?? platforms[0];
    throw new Error(locked ? `Free fire stays off: ${policies[locked].rule}` : 'Pick a platform first.');
  }
  const agentId = enabling ? await deps.ensureAgent(workspaceId, current.agentId) : current.agentId;
  let cancel: string | null = null;
  await deps.store.update(workspaceId, audience => {
    const now = deps.now();
    if (change.description !== undefined) audience.description = change.description.slice(0, 2000);
    audience.profile = profile;
    audience.platforms = platforms;
    if (change.caps) audience.caps = clampCaps(change.caps);
    if (change.hours) audience.hours = cleanHours(change.hours);
    // Free fire never outlives a platform that does not allow it
    audience.freeFire = (change.freeFire ?? audience.freeFire) && freeFireAllowed(platforms, policies);
    if (!audience.freeFire) {
      // Turning it off takes back what it approved and has not run yet
      for (const item of audience.plan) {
        if (item.status === 'approved' && item.approvedBy === 'free') {
          item.status = 'waiting';
          item.approvedBy = null;
        }
      }
    }
    if (change.profile) {
      for (const account of audience.accounts) {
        const score = scoreAccount(profile, account);
        account.score = score.score;
        account.reasons = score.reasons;
      }
    }
    audience.agentId = agentId;
    if (change.enabled !== undefined && change.enabled !== audience.enabled) {
      audience.enabled = change.enabled;
      log(audience, now, change.enabled ? 'start' : 'stop', change.enabled ? 'Switched on' : 'Switched off');
      // Switched off with a step running: it is cut off like a Stop
      if (!change.enabled && audience.running) cancel = settleRunning(audience);
    }
    return audience;
  });
  if (cancel) await deps.stopRun(cancel).catch(() => undefined);
}

/** Clears the running step (a click cut off part way is failed, for him to check); returns its run to cancel. */
function settleRunning(audience: WorkspaceAudience): string | null {
  const running = audience.running;
  if (!running) return null;
  const item = audience.plan.find(entry => entry.id === running.id);
  if (item?.status === 'running') {
    item.status = 'failed';
    item.error = 'Stopped part way: check the page before approving it again.';
  }
  audience.running = null;
  return running.runId;
}

/** Reads his description into a profile (the model, else plain code) and keeps both; he edits it after. */
export async function makeProfile(deps: CommandDeps, workspaceId: string, description: string): Promise<void> {
  const words = description.trim().slice(0, 2000);
  if (!words) throw new Error('Write who to reach first.');
  const profile = cleanProfile(await deps.profileFromWords(workspaceId, words));
  await deps.store.update(workspaceId, audience => {
    audience.description = words;
    audience.profile = profile;
    return audience;
  });
}

/**
 * His answer to the plan: the ticked actions are approved (a reply with the words he left or wrote, checked again),
 * the rest skipped. Every approved or skipped reply teaches the style.
 */
export async function answerPlan(
  deps: CommandDeps,
  workspaceId: string,
  approve: { id: string; text?: string }[],
  skip: string[],
): Promise<void> {
  const current = await deps.store.get(workspaceId);
  for (const answer of approve) {
    const item = current.plan.find(entry => entry.id === answer.id);
    if (item?.kind === 'reply' && answer.text !== undefined && !checkReply(answer.text)) {
      throw new Error('A reply must be 20–280 characters, one paragraph, with no links, @mentions or hashtags.');
    }
  }
  await deps.store.update(workspaceId, audience => {
    const now = deps.now();
    let approved = 0;
    let skipped = 0;
    for (const answer of approve) {
      const item = audience.plan.find(entry => entry.id === answer.id && entry.status === 'waiting');
      if (!item || item.kind === 'open') continue;
      if (item.kind === 'reply') {
        const text = answer.text !== undefined ? checkReply(answer.text)! : item.text;
        item.edited = text !== item.text;
        item.text = text;
        audience.style = learnApproved(audience.style, text, item.edited);
      }
      item.status = 'approved';
      item.approvedBy = 'avi';
      approved++;
    }
    for (const id of skip) {
      const item = audience.plan.find(entry => entry.id === id && entry.status === 'waiting');
      if (!item) continue;
      item.status = 'skipped';
      if (item.kind === 'reply') audience.style = learnRejected(audience.style);
      skipped++;
    }
    // Someone with nothing left planned or done is skipped for good: never planned twice
    for (const account of audience.accounts) {
      if (account.status !== 'planned') continue;
      const mine = audience.plan.filter(entry => entry.accountKey === account.key);
      if (mine.length && mine.every(entry => entry.status === 'skipped')) account.status = 'skipped';
    }
    if (approved || skipped) log(audience, now, 'approve', `${approved} approved, ${skipped} skipped`);
    return audience;
  });
}

/** His Stop: nothing more runs, and the step running now is stopped. */
export async function stopNow(deps: CommandDeps, workspaceId: string): Promise<void> {
  // The run is the one found inside the write, so one that began a moment ago is cut off too
  let cancel: string | null = null;
  await deps.store.update(workspaceId, audience => {
    const now = deps.now();
    cancel = settleRunning(audience);
    audience.stopped = { at: now, reason: 'avi', detail: 'Stopped by you' };
    log(audience, now, 'stop', 'Stopped by you');
    return audience;
  });
  if (cancel) await deps.stopRun(cancel).catch(() => undefined);
}

/** His Start again, after a stop he has looked into. */
export async function startAgain(deps: CommandDeps, workspaceId: string): Promise<void> {
  await deps.store.update(workspaceId, audience => {
    audience.stopped = null;
    audience.failures = 0;
    log(audience, deps.now(), 'start', 'Started again by you');
    return audience;
  });
}

export async function resetStyle(deps: CommandDeps, workspaceId: string): Promise<void> {
  await deps.store.update(workspaceId, audience => {
    audience.style = emptyStyle(deps.now());
    // Nothing stays pre-ticked on a rule he took back
    for (const item of audience.plan) if (item.kind === 'reply' && item.status === 'waiting') item.preTicked = false;
    return audience;
  });
}

/** Adds a handle (or a profile address) to the do-not-engage list, or takes it off. */
export async function setDoNotEngage(
  deps: CommandDeps,
  workspaceId: string,
  platform: AudiencePlatform,
  raw: string,
  on: boolean,
): Promise<void> {
  const handle = handleFromUrl(raw)?.handle ?? cleanHandle(platform, raw);
  if (!handle) throw new Error(`That is not a ${policyOf(platform).name} handle.`);
  await deps.store.update(workspaceId, audience => {
    if (on) return addToList(audience, platform, handle, 'avi', deps.now());
    // Only his own entries come off: a block or a mute the platform showed stays
    audience.doNotEngage = audience.doNotEngage.filter(
      entry => !(entry.platform === platform && entry.handle === handle && entry.reason === 'avi'),
    );
    return audience;
  });
}

/** People he adds himself (profile addresses). On a hand-off platform each gets an "open" action at once. */
export async function addPeople(deps: CommandDeps, workspaceId: string, urls: string[]): Promise<number> {
  const policies = deps.policies ?? PLATFORM_POLICIES;
  const found = urls.map(handleFromUrl).filter((item): item is NonNullable<typeof item> => item !== null);
  if (!found.length)
    throw new Error('Paste profile addresses, like https://x.com/name or https://www.linkedin.com/in/name.');
  let added = 0;
  await deps.store.update(workspaceId, audience => {
    const now = deps.now();
    for (const platform of new Set(found.map(item => item.platform))) {
      const people = found
        .filter(item => item.platform === platform)
        .map(item => ({ handle: item.handle, name: '', bio: '' }));
      const before = audience.accounts.length;
      added += addFound(audience, platform, people, 'avi', 'added by you', now);
      for (const account of audience.accounts.slice(before)) {
        // He chose them: they are a fit whatever the words say
        account.status = 'queued';
        account.score = Math.max(account.score, SCORE_THRESHOLD);
        if (policies[platform].acts === 'hand-off') {
          audience.plan.push({
            id: crypto.randomUUID(),
            accountKey: account.key,
            platform,
            kind: 'open',
            url: account.url,
            postText: '',
            text: '',
            status: 'waiting',
            preTicked: false,
            approvedBy: null,
            edited: false,
            createdAt: now,
            doneAt: null,
            runId: null,
            error: null,
          });
          account.status = 'planned';
        }
      }
    }
    return audience;
  });
  return added;
}

/** A hand-off: opens the page in his own window. He clicks there; nothing is clicked for him. */
export async function openHandOff(deps: CommandDeps, workspaceId: string, actionId: string): Promise<void> {
  const audience = await deps.store.get(workspaceId);
  const item = audience.plan.find(entry => entry.id === actionId);
  if (!item || item.kind !== 'open') throw new Error('That is no longer waiting.');
  await deps.openForUser(item.url);
}

/** He says he did (or will not do) a hand-off. */
export async function settleHandOff(
  deps: CommandDeps,
  workspaceId: string,
  actionId: string,
  done: boolean,
): Promise<void> {
  await deps.store.update(workspaceId, audience => {
    const now = deps.now();
    const item = audience.plan.find(
      entry => entry.id === actionId && entry.kind === 'open' && entry.status === 'waiting',
    );
    if (!item) return audience;
    item.status = done ? 'done' : 'skipped';
    item.approvedBy = 'avi';
    item.doneAt = now;
    const account = audience.accounts.find(entry => entry.key === item.accountKey);
    if (account) {
      account.status = done ? 'engaged' : 'skipped';
      if (done) account.engagedAt ??= now;
    }
    audience.log.push({
      at: now,
      kind: done ? 'open' : 'skip',
      platform: item.platform,
      handle: account?.handle ?? null,
      url: item.url,
      ok: true,
      detail: done ? 'You did it on the page' : 'Skipped by you',
    });
    return audience;
  });
}
