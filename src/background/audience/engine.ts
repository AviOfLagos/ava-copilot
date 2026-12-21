import { t } from '@extension/i18n';
import type {
  AudienceAccount,
  AudienceLogEntry,
  AudiencePlatform,
  DoNotEngageReason,
  PlannedAction,
  ReplyStyle,
  WorkspaceAudience,
} from '@extension/storage';
import { replyFromAnswer } from './draft';
import type { ReplyFacts } from './draft';
import { topicWords } from './insight';
import type { LocalClock } from './pace';
import { mayAct, systemClock } from './pace';
import { policyOf, runsUnattended } from './policy';
import type { PlatformPolicy } from './policy';
import { accountKey, handleFromUrl, profileUrl, scoreAccount, SCORE_THRESHOLD } from './profile';
import { fitsStyle } from './style';
import { readReport } from './steps';
import type { BrowserStep, FoundAccount, FoundPost, ProfileReading, StepOutcome } from './steps';

/**
 * The audience builder's tick (docs/audience-builder.md): one browser step at a time per workspace, each an agent run
 * the driver starts and the next ticks look in on. Plain code decides what runs, when, and what a result means; the
 * model only drafts replies. Nothing here waits on a run in memory: what is running is kept on the record.
 */

// A run still going after this long is stopped and counted as failed
export const RUN_MAX_MS = 20 * 60_000;
// Failures in a row that stop the workspace's run
export const FAILURES_TO_STOP = 3;
// No more planning while this many actions wait for his tick
export const WAITING_MAX = 30;
// Read an engaged person's profile again (follow-back) this long after engaging, then weekly
export const FOLLOWBACK_AFTER_MS = 2 * 24 * 60 * 60_000;
export const RECHECK_MS = 7 * 24 * 60 * 60_000;
// Search again when fewer than this many good people wait to be read
const QUEUE_LOW = 10;
const LIKES_PER_PERSON = 2;
const POST_TEXT_MAX = 600;

export interface RunCheck {
  state: 'running' | 'ended';
  report?: string;
  waitingUser?: boolean;
  error?: string | null;
  // The gate turned an action down (gate/engage.ts): treated as a challenge, the workspace stops
  refused?: boolean;
}

/** What drives the browser: an agent run per step (driver.ts), or a mock in tests. */
export interface AudienceDriver {
  start(audience: WorkspaceAudience, step: BrowserStep, key: string): Promise<string>;
  check(runId: string): Promise<RunCheck>;
  cancel(runId: string): Promise<void>;
}

export interface AudienceStoreLike {
  all(): Promise<{ workspaces: Record<string, WorkspaceAudience> }>;
  get(workspaceId: string): Promise<WorkspaceAudience>;
  update(workspaceId: string, change: (audience: WorkspaceAudience) => WorkspaceAudience): Promise<WorkspaceAudience>;
}

export interface EngineDeps {
  store: AudienceStoreLike;
  driver: AudienceDriver;
  // The workspace's Audience builder agent, made when missing
  ensureAgent: (workspaceId: string) => Promise<string>;
  // The model's reply for a post, or null; the engine checks it again
  draftReply: (workspaceId: string, facts: ReplyFacts) => Promise<string | null>;
  voiceOf: (workspaceId: string) => Promise<{ voice: string; never: string[] }>;
  // An Inbox item (deduplicated by its key)
  tell: (item: { workspaceId: string; key: string; title: string; body: string; urgent: boolean }) => Promise<void>;
  now?: () => number;
  clock?: LocalClock;
  policies?: Record<AudiencePlatform, PlatformPolicy>;
  newId?: () => string;
}

const logLine = (
  at: number,
  kind: AudienceLogEntry['kind'],
  ok: boolean,
  detail: string,
  account?: Pick<AudienceAccount, 'platform' | 'handle'> | null,
  url?: string | null,
): AudienceLogEntry => ({
  at,
  kind,
  platform: account?.platform ?? null,
  handle: account?.handle ?? null,
  url: url ?? null,
  ok,
  detail: detail.slice(0, 300),
});

