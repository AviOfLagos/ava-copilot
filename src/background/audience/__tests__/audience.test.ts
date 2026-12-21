import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import type { AudienceLogEntry, AudiencePlatform, WorkspaceAudience } from '@extension/storage';

vi.hoisted(() => {
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: async () => ({}), set: async () => undefined, onChanged: { addListener: () => undefined } },
      session: { get: async () => ({}), set: async () => undefined, onChanged: { addListener: () => undefined } },
    },
    i18n: { getMessage: (key: string) => key },
  });
});

import { emptyAudience, trimAudience } from '@extension/storage/lib/audience/store';
import { mirrorAudienceSchema, workspacesChangeSchema } from '@src/shared/lib/protocol/companion';
import { applyAudienceChange, audienceView } from '../app';
import { addPeople, answerPlan, resetStyle, saveSettings, setDoNotEngage, stopNow } from '../commands';
import type { CommandDeps } from '../commands';
import { blockedOrMuted, challengeIn } from '../challenge';
import { checkReply, profileFromAnswer, replyFromAnswer } from '../draft';
import { AudienceEngine, FAILURES_TO_STOP } from '../engine';
import type { AudienceDriver, AudienceStoreLike, EngineDeps, RunCheck } from '../engine';
import { buildInsight, topicWords } from '../insight';
import { clampCaps, inActiveHours, mayAct } from '../pace';
import type { LocalClock } from '../pace';
import { freeFireAllowed, PLATFORM_POLICIES, platformOfUrl, runsUnattended } from '../policy';
import type { PlatformPolicy } from '../policy';
import { cleanHandle, handleFromUrl, profileFromWordsPlain, scoreAccount } from '../profile';
import { describeStyle, fitsStyle, learnApproved, learnRejected, STYLE_MIN_APPROVED } from '../style';
import { grantFor, postUrl, readReport, taskFor } from '../steps';
import type { BrowserStep } from '../steps';

// ── A fixed clock: Monday 2026-12-21, hours as given, all in one made-up local day ────────────────────────────────
const HOUR = 60 * 60_000;
const DAY0 = Date.UTC(2026, 11, 21, 0, 0, 0);
const clock: LocalClock = {
  hour: at => Math.floor(((at - DAY0) % (24 * HOUR)) / HOUR),
  weekday: at => (1 + Math.floor((at - DAY0) / (24 * HOUR))) % 7,
  day: at => `d${Math.floor((at - DAY0) / (24 * HOUR))}`,
};
const at = (hour: number, minute = 0, day = 0) => DAY0 + day * 24 * HOUR + hour * HOUR + minute * 60_000;

const PROFILE = {
  roles: ['founder', 'product manager', 'recruiter'],
  orgs: ['y combinator', 'wellfound'],
  signals: ['hiring', 'b2b'],
  exclude: ['crypto'],
  searches: ['yc founder', 'startup recruiter'],
};

// A made-up platform whose rules allow everything alone: only to test that free fire works where allowed
const OPEN_POLICIES: Record<AudiencePlatform, PlatformPolicy> = {
  ...PLATFORM_POLICIES,
  x: { ...PLATFORM_POLICIES.x, unattended: ['follow', 'like', 'reply'] },
};

class MemoryStore implements AudienceStoreLike {
  data: Record<string, WorkspaceAudience> = {};
  async all() {
    return { workspaces: structuredClone(this.data) };
  }
  async get(id: string) {
    return structuredClone(this.data[id] ?? emptyAudience(id));
  }
  async update(id: string, change: (audience: WorkspaceAudience) => WorkspaceAudience) {
    const next = trimAudience(change(await this.get(id)));
    this.data[id] = structuredClone(next);
    return next;
  }
}

/** A mocked platform: each step answers from a script, at once. */
class MockPlatform implements AudienceDriver {
  started: { step: BrowserStep; key: string; runId: string }[] = [];
  cancelled: string[] = [];
  answers = new Map<string, RunCheck>();
  answer: (step: BrowserStep) => RunCheck = () => ({ state: 'ended', report: 'DONE' });
  private n = 0;
  async start(_audience: WorkspaceAudience, step: BrowserStep, key: string) {
    const runId = `run${++this.n}`;
    this.started.push({ step, key, runId });
    this.answers.set(runId, this.answer(step));
    return runId;
  }
  async check(runId: string) {
    return this.answers.get(runId) ?? { state: 'ended' as const, error: 'gone' };
  }
  async cancel(runId: string) {
    this.cancelled.push(runId);
  }
}

const profileReport = (posts: object[] = [], extra: object = {}) =>
  JSON.stringify({ name: 'Jane', bio: 'Founder at a YC startup, hiring', followsYou: false, posts, ...extra });
const searchReport = (accounts: object[]) => JSON.stringify({ accounts });

