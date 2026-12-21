import { AUDIENCE_PLATFORMS } from '@extension/storage';
import type { AudienceState, AudiencePlatform, WorkspaceAudience } from '@extension/storage';
import {
  MIRROR_AUDIENCE_DNE_MAX,
  MIRROR_AUDIENCE_LOG_MAX,
  MIRROR_AUDIENCE_WAITING_MAX,
} from '@src/shared/lib/protocol/companion';
import type { MirrorAudience, WorkspacesChange } from '@src/shared/lib/protocol/companion';
import {
  addPeople,
  answerPlan,
  makeProfile,
  openHandOff,
  resetStyle,
  saveSettings,
  setDoNotEngage,
  settleHandOff,
  startAgain,
  stopNow,
} from './commands';
import type { CommandDeps } from './commands';
import { buildInsight } from './insight';
import { freeFireAllowed, PLATFORM_POLICIES } from './policy';
import type { PlatformPolicy } from './policy';
import { describeStyle, STYLE_MIN_APPROVED } from './style';

/**
 * The audience builder in the Ava app: its picture, inside the workspaces picture Ava Brain passes to the window
 * (desktop-remote/workspaces-sync.ts), and his changes from there, made with the same commands as anywhere else.
 */

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

export function audienceView(
  audience: WorkspaceAudience,
  now: number,
  policies: Record<AudiencePlatform, PlatformPolicy> = PLATFORM_POLICIES,
): MirrorAudience {
  const byKey = new Map(audience.accounts.map(account => [account.key, account]));
  const waiting = audience.plan.filter(item => item.status === 'waiting');
  const running = audience.running
    ? audience.running.kind === 'act'
      ? `${audience.running.step.kind} ${'handle' in audience.running.step ? `@${audience.running.step.handle}` : ''}`
      : `reading (${audience.running.step.kind})`
    : null;
  const insight = buildInsight(audience.accounts, audience.log, now);
  return {
    workspaceId: audience.workspaceId,
    enabled: audience.enabled,
    description: clip(audience.description, 2000),
    profile: audience.profile,
    platforms: audience.platforms,
    rules: AUDIENCE_PLATFORMS.map(platform => {
      const policy = policies[platform];
      return {
        platform,
        name: policy.name,
        acts: policy.acts,
        discover: policy.discover,
        freeFire: policy.unattended.length > 0,
        rule: clip(policy.rule, 400),
        source: clip(policy.source, 300),
      };
    }),
    freeFire: audience.freeFire,
    freeFireAllowed: freeFireAllowed(audience.platforms, policies),
    caps: audience.caps,
    hours: audience.hours,
    stopped: audience.stopped ? { ...audience.stopped, detail: clip(audience.stopped.detail, 300) } : null,
    running: running ? clip(running.trim(), 200) : null,
    style: {
      line: clip(describeStyle(audience.style), 400),
      approved: audience.style.approved,
      learned: audience.style.approved >= STYLE_MIN_APPROVED,
    },
    waiting: waiting.slice(0, MIRROR_AUDIENCE_WAITING_MAX).map(item => {
      const account = byKey.get(item.accountKey);
      return {
        id: item.id,
        kind: item.kind,
        platform: item.platform,
        handle: clip(account?.handle ?? '', 100),
        name: clip(account?.name ?? '', 80),
        reasons: (account?.reasons ?? []).slice(0, 8).map(reason => clip(reason, 60)),
        url: clip(item.url, 400),
        postText: clip(item.postText, 600),
        text: clip(item.text, 300),
        preTicked: item.preTicked,
      };
    }),
    approvedCount: audience.plan.filter(item => item.status === 'approved').length,
    queued: audience.accounts.filter(account => account.status === 'queued').length,
    doNotEngage: audience.doNotEngage
      .slice(-MIRROR_AUDIENCE_DNE_MAX)
      .reverse()
      .map(entry => ({ platform: entry.platform, handle: clip(entry.handle, 100), reason: entry.reason })),
    log: audience.log
      .slice(-MIRROR_AUDIENCE_LOG_MAX)
      .reverse()
      .map(entry => ({
        at: entry.at,
        kind: entry.kind,
        handle: entry.handle ? clip(entry.handle, 100) : null,
        ok: entry.ok,
        detail: clip(entry.detail, 300),
      })),
    insight: {
      ...insight,
      topics: insight.topics.slice(0, 10).map(topic => ({
        topic: clip(topic.topic, 60),
        people: topic.people,
        idea: clip(topic.idea, 200),
      })),
    },
  };
}

/** Every workspace's audience as the app shows it, for the workspaces it knows. */
export function audienceMirror(state: AudienceState, workspaceIds: Set<string>, now: number): MirrorAudience[] {
  return Object.values(state.workspaces)
    .filter(audience => workspaceIds.has(audience.workspaceId))
    .map(audience => audienceView(audience, now));
}

type AudienceChange = Extract<WorkspacesChange, { kind: `audience-${string}` }>;

export const isAudienceChange = (change: WorkspacesChange): change is AudienceChange =>
  change.kind.startsWith('audience-');

/** Makes his change from the app, or throws a plain sentence. */
export async function applyAudienceChange(deps: CommandDeps, change: AudienceChange): Promise<void> {
  const id = change.workspaceId;
  switch (change.kind) {
    case 'audience-settings': {
      const { enabled, description, profile, platforms, freeFire, caps, hours } = change;
      return saveSettings(deps, id, { enabled, description, profile, platforms, freeFire, caps, hours });
    }
    case 'audience-profile':
      return makeProfile(deps, id, change.description);
    case 'audience-answer':
      return answerPlan(deps, id, change.approve, change.skip);
    case 'audience-stop':
      return stopNow(deps, id);
    case 'audience-start':
      return startAgain(deps, id);
    case 'audience-style-reset':
      return resetStyle(deps, id);
    case 'audience-dne':
      return setDoNotEngage(deps, id, change.platform, change.handle, change.on);
    case 'audience-add':
      await addPeople(deps, id, change.urls);
      return;
    case 'audience-handoff':
      if (change.step === 'open') return openHandOff(deps, id, change.actionId);
      return settleHandOff(deps, id, change.actionId, change.step === 'done');
  }
}