export const isOnList = (
  audience: Pick<WorkspaceAudience, 'doNotEngage'>,
  platform: AudiencePlatform,
  handle: string,
) => audience.doNotEngage.some(entry => entry.platform === platform && entry.handle === handle);

/** Puts someone on the do-not-engage list and drops everything still planned for them. */
export function addToList(
  audience: WorkspaceAudience,
  platform: AudiencePlatform,
  handle: string,
  reason: DoNotEngageReason,
  now: number,
): WorkspaceAudience {
  const key = accountKey(platform, handle);
  if (!isOnList(audience, platform, handle)) audience.doNotEngage.push({ platform, handle, reason, at: now });
  for (const account of audience.accounts) if (account.key === key) account.status = 'dne';
  for (const item of audience.plan) {
    if (item.accountKey === key && (item.status === 'waiting' || item.status === 'approved')) item.status = 'skipped';
  }
  audience.log.push(
    logLine(
      now,
      'dne',
      true,
      reason === 'avi' ? 'Added by you' : `They ${reason === 'blocked' ? 'blocked the account' : 'are muted'}`,
      { platform, handle },
    ),
  );
  return audience;
}

/** New people from a search or a following list: scored, never twice, nobody on the list. */
export function addFound(
  audience: WorkspaceAudience,
  platform: AudiencePlatform,
  found: readonly FoundAccount[],
  source: AudienceAccount['source'],
  via: string,
  now: number,
): number {
  const known = new Set(audience.accounts.map(account => account.key));
  let added = 0;
  for (const person of found) {
    const key = accountKey(platform, person.handle);
    if (known.has(key) || isOnList(audience, platform, person.handle)) continue;
    const score = scoreAccount(audience.profile, person);
    audience.accounts.push({
      key,
      platform,
      handle: person.handle,
      name: person.name,
      bio: person.bio,
      url: profileUrl(platform, person.handle),
      score: score.score,
      reasons: score.reasons,
      source,
      via: via.slice(0, 100),
      status: score.excluded ? 'skipped' : 'queued',
      firstSeen: now,
      engagedAt: null,
      followsBack: null,
      checkedAt: null,
      expanded: false,
      topics: [],
    });
    known.add(key);
    added++;
  }
  return added;
}