function setup(overrides: Partial<EngineDeps> = {}, audience: Partial<WorkspaceAudience> = {}) {
  const store = new MemoryStore();
  store.data.ws = {
    ...emptyAudience('ws'),
    enabled: true,
    agentId: 'agent1',
    profile: PROFILE,
    hours: { start: 9, end: 18, days: [1, 2, 3, 4, 5] },
    ...audience,
  };
  const platform = new MockPlatform();
  const told: { key: string; title: string; urgent: boolean }[] = [];
  let now = at(10);
  let ids = 0;
  const engine = new AudienceEngine({
    store,
    driver: platform,
    ensureAgent: async () => 'agent1',
    draftReply: async () => 'Curious how you decided what to cut from the first version, that part is always hard.',
    voiceOf: async () => ({ voice: 'plain', never: [] }),
    tell: async item => void told.push(item),
    now: () => now,
    clock,
    newId: () => `a${++ids}`,
    ...overrides,
  });
  return {
    store,
    platform,
    told,
    engine,
    advance: (ms: number) => (now += ms),
    setNow: (value: number) => (now = value),
  };
}

const ok = (kind: AudienceLogEntry['kind'], when: number): AudienceLogEntry => ({
  at: when,
  kind,
  platform: 'x',
  handle: 'h',
  url: null,
  ok: true,
  detail: '',
});

// ── Plain rules ────────────────────────────────────────────────────────────────────────────────────────────────────

describe('the platforms’ rules', () => {
  it('keep free fire locked on X and LinkedIn', () => {
    expect(freeFireAllowed(['x'])).toBe(false);
    expect(freeFireAllowed(['linkedin'])).toBe(false);
    expect(runsUnattended('follow', 'x', true)).toBe(false);
    expect(PLATFORM_POLICIES.linkedin.acts).toBe('hand-off');
    expect(PLATFORM_POLICIES.linkedin.discover).toBe('none');
  });

  it('let free fire work only where every chosen platform allows it', () => {
    expect(freeFireAllowed(['x'], OPEN_POLICIES)).toBe(true);
    expect(freeFireAllowed(['x', 'linkedin'], OPEN_POLICIES)).toBe(false);
    expect(runsUnattended('reply', 'x', true, OPEN_POLICIES)).toBe(true);
    expect(runsUnattended('reply', 'x', false, OPEN_POLICIES)).toBe(false);
  });

  it('know a platform only by its own https host', () => {
    expect(platformOfUrl('https://x.com/a')).toBe('x');
    expect(platformOfUrl('https://mobile.twitter.com/a')).toBe('x');
    expect(platformOfUrl('https://x.com.evil.io/a')).toBeNull();
    expect(platformOfUrl('http://x.com/a')).toBeNull();
  });
});

describe('the target profile', () => {
  it('scores roles, organisations and signals by whole word, with short forms', () => {
    const score = scoreAccount(PROFILE, { name: 'Ada', bio: 'PM at a YC company. Hiring!' });
    expect(score.reasons).toEqual(['product manager', 'y combinator', 'hiring']);
    expect(score.score).toBe(5);
    expect(scoreAccount(PROFILE, { name: 'npm fan', bio: 'I love npm' }).score).toBe(0);
  });

  it('rules out an excluded word whatever else fits', () => {
    expect(scoreAccount(PROFILE, { name: 'x', bio: 'YC founder, crypto maxi' })).toMatchObject({
      score: 0,
      excluded: true,
    });
  });

  it('reads handles and profile addresses strictly', () => {
    expect(cleanHandle('x', '@Jane_Doe')).toBe('jane_doe');
    expect(cleanHandle('x', 'jane doe')).toBe('');
    expect(handleFromUrl('https://x.com/JaneDoe/status/1')).toEqual({ platform: 'x', handle: 'janedoe' });
    expect(handleFromUrl('https://www.linkedin.com/in/jane-doe-123/')).toEqual({
      platform: 'linkedin',
      handle: 'jane-doe-123',
    });
    expect(handleFromUrl('https://evil.io/x.com/jane')).toBeNull();
  });

  it('falls back to a plain reading of his words when the model gives nothing usable', () => {
    const words = 'founders, PMs, TPMs and recruiters at YC companies and Wellfound startups';
    const plain = profileFromWordsPlain(words);
    expect(plain.roles).toEqual(
      expect.arrayContaining(['founder', 'product manager', 'technical program manager', 'recruiter']),
    );
    expect(plain.orgs).toEqual(['y combinator', 'wellfound']);
    expect(profileFromAnswer('not json', words)).toEqual(plain);
    const fromModel = profileFromAnswer(
      '{"roles":["Founder"],"orgs":["YC"],"signals":[],"exclude":[],"searches":["yc founder"]}',
      words,
    );
    expect(fromModel.roles).toEqual(['founder']);
  });
});

describe('the pace', () => {
  const inputs = (log: AudienceLogEntry[] = []) => ({
    caps: { followsPerHour: 3, followsPerDay: 5, likesPerDay: 2, repliesPerDay: 1, readsPerDay: 3 },
    hours: { start: 9, end: 18, days: [1, 2, 3, 4, 5] },
    log,
  });

  it('acts only in active hours on active days', () => {
    expect(inActiveHours(inputs().hours, at(8, 59), clock)).toBe(false);
    expect(inActiveHours(inputs().hours, at(9), clock)).toBe(true);
    expect(inActiveHours(inputs().hours, at(18), clock)).toBe(false);
    // Day 5 is Saturday
    expect(mayAct('follow', inputs(), at(10, 0, 5), clock)).toMatchObject({ ok: false, reason: 'hours' });
  });

  it('holds follows to three an hour, and a gap between any two actions', () => {
    const log = [ok('follow', at(10, 0)), ok('follow', at(10, 10)), ok('follow', at(10, 20))];
    expect(mayAct('follow', inputs(log), at(10, 30), clock)).toEqual({
      ok: false,
      reason: 'hour-cap',
      until: at(11, 0),
    });
    expect(mayAct('like', inputs(log), at(10, 22), clock)).toMatchObject({ ok: false, reason: 'gap' });
    expect(mayAct('like', inputs(log), at(10, 30), clock)).toEqual({ ok: true });
    expect(mayAct('follow', inputs(log), at(11, 1), clock)).toEqual({ ok: true });
  });

  it('stops at the day caps and counts only what went through', () => {
    const log = [ok('like', at(9, 0)), ok('like', at(9, 10)), { ...ok('reply', at(9, 20)), ok: false }];
    expect(mayAct('like', inputs(log), at(12), clock)).toMatchObject({ ok: false, reason: 'day-cap' });
    expect(mayAct('reply', inputs(log), at(12), clock)).toEqual({ ok: true });
    // The next day starts clean
    expect(mayAct('like', inputs(log), at(12, 0, 1), clock)).toEqual({ ok: true });
  });

  it('keeps the caps he sets inside the limits', () => {
    expect(
      clampCaps({ followsPerHour: 50, followsPerDay: -2, likesPerDay: 1.7, repliesPerDay: NaN, readsPerDay: 999 }),
    ).toEqual({
      followsPerHour: 3,
      followsPerDay: 0,
      likesPerDay: 1,
      repliesPerDay: 0,
      readsPerDay: 80,
    });
  });
});

describe('the learned reply style', () => {
  const reply = (n: number) => `This is a fine reply number ${n}, short and to the point. What do you think?`;

  it('says nothing until enough replies were approved', () => {
    let style = emptyAudience('ws').style;
    for (let i = 0; i < STYLE_MIN_APPROVED - 1; i++) style = learnApproved(style, reply(i), false);
    expect(fitsStyle(style, reply(9))).toBe(false);
    expect(describeStyle(style)).toMatch(/Still learning/);
    style = learnApproved(style, reply(8), false);
    expect(fitsStyle(style, reply(9))).toBe(true);
    expect(describeStyle(style)).toMatch(/usually ends with a question/);
  });

  it('does not fit a much longer draft, emoji he never used, or a style he mostly edits or turns down', () => {
    let style = emptyAudience('ws').style;
    for (let i = 0; i < 4; i++) style = learnApproved(style, reply(i), false);
    expect(fitsStyle(style, `${reply(1)} ${reply(2)}`)).toBe(false);
    expect(fitsStyle(style, reply(1).replace('?', '? 🚀'))).toBe(false);
    let edited = emptyAudience('ws').style;
    for (let i = 0; i < 4; i++) edited = learnApproved(edited, reply(i), i > 0);
    expect(fitsStyle(edited, reply(5))).toBe(false);
    let refused = style;
    for (let i = 0; i < 4; i++) refused = learnRejected(refused);
    expect(fitsStyle(refused, reply(5))).toBe(false);
  });
});

describe('replies', () => {
  it('keeps only one plain paragraph with no links, mentions, hashtags or bot talk', () => {
    expect(checkReply('"Great point about pricing pages, we saw the same thing."')).toBe(
      'Great point about pricing pages, we saw the same thing.',
    );
    expect(checkReply('Check out https://example.com for more on this topic')).toBeNull();
    expect(checkReply('Try our tool at suture.dev, it does exactly this')).toBeNull();
    expect(checkReply('@jane totally agree with this take on hiring')).toBeNull();
    expect(checkReply('Totally agree with this take on hiring #startups')).toBeNull();
    expect(checkReply('As an AI language model I think this is a great point')).toBeNull();
    expect(checkReply('Too short')).toBeNull();
    expect(replyFromAnswer('SKIP')).toBeNull();
  });
});

describe('challenges, blocks and mutes', () => {
  it('stops on a check, a warning, a limit or a lock', () => {
    expect(challengeIn('CHALLENGE: a captcha page')).toBe('a captcha page');
    expect(challengeIn('We noticed some unusual activity on your account')).toMatch(/unusual/);
    expect(challengeIn('Rate limit exceeded. Try again later.')).toMatch(/rate limit/);
    expect(challengeIn('Your account is temporarily locked')).toMatch(/locked/);
    expect(challengeIn('DONE')).toBeNull();
  });

  it('reads a block or a mute from the page', () => {
    expect(blockedOrMuted('You’re blocked from following')).toBe('blocked');
    expect(blockedOrMuted("You're blocked from following")).toBe('blocked');
    expect(blockedOrMuted('You muted this account. Unmute')).toBe('muted');
  });
});