export class AudienceEngine {
  private readonly now: () => number;
  private readonly clock: LocalClock;
  private readonly policies?: Record<AudiencePlatform, PlatformPolicy>;
  private readonly newId: () => string;

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now;
    this.clock = deps.clock ?? systemClock;
    this.policies = deps.policies;
    this.newId = deps.newId ?? (() => crypto.randomUUID());
  }

  private policy(platform: AudiencePlatform): PlatformPolicy {
    return this.policies?.[platform] ?? policyOf(platform);
  }

  /** One tick for every switched-on workspace. A workspace that fails does not hold up the others. */
  async tick(): Promise<void> {
    const { workspaces } = await this.deps.store.all();
    for (const workspaceId of Object.keys(workspaces)) {
      if (!workspaces[workspaceId]?.enabled) continue;
      await this.tickWorkspace(workspaceId).catch(() => undefined);
    }
  }

  async tickWorkspace(workspaceId: string): Promise<void> {
    let audience = await this.deps.store.get(workspaceId);
    if (!audience.enabled || audience.stopped) return;
    if (audience.running) return this.lookIn(audience);
    if (!audience.agentId) {
      const agentId = await this.deps.ensureAgent(workspaceId);
      audience = await this.deps.store.update(workspaceId, current => ({ ...current, agentId }));
    }
    const now = this.now();
    const act = this.nextAct(audience, now);
    if (act) return this.begin(audience, act.step, { kind: 'act', id: act.item.id });
    const read = this.nextRead(audience, now);
    if (read) return this.begin(audience, read.step, { kind: 'read', id: read.id });
  }

  // ── What runs next ──────────────────────────────────────────────────────────────────────────────────────────

  /** The oldest approved action the pace allows now, on a platform where Ava clicks. */
  nextAct(audience: WorkspaceAudience, now: number): { item: PlannedAction; step: BrowserStep } | null {
    for (const item of audience.plan) {
      if (item.status !== 'approved' || item.kind === 'open') continue;
      if (this.policy(item.platform).acts !== 'browser') continue;
      const account = audience.accounts.find(entry => entry.key === item.accountKey);
      if (!account || account.status === 'dne' || isOnList(audience, account.platform, account.handle)) continue;
      // The author of the post a like or reply touches (often not the person planned for) must not be on the list
      const author = item.kind === 'like' || item.kind === 'reply' ? handleFromUrl(item.url) : null;
      if (
        (item.kind === 'like' || item.kind === 'reply') &&
        (!author || isOnList(audience, author.platform, author.handle))
      ) {
        continue;
      }
      if (!audience.platforms.includes(item.platform)) continue;
      if (!mayAct(item.kind, audience, now, this.clock).ok) continue;
      if (item.kind === 'follow')
        return { item, step: { kind: 'follow', platform: item.platform, handle: account.handle } };
      if (item.kind === 'like') return { item, step: { kind: 'like', platform: item.platform, url: item.url } };
      if (item.kind === 'reply' && item.text) {
        return { item, step: { kind: 'reply', platform: item.platform, url: item.url, text: item.text } };
      }
    }
    return null;
  }

  /** The read most worth doing now: a good person to plan for, a follow-back check, their circle, then a search. */
  nextRead(audience: WorkspaceAudience, now: number): { id: string; step: BrowserStep } | null {
    if (!mayAct('read', audience, now, this.clock).ok) return null;
    const readable = (account: AudienceAccount) =>
      audience.platforms.includes(account.platform) &&
      this.policy(account.platform).discover === 'browser' &&
      account.status !== 'dne' &&
      !isOnList(audience, account.platform, account.handle);
    const waiting = audience.plan.filter(item => item.status === 'waiting').length;
    const toRead = audience.accounts
      .filter(account => readable(account) && account.status === 'queued' && account.checkedAt === null)
      .filter(account => account.score >= SCORE_THRESHOLD || account.source === 'avi')
      .sort((a, b) => b.score - a.score);
    if (waiting < WAITING_MAX && toRead[0]) {
      const account = toRead[0];
      return { id: account.key, step: { kind: 'profile', platform: account.platform, handle: account.handle } };
    }
    const recheck = audience.accounts.find(
      account =>
        readable(account) &&
        account.engagedAt !== null &&
        now - account.engagedAt >= FOLLOWBACK_AFTER_MS &&
        (account.checkedAt === null ||
          account.checkedAt < account.engagedAt + FOLLOWBACK_AFTER_MS ||
          now - account.checkedAt >= RECHECK_MS),
    );
    if (recheck)
      return { id: recheck.key, step: { kind: 'profile', platform: recheck.platform, handle: recheck.handle } };
    if (waiting >= WAITING_MAX) return null;
    const expand = audience.accounts
      .filter(account => readable(account) && account.engagedAt !== null && !account.expanded)
      .sort((a, b) => b.score - a.score)[0];
    if (expand)
      return { id: expand.key, step: { kind: 'following', platform: expand.platform, handle: expand.handle } };
    const searches = audience.profile.searches;
    const searchOn = audience.platforms.find(platform => this.policy(platform).discover === 'browser');
    if (searches.length && searchOn && toRead.length < QUEUE_LOW) {
      const query = searches[audience.searchIndex % searches.length]!;
      return { id: `search:${audience.searchIndex}`, step: { kind: 'search', platform: searchOn, query } };
    }
    return null;
  }

  // ── Starting and following a run ────────────────────────────────────────────────────────────────────────────

  private async begin(
    audience: WorkspaceAudience,
    step: BrowserStep,
    what: { kind: 'act' | 'read'; id: string },
  ): Promise<void> {
    const now = this.now();
    // The key makes asking twice (a worker stopped between the start and this write) return the same run
    const key = `audience:${audience.workspaceId}:${what.kind}:${what.id}:${step.kind}:${what.kind === 'act' ? '' : this.clock.day(now)}`;
    let runId: string;
    try {
      runId = await this.deps.driver.start(audience, step, key);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The run could not start.';
      // Counted like a failed step, so a run that never starts (a budget, a paused agent) stops the workspace
      const after = await this.deps.store.update(audience.workspaceId, current => {
        current.failures += 1;
        current.log.push(
          logLine(now, what.kind === 'act' ? (step.kind as AudienceLogEntry['kind']) : 'read', false, message),
        );
        return current;
      });
      if (after.failures >= FAILURES_TO_STOP) {
        await this.stopFor(audience.workspaceId, 'error', `${after.failures} steps in a row did not go through.`, null);
      }
      return;
    }
    // Stopped, switched off or busy while the run was starting: it is cancelled, never left running unseen
    let taken = true;
    await this.deps.store.update(audience.workspaceId, current => {
      if (!current.enabled || current.stopped || current.running) {
        taken = false;
        return current;
      }
      current.running = { ...what, runId, startedAt: now, step };
      if (what.kind === 'act') {
        const item = current.plan.find(entry => entry.id === what.id);
        if (item) {
          item.status = 'running';
          item.runId = runId;
        }
      }
      if (step.kind === 'search') current.searchIndex += 1;
      return current;
    });
    if (!taken) await this.deps.driver.cancel(runId).catch(() => undefined);
  }

  /** Looks in on the running step: still going, too long, or ended (then its result is applied). */
  private async lookIn(audience: WorkspaceAudience): Promise<void> {
    const running = audience.running!;
    const check = await this.deps.driver.check(running.runId);
    const now = this.now();
    if (check.state === 'running') {
      if (now - running.startedAt < RUN_MAX_MS) return;
      await this.deps.driver.cancel(running.runId).catch(() => undefined);
      return this.apply(audience.workspaceId, running, { kind: 'failed', detail: 'It took too long and was stopped.' });
    }
    const step = running.step;
    if (check.refused) {
      const detail = 'the page tried to make Ava do something outside this step, and the gate refused it';
      return this.apply(audience.workspaceId, running, { kind: 'challenge', detail });
    }
    const outcome: StepOutcome =
      check.error && !check.waitingUser && !check.report
        ? { kind: 'failed', detail: check.error }
        : readReport(step, check.report ?? check.error ?? '', check.waitingUser === true);
    return this.apply(audience.workspaceId, running, outcome);
  }

  // ── Results ─────────────────────────────────────────────────────────────────────────────────────────────────

  private async apply(
    workspaceId: string,
    running: NonNullable<WorkspaceAudience['running']>,
    outcome: StepOutcome,
  ): Promise<void> {
    const step = running.step;
    const now = this.now();
    if (outcome.kind === 'challenge') return this.stopFor(workspaceId, 'challenge', outcome.detail, running);

    // A profile read that plans needs the model for the reply: done before the write, outside the store's queue
    let planned: PlannedAction[] = [];
    if (outcome.kind === 'profile' && step.kind === 'profile') {
      const audience = await this.deps.store.get(workspaceId);
      const account = audience.accounts.find(entry => entry.key === running.id);
      if (account && account.status === 'queued' && !outcome.profile.blocked && !outcome.profile.muted) {
        const rescored = scoreAccount(audience.profile, {
          name: outcome.profile.name || account.name,
          bio: outcome.profile.bio || account.bio,
        });
        if (!rescored.excluded && (rescored.score >= SCORE_THRESHOLD || account.source === 'avi')) {
          planned = await this.plan(audience, account, outcome.profile.posts, now);
        }
      }
    }

    let failuresNow = 0;
    let stale = false;
    const after = await this.deps.store.update(workspaceId, current => {
      // Stop (or switching off) already settled this run: its late result changes nothing
      if (current.running?.runId !== running.runId) {
        stale = true;
        return current;
      }
      current.running = null;
      const item = running.kind === 'act' ? current.plan.find(entry => entry.id === running.id) : undefined;
      const account = item
        ? current.accounts.find(entry => entry.key === item.accountKey)
        : current.accounts.find(entry => entry.key === running.id);
      switch (outcome.kind) {
        case 'done': {
          if (item) {
            item.status = 'done';
            item.doneAt = now;
            item.error = null;
          }
          if (account) {
            account.status = 'engaged';
            account.engagedAt ??= now;
          }
          current.failures = 0;
          current.log.push(
            logLine(
              now,
              (item?.kind ?? 'follow') as AudienceLogEntry['kind'],
              true,
              item?.kind === 'reply' ? item.text : '',
              account,
              item?.url,
            ),
          );
          break;
        }
        case 'blocked':
        case 'muted':
          if (item) {
            item.status = 'skipped';
            item.error = outcome.kind;
          }
          if (account) addToList(current, account.platform, account.handle, outcome.kind, now);
          current.failures = 0;
          break;
        case 'failed':
          if (item) {
            item.status = 'failed';
            item.error = outcome.detail.slice(0, 200);
          }
          // A read that failed is not tried again and again: a first profile read skips the person, a recheck waits
          // its full time again, a circle that could not be read is not read again
          if (!item && account) {
            if (step.kind === 'following') account.expanded = true;
            else if (account.checkedAt === null) {
              account.checkedAt = now;
              if (account.status === 'queued') account.status = 'skipped';
            } else account.checkedAt = now;
          }
          current.failures += 1;
          current.log.push(
            logLine(
              now,
              item ? (item.kind as AudienceLogEntry['kind']) : 'read',
              false,
              outcome.detail,
              account,
              item?.url,
            ),
          );
          break;
        case 'accounts': {
          const source = step.kind === 'following' ? 'graph' : 'search';
          const via = step.kind === 'following' ? `@${step.handle}` : step.kind === 'search' ? step.query : '';
          const added = addFound(current, step.platform ?? 'x', outcome.accounts, source, via, now);
          if (step.kind === 'following' && account) account.expanded = true;
          current.failures = 0;
          current.log.push(
            logLine(now, 'discover', true, `${outcome.accounts.length} found, ${added} new (${via})`, null),
          );
          break;
        }
        case 'profile': {
          if (!account) break;
          const profile: ProfileReading = outcome.profile;
          if (profile.blocked || profile.muted) {
            addToList(current, account.platform, account.handle, profile.blocked ? 'blocked' : 'muted', now);
            break;
          }
          if (profile.name) account.name = profile.name;
          if (profile.bio) account.bio = profile.bio;
          const score = scoreAccount(current.profile, account);
          account.score = score.score;
          account.reasons = score.reasons;
          account.followsBack = profile.followsYou;
          account.checkedAt = now;
          account.topics = [
            ...new Set(profile.posts.flatMap(post => topicWords(`${post.text} ${post.replyToText}`))),
          ].slice(0, 40);
          if (account.status === 'queued') {
            const fresh = planned.filter(action => action.accountKey === account.key);
            if (fresh.length) {
              current.plan.push(...fresh);
              account.status = 'planned';
            } else if (score.excluded || score.score < SCORE_THRESHOLD) {
              account.status = 'skipped';
            }
          }
          current.failures = 0;
          current.log.push(logLine(now, 'read', true, account.followsBack ? 'Follows you' : '', account, account.url));
          break;
        }
      }
      failuresNow = current.failures;
      return current;
    });
    if (stale) return;

    if (failuresNow >= FAILURES_TO_STOP) {
      await this.stopFor(workspaceId, 'error', `${failuresNow} steps in a row did not go through.`, null);
      return;
    }
    const waiting = after.plan.filter(item => item.status === 'waiting');
    if (planned.some(item => item.status === 'waiting')) {
      await this.deps.tell({
        workspaceId,
        key: `audience:${workspaceId}:waiting:${this.clock.day(now)}`,
        title: t('audience_inbox_waiting_title'),
        body: t('audience_inbox_waiting_body', [String(waiting.length)]),
        urgent: false,
      });
    }
  }

  /** The actions for one good person, from their latest posts: follow, a like or two, and a reply where they reply. */
  async plan(
    audience: WorkspaceAudience,
    account: AudienceAccount,
    posts: readonly FoundPost[],
    now: number,
  ): Promise<PlannedAction[]> {
    const make = (kind: PlannedAction['kind'], url: string, postText = '', text = ''): PlannedAction => {
      const unattended = runsUnattended(kind, account.platform, audience.freeFire, this.policies);
      return {
        id: this.newId(),
        accountKey: account.key,
        platform: account.platform,
        kind,
        url,
        postText: postText.slice(0, POST_TEXT_MAX),
        text,
        status: unattended ? 'approved' : 'waiting',
        preTicked: kind !== 'reply' || fitsStyle(audience.style as ReplyStyle, text),
        approvedBy: unattended ? 'free' : null,
        edited: false,
        createdAt: now,
        doneAt: null,
        runId: null,
        error: null,
      };
    };
    if (this.policy(account.platform).acts === 'hand-off') return [make('open', account.url)];
    const actions = [make('follow', account.url)];
    // Their own posts only (a report could slip in anyone's), and never a post by someone on the list
    const own = posts.filter(
      post => !post.replyToUrl && post.text.trim() && handleFromUrl(post.url)?.handle === account.handle,
    );
    const allowed = (url: string) => {
      const author = handleFromUrl(url);
      return !!author && !isOnList(audience, author.platform, author.handle);
    };
    for (const post of own.slice(0, LIKES_PER_PERSON)) actions.push(make('like', post.url, post.text));
    if (audience.caps.repliesPerDay > 0) {
      // Where they reply first: that is the conversation they are in
      const where = posts.find(post => post.replyToUrl && post.replyToText.trim() && allowed(post.replyToUrl));
      const target = where
        ? { url: where.replyToUrl!, text: where.replyToText }
        : own[0]
          ? { url: own[0].url, text: own[0].text }
          : null;
      if (target) {
        const { voice, never } = await this.deps.voiceOf(audience.workspaceId);
        const answer = await this.deps
          .draftReply(audience.workspaceId, {
            post: target.text.slice(0, POST_TEXT_MAX),
            voice,
            never,
            style: audience.style,
          })
          .catch(() => null);
        const reply = replyFromAnswer(answer);
        if (reply) actions.push(make('reply', target.url, target.text, reply));
      }
    }
    return actions;
  }

  // ── Stopping ────────────────────────────────────────────────────────────────────────────────────────────────

  async stopFor(
    workspaceId: string,
    reason: 'challenge' | 'error' | 'avi',
    detail: string,
    running: WorkspaceAudience['running'],
  ): Promise<void> {
    const now = this.now();
    if (running) await this.deps.driver.cancel(running.runId).catch(() => undefined);
    await this.deps.store.update(workspaceId, current => {
      current.stopped = { at: now, reason, detail: detail.slice(0, 300) };
      if (current.running) {
        const item = current.plan.find(entry => entry.id === current.running!.id);
        // An action cut off is not run again by itself: it may have gone through
        if (item && item.status === 'running') {
          item.status = 'failed';
          item.error = 'Stopped part way: check the page before approving it again.';
        }
      }
      current.running = null;
      current.log.push(logLine(now, 'stop', reason === 'avi', detail));
      return current;
    });
    if (reason === 'avi') return;
    await this.deps.tell({
      workspaceId,
      key: `audience:${workspaceId}:stop:${now}`,
      title: t(reason === 'challenge' ? 'audience_inbox_challenge_title' : 'audience_inbox_stopped_title'),
      body:
        reason === 'challenge'
          ? t('audience_inbox_challenge_body', [detail])
          : t('audience_inbox_stopped_body', [detail]),
      urgent: true,
    });
  }
}