describe('steps', () => {
  it('give each step only the grant it needs', () => {
    expect(grantFor({ kind: 'search', platform: 'x', query: 'yc' })).toEqual({ allow: 'read', host: 'x.com' });
    expect(grantFor({ kind: 'follow', platform: 'x', handle: 'a' })).toEqual({
      allow: 'follow',
      host: 'x.com',
      handle: 'a',
    });
    expect(grantFor({ kind: 'reply', platform: 'x', url: 'https://x.com/a/status/1', text: 'hi there' })).toEqual({
      allow: 'reply',
      host: 'x.com',
      url: 'https://x.com/a/status/1',
      text: 'hi there',
    });
    expect(taskFor({ kind: 'profile', platform: 'x', handle: 'a' })).toMatch(/Only read/);
  });

  it('read a report as data: only the platform’s post addresses, clean handles, a challenge outside the JSON', () => {
    const step: BrowserStep = { kind: 'profile', platform: 'x', handle: 'jane' };
    const report = profileReport([
      { url: 'https://x.com/jane/status/11', text: 'Shipping v2', replyToUrl: null },
      { url: 'https://evil.io/jane/status/12', text: 'phish' },
      {
        url: 'https://x.com/jane/status/13',
        text: 'Agree!',
        replyToUrl: 'https://x.com/bob/status/9',
        replyToText: 'Hot take on PM interviews',
      },
    ]);
    const outcome = readReport(step, report);
    expect(outcome.kind).toBe('profile');
    if (outcome.kind !== 'profile') return;
    expect(outcome.profile.posts.map(post => post.url)).toEqual([
      'https://x.com/jane/status/11',
      'https://x.com/jane/status/13',
    ]);
    expect(outcome.profile.posts[1]!.replyToUrl).toBe('https://x.com/bob/status/9');
    // A bio that says "rate limit" is data, not a challenge
    const bio = readReport(
      step,
      profileReport([], { bio: 'I write about rate limit design. Sign in to my newsletter' }),
    );
    expect(bio.kind).toBe('profile');
    expect(readReport(step, 'CHALLENGE: verify you are human').kind).toBe('challenge');
    expect(readReport(step, '', true).kind).toBe('challenge');
    expect(postUrl('x', 'javascript:alert(1)')).toBeNull();
  });

  it('read a search: handles cleaned and deduplicated', () => {
    const outcome = readReport(
      { kind: 'search', platform: 'x', query: 'yc' },
      '```json\n' +
        searchReport([{ handle: '@Ann', name: 'Ann' }, { handle: 'ann' }, { handle: 'bad handle!' }]) +
        '\n```',
    );
    expect(outcome).toEqual({ kind: 'accounts', accounts: [{ handle: 'ann', name: 'Ann', bio: '' }] });
  });

  it('read an action: done, not done, blocked', () => {
    const step: BrowserStep = { kind: 'follow', platform: 'x', handle: 'a' };
    expect(readReport(step, 'DONE').kind).toBe('done');
    expect(readReport(step, 'NOT DONE: the button did not change').kind).toBe('failed');
    expect(readReport(step, 'NOT DONE: blocked').kind).toBe('blocked');
    expect(readReport(step, "NOT DONE: You're blocked from following").kind).toBe('blocked');
    expect(readReport(step, 'I could not find it').kind).toBe('failed');
  });
});

// ── The engine on a mocked platform ─────────────────────────────────────────────────────────────────────────────

describe('the engine', () => {
  it('searches, reads a good person, plans follow, likes and a reply, and waits for his tick (Confirm)', async () => {
    const { engine, platform, store, told, advance } = setup();
    platform.answer = step =>
      step.kind === 'search'
        ? {
            state: 'ended',
            report: searchReport([
              { handle: 'jane', name: 'Jane', bio: 'YC founder, hiring' },
              { handle: 'cryp', bio: 'crypto founder' },
            ]),
          }
        : step.kind === 'profile'
          ? {
              state: 'ended',
              report: profileReport([
                { url: 'https://x.com/jane/status/1', text: 'We shipped our onboarding rewrite today' },
                { url: 'https://x.com/jane/status/2', text: 'Hiring a founding engineer' },
                {
                  url: 'https://x.com/jane/status/3',
                  text: 'Same',
                  replyToUrl: 'https://x.com/bob/status/7',
                  replyToText: 'PM interviews are broken',
                },
              ]),
            }
          : { state: 'ended', report: 'DONE' };

    await engine.tickWorkspace('ws'); // starts the search
    expect(platform.started[0]!.step).toEqual({ kind: 'search', platform: 'x', query: 'yc founder' });
    await engine.tickWorkspace('ws'); // applies it
    let audience = await store.get('ws');
    expect(audience.accounts.map(a => [a.handle, a.status])).toEqual([
      ['jane', 'queued'],
      ['cryp', 'skipped'],
    ]);

    advance(3 * 60_000);
    await engine.tickWorkspace('ws'); // reads Jane
    expect(platform.started[1]!.step).toEqual({ kind: 'profile', platform: 'x', handle: 'jane' });
    await engine.tickWorkspace('ws'); // plans
    audience = await store.get('ws');
    expect(audience.plan.map(item => [item.kind, item.status, item.url])).toEqual([
      ['follow', 'waiting', 'https://x.com/jane'],
      ['like', 'waiting', 'https://x.com/jane/status/1'],
      ['like', 'waiting', 'https://x.com/jane/status/2'],
      // Where she replied
      ['reply', 'waiting', 'https://x.com/bob/status/7'],
    ]);
    expect(audience.accounts[0]!.status).toBe('planned');
    expect(told.map(item => item.title)).toEqual(['audience_inbox_waiting_title']);

    // Nothing acts before his tick
    advance(5 * 60_000);
    await engine.tickWorkspace('ws');
    expect(platform.started.filter(run => ['follow', 'like', 'reply'].includes(run.step.kind))).toEqual([]);
  });

  it('runs approved actions at pace, logs each, and never engages the same person twice', async () => {
    const { engine, platform, store, advance } = setup();
    await store.update('ws', audience => {
      audience.accounts.push({
        key: 'x:jane',
        platform: 'x',
        handle: 'jane',
        name: 'Jane',
        bio: 'YC founder',
        url: 'https://x.com/jane',
        score: 4,
        reasons: [],
        source: 'search',
        via: '',
        status: 'planned',
        firstSeen: 0,
        engagedAt: null,
        followsBack: null,
        checkedAt: 1,
        expanded: false,
        topics: [],
      });
      const base = {
        accountKey: 'x:jane',
        platform: 'x' as const,
        postText: '',
        preTicked: true,
        approvedBy: 'avi' as const,
        edited: false,
        createdAt: 0,
        doneAt: null,
        runId: null,
        error: null,
      };
      audience.plan.push(
        { ...base, id: 'f', kind: 'follow', url: 'https://x.com/jane', text: '', status: 'approved' },
        { ...base, id: 'l', kind: 'like', url: 'https://x.com/jane/status/1', text: '', status: 'approved' },
      );
      return audience;
    });
    const acts = () => platform.started.filter(run => run.step.kind === 'follow' || run.step.kind === 'like');
    await engine.tickWorkspace('ws');
    expect(platform.started[0]!.step).toEqual({ kind: 'follow', platform: 'x', handle: 'jane' });
    await engine.tickWorkspace('ws');
    // The gap holds the like back (a read may run meanwhile)
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    expect(acts()).toHaveLength(1);
    advance(4 * 60_000);
    for (let i = 0; i < 4 && acts().length < 2; i++) await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    expect(acts().map(run => run.step.kind)).toEqual(['follow', 'like']);
    const audience = await store.get('ws');
    expect(audience.plan.filter(item => ['f', 'l'].includes(item.id)).map(item => item.status)).toEqual([
      'done',
      'done',
    ]);
    expect(audience.log.filter(entry => entry.ok).map(entry => entry.kind)).toEqual(['follow', 'like']);
    expect(audience.accounts[0]).toMatchObject({ status: 'engaged', engagedAt: expect.any(Number) });

    // Found again in a later search: not added, not planned
    advance(4 * 60_000);
    platform.answer = () => ({ state: 'ended', report: searchReport([{ handle: 'jane', bio: 'YC founder' }]) });
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    expect((await store.get('ws')).accounts.filter(account => account.handle === 'jane')).toHaveLength(1);
  });

  it('never engages anyone on the do-not-engage list, and lists whoever blocked or is muted', async () => {
    const { engine, platform, store } = setup();
    await store.update('ws', audience => {
      audience.doNotEngage.push({ platform: 'x', handle: 'nope', reason: 'avi', at: 0 });
      return audience;
    });
    platform.answer = step =>
      step.kind === 'search'
        ? {
            state: 'ended',
            report: searchReport([
              { handle: 'nope', bio: 'YC founder' },
              { handle: 'mute', bio: 'YC founder hiring' },
            ]),
          }
        : { state: 'ended', report: profileReport([], { muted: true }) };
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    let audience = await store.get('ws');
    expect(audience.accounts.map(account => account.handle)).toEqual(['mute']);
    await engine.tickWorkspace('ws');
    // The read gap
    await engine.tickWorkspace('ws');
    audience = await store.get('ws');
    expect(audience.accounts[0]!.status).toBe('queued');
  });

  it('stops the workspace on a challenge, cancels the run, and tells him in the Inbox', async () => {
    const { engine, platform, store, told } = setup();
    platform.answer = () => ({ state: 'ended', report: 'CHALLENGE: a "verify you are human" page' });
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    const audience = await store.get('ws');
    expect(audience.stopped).toMatchObject({ reason: 'challenge', detail: 'a "verify you are human" page' });
    expect(audience.running).toBeNull();
    expect(platform.cancelled).toEqual(['run1']);
    expect(told.at(-1)).toMatchObject({ urgent: true, title: 'audience_inbox_challenge_title' });
    // Nothing more runs until he starts it again
    await engine.tickWorkspace('ws');
    expect(platform.started).toHaveLength(1);
  });

  it('stops when the gate refused an action: the page tried to take the step elsewhere', async () => {
    const { engine, platform, store, told } = setup();
    platform.answer = () => ({ state: 'ended', report: 'NOT DONE: refused', refused: true });
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    expect((await store.get('ws')).stopped?.reason).toBe('challenge');
    expect(told.at(-1)?.urgent).toBe(true);
  });

  it('a Stop while a step was starting cancels that run, and its late result changes nothing', async () => {
    const { engine, platform, store } = setup();
    const deps = commandDeps(store);
    const start = platform.start.bind(platform);
    platform.start = async (...args) => {
      await stopNow(deps, 'ws');
      return start(...args);
    };
    await engine.tickWorkspace('ws');
    const audience = await store.get('ws');
    expect(audience.running).toBeNull();
    expect(audience.stopped?.reason).toBe('avi');
    expect(platform.cancelled).toEqual(['run1']);
  });

  it('never likes or replies to a post whose author is on the list, nor plans a post that is not theirs', async () => {
    const { engine, platform, store, advance } = setup();
    await store.update('ws', audience => {
      audience.doNotEngage.push({ platform: 'x', handle: 'bob', reason: 'avi', at: 0 });
      return audience;
    });
    platform.answer = step =>
      step.kind === 'search'
        ? { state: 'ended', report: searchReport([{ handle: 'jane', bio: 'YC founder hiring' }]) }
        : {
            state: 'ended',
            report: profileReport([
              { url: 'https://x.com/someone/status/5', text: 'Not hers at all' },
              { url: 'https://x.com/jane/status/1', text: 'Hers' },
              {
                url: 'https://x.com/jane/status/3',
                text: 'Same',
                replyToUrl: 'https://x.com/bob/status/7',
                replyToText: 'Bob says',
              },
            ]),
          };
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    advance(3 * 60_000);
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    const plan = (await store.get('ws')).plan;
    expect(plan.map(item => item.url)).not.toContain('https://x.com/someone/status/5');
    expect(plan.map(item => item.url)).not.toContain('https://x.com/bob/status/7');
    expect(plan.filter(item => item.kind === 'like').map(item => item.url)).toEqual(['https://x.com/jane/status/1']);
  });

  it('stops when the gate handed a page to him (a sign-in or a code)', async () => {
    const { engine, platform, store } = setup();
    platform.answer = () => ({ state: 'ended', waitingUser: true });
    await engine.tickWorkspace('ws');
    await engine.tickWorkspace('ws');
    expect((await store.get('ws')).stopped?.reason).toBe('challenge');
  });

  it('stops after failures in a row', async () => {
    const { engine, platform, store, advance } = setup();
    platform.answer = () => ({ state: 'ended', report: 'nonsense' });
    for (let i = 0; i < FAILURES_TO_STOP; i++) {
      await engine.tickWorkspace('ws');
      await engine.tickWorkspace('ws');
      advance(3 * 60_000);
    }
    expect((await store.get('ws')).stopped?.reason).toBe('error');
  });

  it('does nothing outside active hours, and stops a run that takes too long', async () => {
    const { engine, platform, store, setNow, advance } = setup();
    setNow(at(20));
    await engine.tickWorkspace('ws');
    expect(platform.started).toHaveLength(0);
    setNow(at(10));
    platform.answer = () => ({ state: 'running' });
    await engine.tickWorkspace('ws');
    advance(21 * 60_000);
    await engine.tickWorkspace('ws');
    expect(platform.cancelled).toEqual(['run1']);
    expect((await store.get('ws')).running).toBeNull();
  });

  it('plans an "open" hand-off on LinkedIn and never reads or clicks there', async () => {
    const { engine, platform, store } = setup({}, { platforms: ['linkedin'] });
    const deps = commandDeps(store);
    await addPeople(deps, 'ws', ['https://www.linkedin.com/in/jane-doe/']);
    const audience = await store.get('ws');
    expect(audience.plan.map(item => [item.kind, item.status])).toEqual([['open', 'waiting']]);
    await engine.tickWorkspace('ws');
    expect(platform.started).toHaveLength(0);
  });

  it('in free fire, approves by itself only where the platform’s rules allow', async () => {
    const answer = (step: BrowserStep): RunCheck =>
      step.kind === 'profile'
        ? { state: 'ended', report: profileReport([{ url: 'https://x.com/jane/status/1', text: 'Shipping today' }]) }
        : { state: 'ended', report: searchReport([{ handle: 'jane', bio: 'YC founder hiring' }]) };
    const locked = setup({}, { freeFire: true });
    locked.platform.answer = answer;
    const open = setup({ policies: OPEN_POLICIES }, { freeFire: true });
    open.platform.answer = answer;
    for (const run of [locked, open]) {
      await run.engine.tickWorkspace('ws');
      await run.engine.tickWorkspace('ws');
      run.advance(3 * 60_000);
      await run.engine.tickWorkspace('ws');
      await run.engine.tickWorkspace('ws');
    }
    expect((await locked.store.get('ws')).plan.every(item => item.status === 'waiting')).toBe(true);
    expect(
      (await open.store.get('ws')).plan.every(item => item.status === 'approved' && item.approvedBy === 'free'),
    ).toBe(true);
  });
});

// ── His clicks ─────────────────────────────────────────────────────────────────────────────────────────────────────

function commandDeps(
  store: MemoryStore,
  policies?: Record<AudiencePlatform, PlatformPolicy>,
): CommandDeps & { opened: string[]; stopped: string[] } {
  const opened: string[] = [];
  const stopped: string[] = [];
  return {
    store,
    now: () => at(10),
    ensureAgent: async () => 'agent1',
    profileFromWords: async (_id, words) => profileFromWordsPlain(words),
    openForUser: async url => void opened.push(url),
    stopRun: async runId => void stopped.push(runId),
    policies,
    opened,
    stopped,
  };
}

describe('his clicks', () => {
  it('refuse switching on with no profile, and free fire where the rules forbid it', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store);
    await expect(saveSettings(deps, 'ws', { enabled: true })).rejects.toThrow(/Describe who to reach/);
    await expect(saveSettings(deps, 'ws', { freeFire: true })).rejects.toThrow(/automation rules/);
    await saveSettings(deps, 'ws', { profile: PROFILE, enabled: true });
    expect(await store.get('ws')).toMatchObject({ enabled: true, agentId: 'agent1', freeFire: false });
  });

  it('keeps a switched-on workspace from losing its profile, and switching off cuts off the running step', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store);
    await saveSettings(deps, 'ws', { profile: PROFILE, enabled: true });
    const empty = { roles: [], orgs: [], signals: [], exclude: [], searches: [] };
    await expect(saveSettings(deps, 'ws', { profile: empty })).rejects.toThrow(/Describe who to reach/);
    await expect(saveSettings(deps, 'ws', { platforms: [] })).rejects.toThrow(/at least one platform/);
    await store.update('ws', audience => {
      audience.running = {
        kind: 'read',
        id: 'search:0',
        runId: 'run7',
        startedAt: 0,
        step: { kind: 'search', platform: 'x', query: 'yc' },
      };
      return audience;
    });
    await saveSettings(deps, 'ws', { enabled: false });
    expect(deps.stopped).toEqual(['run7']);
    expect((await store.get('ws')).running).toBeNull();
  });

  it('turning free fire off takes back what it approved and has not run', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store, OPEN_POLICIES);
    await saveSettings(deps, 'ws', { profile: PROFILE, freeFire: true });
    await store.update('ws', audience => {
      audience.plan.push({
        id: 'p',
        accountKey: 'x:a',
        platform: 'x',
        kind: 'follow',
        url: '',
        postText: '',
        text: '',
        status: 'approved',
        preTicked: true,
        approvedBy: 'free',
        edited: false,
        createdAt: 0,
        doneAt: null,
        runId: null,
        error: null,
      });
      return audience;
    });
    await saveSettings(deps, 'ws', { freeFire: false });
    expect((await store.get('ws')).plan[0]).toMatchObject({ status: 'waiting', approvedBy: null });
  });

  it('approving teaches the style; an edit is kept and checked; skipping is final', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store);
    const base = {
      accountKey: 'x:a',
      platform: 'x' as const,
      url: 'https://x.com/b/status/1',
      postText: 'post',
      preTicked: false,
      approvedBy: null,
      edited: false,
      createdAt: 0,
      doneAt: null,
      runId: null,
      error: null,
      status: 'waiting' as const,
    };
    await store.update('ws', audience => {
      audience.accounts.push({
        key: 'x:a',
        platform: 'x',
        handle: 'a',
        name: '',
        bio: '',
        url: '',
        score: 4,
        reasons: [],
        source: 'search',
        via: '',
        status: 'planned',
        firstSeen: 0,
        engagedAt: null,
        followsBack: null,
        checkedAt: 1,
        expanded: false,
        topics: [],
      });
      audience.plan.push(
        { ...base, id: 'r1', kind: 'reply', text: 'A draft that is long enough to keep around here' },
        { ...base, id: 'r2', kind: 'reply', text: 'Another draft that is long enough to keep' },
      );
      return audience;
    });
    await expect(answerPlan(deps, 'ws', [{ id: 'r1', text: 'see https://spam.io' }], [])).rejects.toThrow(/no links/);
    await answerPlan(deps, 'ws', [{ id: 'r1', text: 'My own words, short and real, thanks for sharing' }], ['r2']);
    const audience = await store.get('ws');
    const byId = (id: string) => audience.plan.find(item => item.id === id)!;
    expect([byId('r1'), byId('r2')].map(item => [item.status, item.edited, item.approvedBy])).toEqual([
      ['approved', true, 'avi'],
      ['skipped', false, null],
    ]);
    expect(byId('r1').text).toBe('My own words, short and real, thanks for sharing');
    expect(audience.style).toMatchObject({ approved: 1, edited: 1, rejected: 1 });
    await resetStyle(deps, 'ws');
    expect((await store.get('ws')).style.approved).toBe(0);
  });

  it('Stop cuts off the running step and marks it for him to check', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store);
    await store.update('ws', audience => {
      audience.plan.push({
        id: 'f',
        accountKey: 'x:a',
        platform: 'x',
        kind: 'follow',
        url: '',
        postText: '',
        text: '',
        status: 'running',
        preTicked: true,
        approvedBy: 'avi',
        edited: false,
        createdAt: 0,
        doneAt: null,
        runId: 'run9',
        error: null,
      });
      audience.running = {
        kind: 'act',
        id: 'f',
        runId: 'run9',
        startedAt: 0,
        step: { kind: 'follow', platform: 'x', handle: 'a' },
      };
      return audience;
    });
    await stopNow(deps, 'ws');
    const audience = await store.get('ws');
    expect(deps.stopped).toEqual(['run9']);
    expect(audience.stopped?.reason).toBe('avi');
    expect(audience.plan[0]!.status).toBe('failed');
  });

  it('the do-not-engage list takes handles and addresses; a block stays on it', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store);
    await setDoNotEngage(deps, 'ws', 'x', 'https://x.com/Spammer', true);
    await store.update('ws', audience => {
      audience.doNotEngage.push({ platform: 'x', handle: 'blocker', reason: 'blocked', at: 0 });
      return audience;
    });
    await setDoNotEngage(deps, 'ws', 'x', '@blocker', false);
    await setDoNotEngage(deps, 'ws', 'x', 'spammer', false);
    expect((await store.get('ws')).doNotEngage.map(entry => entry.handle)).toEqual(['blocker']);
    await expect(setDoNotEngage(deps, 'ws', 'x', 'not a handle!', true)).rejects.toThrow(/not a X handle/);
  });

  it('a hand-off opens the page in his window and is settled by his word', async () => {
    const store = new MemoryStore();
    const deps = commandDeps(store);
    await addPeople(deps, 'ws', ['https://www.linkedin.com/in/jane-doe/']);
    const id = (await store.get('ws')).plan[0]!.id;
    await applyAudienceChange(deps, { kind: 'audience-handoff', workspaceId: 'ws', actionId: id, step: 'open' });
    expect(deps.opened).toEqual(['https://www.linkedin.com/in/jane-doe/']);
    await applyAudienceChange(deps, { kind: 'audience-handoff', workspaceId: 'ws', actionId: id, step: 'done' });
    const audience = await store.get('ws');
    expect(audience.plan[0]!.status).toBe('done');
    expect(audience.accounts[0]!.status).toBe('engaged');
  });
});

describe('the app’s picture', () => {
  it('fits the protocol, says free fire is locked on X, and shows a reading not done as null', () => {
    const audience = { ...emptyAudience('ws'), profile: PROFILE };
    const view = audienceView(audience, at(10));
    expect(mirrorAudienceSchema.safeParse(view).success).toBe(true);
    expect(view.freeFireAllowed).toBe(false);
    expect(view.rules.map(rule => [rule.platform, rule.acts, rule.freeFire])).toEqual([
      ['x', 'browser', false],
      ['linkedin', 'hand-off', false],
    ]);
    expect(view.insight.followBacks).toBeNull();
  });

  it('the app’s changes parse, and nothing else does', () => {
    expect(workspacesChangeSchema.safeParse({ kind: 'audience-stop', workspaceId: 'ws' }).success).toBe(true);
    expect(
      workspacesChangeSchema.safeParse({
        kind: 'audience-settings',
        workspaceId: 'ws',
        caps: { followsPerHour: 9, followsPerDay: 1, likesPerDay: 1, repliesPerDay: 1, readsPerDay: 1 },
      }).success,
    ).toBe(false);
  });
});

describe('insight', () => {
  it('counts people per topic, follow-backs only from what was read', () => {
    expect(topicWords('Shipping #agents and evals today with the team')).toEqual(
      expect.arrayContaining(['agents', 'shipping', 'evals']),
    );
    const account = (handle: string, topics: string[], followsBack: boolean | null) => ({
      ...emptyAudience('ws').accounts[0]!,
      key: `x:${handle}`,
      platform: 'x' as const,
      handle,
      name: '',
      bio: '',
      url: '',
      score: 4,
      reasons: [],
      source: 'search' as const,
      via: '',
      status: 'engaged' as const,
      firstSeen: 0,
      engagedAt: at(9),
      followsBack,
      checkedAt: followsBack === null ? null : at(10),
      expanded: false,
      topics,
    });
    const insight = buildInsight(
      [account('a', ['evals', 'agents'], true), account('b', ['evals'], false), account('c', ['evals'], null)],
      [ok('follow', at(9)), { ...ok('follow', at(9)), handle: 'a' }, { ...ok('follow', at(9)), handle: 'b' }],
      at(11),
    );
    expect(insight.topics[0]).toEqual({
      topic: 'evals',
      people: 3,
      idea: 'Post about evals: 3 people in your circle wrote about it.',
    });
    expect(insight.followBacks).toBe(1);
    expect(insight.checked).toBe(2);
    expect(buildInsight([], [], at(11)).followBacks).toBeNull();
  });
});
