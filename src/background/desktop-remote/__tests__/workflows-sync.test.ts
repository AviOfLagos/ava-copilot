import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobRecord, RunRecord, RunStep, SkillRecord, WorkflowRecord } from '@extension/storage';
import { skillsMirrorSchema, workflowsMirrorSchema } from '@src/shared/lib/protocol/companion';
import type { SkillsChange, WorkflowsChange, WorkflowsMirror } from '@src/shared/lib/protocol/companion';

// The browser's stores, in memory: the wiring is tested without Chrome
const fake = vi.hoisted(() => ({
  workflows: new Map<string, { id: string; name: string; status: string }>(),
  skills: [] as SkillRecord[],
  runs: [] as { workflowId: string; firingKey: string | null }[],
  setPaused: vi.fn(),
  start: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  setEnabled: vi.fn(),
}));
vi.mock('@extension/storage', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      workflows: { get: async (id: string) => fake.workflows.get(id) },
      runs: {
        where: () => ({
          equals: (id: string) => ({ toArray: async () => fake.runs.filter(run => run.workflowId === id) }),
        }),
      },
    },
    skillStore: {
      all: async () => fake.skills,
      get: async (id: string) => fake.skills.find(skill => skill.id === id && skill.source !== 'builtin'),
      save: fake.save,
      remove: fake.remove,
      setEnabled: fake.setEnabled,
    },
  };
});
vi.mock('@extension/storage/lib/base/base', () => ({
  createStorage: () => ({ get: async () => null, set: async () => {} }),
}));
vi.mock('../../companion/client', () => ({ companionClient: {} }));
vi.mock('../../workflows/instance', () => ({ workflowService: { setPaused: fake.setPaused, start: fake.start } }));
vi.mock('../../workflows/service', () => ({ DESKTOP_RUN_TRIGGER: { type: 'manual', detail: 'desktop' } }));

const { buildSkillsMirror, buildWorkflowsMirror, MirrorSync, MIRROR_RESEND_MS, nodeDetail } =
  await import('../workflows-sync');
const { applySkillChange, applyWorkflowChange } = await import('../workflows-wire');
import type { MirrorSyncState } from '../workflows-sync';

// Made-up workflows and skills only: the repo is public
const spec = {
  v: 1,
  name: 'Morning news',
  description: 'News in the brief',
  nodes: [
    { id: 'start', type: 'trigger.schedule', label: 'Every morning', cron: '30 7 * * *', timezone: 'UTC' },
    { id: 'read', type: 'step.http_get', label: 'Read', url: 'https://news.example.com/feed', maxBytes: 1000 },
    { id: 'brief', type: 'out.brief_section', label: 'Brief', title: 'News', content: '{{read.output}}' },
  ],
  edges: [
    { from: 'start', to: 'read' },
    { from: 'read', to: 'brief' },
  ],
  allowHosts: ['news.example.com'],
  budget: { maxRunsPerDay: 5, maxModelCalls: 5, maxCostUsd: 1 },
};
const workflow = (changes: Partial<WorkflowRecord> = {}): WorkflowRecord => ({
  id: 'w1',
  name: 'Morning news',
  description: 'News in the brief',
  workspaceId: null,
  agentId: null,
  spec,
  version: 1,
  status: 'active',
  failuresInRow: 0,
  lastRunAt: 100,
  createdAt: 1,
  updatedAt: 2,
  lastRunStatus: 'succeeded',
  ...changes,
});
const run = (id: string, startedAt: number, changes: Partial<RunRecord> = {}): RunRecord => ({
  id,
  kind: 'workflow',
  workflowId: 'w1',
  agentId: null,
  workspaceId: null,
  trigger: { type: 'schedule', detail: 'x' },
  status: 'succeeded',
  tainted: false,
  startedAt,
  endedAt: startedAt + 1000,
  leaseUntil: null,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0.01,
  error: null,
  ...changes,
});
const step = (runId: string, changes: Partial<RunStep> = {}): RunStep => ({
  id: `${runId}:brief`,
  runId,
  nodeId: 'brief',
  index: 2,
  status: 'waiting_user',
  sideEffect: true,
  attempts: 0,
  startedAt: null,
  endedAt: null,
  input: null,
  output: null,
  error: null,
  approval: 'pending',
  ...changes,
});
const job = (changes: Partial<JobRecord> = {}): JobRecord =>
  ({ id: 'j1', kind: 'workflow', key: 'workflow:w1', runAt: 5000, status: 'scheduled', ...changes }) as JobRecord;
const skill = (changes: Partial<SkillRecord> = {}): SkillRecord => ({
  id: 'my-notes',
  name: 'my-notes',
  description: 'How I like notes kept',
  urls: [],
  keywords: ['notes'],
  body: 'Keep them short.',
  source: 'written',
  enabled: true,
  updatedAt: 5,
  ...changes,
});

beforeEach(() => {
  fake.workflows.clear();
  fake.skills = [];
  fake.runs = [];
  for (const mock of [fake.setPaused, fake.start, fake.save, fake.remove, fake.setEnabled]) mock.mockReset();
});

describe('buildWorkflowsMirror', () => {
  it('sends each workflow’s steps, its newest runs with their steps, and when it runs next', () => {
    const runs = [run('r1', 10), run('r2', 30, { status: 'waiting_user', endedAt: null }), run('r3', 20)];
    const mirror = buildWorkflowsMirror({
      workflows: [workflow()],
      runs,
      steps: [step('r2'), step('r1', { status: 'succeeded', approval: 'approved' })],
      jobs: [job()],
      now: 9,
    });
    expect(workflowsMirrorSchema.parse(mirror)).toEqual(mirror);
    const [sent] = mirror.workflows;
    expect(sent.nodes.map(node => [node.type, node.detail, node.timezone])).toEqual([
      ['trigger.schedule', '30 7 * * *', 'UTC'],
      ['step.http_get', 'https://news.example.com/feed', null],
      ['out.brief_section', 'News', null],
    ]);
    expect(sent.runs.map(item => item.id)).toEqual(['r2', 'r3', 'r1']);
    expect(sent.runs[0].steps).toEqual([{ nodeId: 'brief', status: 'waiting_user', approval: 'pending', error: null }]);
    expect(sent.nextRunAt).toBe(5000);
  });

  it('says nothing of a next time for a paused one, and shows a draft’s own steps', () => {
    const paused = buildWorkflowsMirror({
      workflows: [workflow({ status: 'paused' })],
      runs: [],
      steps: [],
      jobs: [job()],
      now: 1,
    });
    expect(paused.workflows[0].nextRunAt).toBeNull();
    const draft = buildWorkflowsMirror({
      workflows: [
        workflow({ status: 'draft', spec: null, draft: { spec, baseSpec: null, request: 'x', createdAt: 1 } }),
      ],
      runs: [],
      steps: [],
      jobs: [],
      now: 1,
    });
    expect(draft.workflows[0]).toMatchObject({ status: 'draft', hasDraft: true });
    expect(draft.workflows[0].nodes).toHaveLength(3);
  });

  it('reads a node’s line from what it has, flattened and clipped', () => {
    expect(nodeDetail({ type: 'step.llm', instructions: 'Sum  up\nthe news' })).toBe('Sum up the news');
    expect(nodeDetail({ type: 'trigger.manual' })).toBe('');
    expect(nodeDetail({ task: 'x'.repeat(500) })).toHaveLength(300);
  });
});

describe('buildSkillsMirror', () => {
  it('shows an installed skill’s hidden characters and whether it waits for its review', () => {
    const mirror = buildSkillsMirror(
      [
        skill(),
        skill({
          id: 'theirs',
          name: 'theirs',
          source: 'imported',
          trust: 'external',
          body: 'Do\u200Bthis',
          sha256: 'a',
          approvedSha256: null,
          enabled: false,
          origin: { url: 'https://skills.example.com/theirs.md', kind: 'url', installedAt: 1 },
        }),
      ],
      3,
    );
    expect(skillsMirrorSchema.parse(mirror)).toEqual(mirror);
    expect(mirror.skills[0]).toMatchObject({
      external: false,
      awaitingReview: false,
      from: null,
      body: 'Keep them short.',
    });
    expect(mirror.skills[1]).toMatchObject({
      external: true,
      awaitingReview: true,
      from: 'https://skills.example.com/theirs.md',
      body: 'Do⟨U+200B⟩this',
    });
  });
});

describe('buildSkillsMirror, cut to fit', () => {
  it('says when a skill is cut short, and leaves out the text past the budget', () => {
    const mirror = buildSkillsMirror(
      [
        skill({ name: 'n'.repeat(120) }),
        skill({ id: 'b', name: 'b', body: 'x'.repeat(10) }),
        skill({ id: 'c', name: 'c', body: 'x'.repeat(10) }),
      ],
      1,
      // Room for the first two bodies only
      30,
    );
    expect(skillsMirrorSchema.parse(mirror)).toEqual(mirror);
    expect(mirror.skills.map(item => item.truncated)).toEqual([true, false, true]);
    expect(mirror.skills.reduce((sum, item) => sum + item.body.length, 0)).toBeLessThanOrEqual(30);
    expect(mirror.skills.at(-1)).toMatchObject({ body: '', truncated: true });
  });
});

describe('MirrorSync', () => {
  const mirror: WorkflowsMirror = { workflows: [], updatedAt: 1 };
  const setUp = (
    changes: { id: string; at: number; change: WorkflowsChange }[],
    apply = vi.fn(),
    refuse: (request: { mirror: unknown }) => boolean = () => false,
  ) => {
    let state: MirrorSyncState = { sentHash: null, sentAt: 0, ack: [], failed: [] };
    let now = 1000;
    const pushes: unknown[] = [];
    const sync = new MirrorSync<WorkflowsMirror, WorkflowsChange>({
      read: async () => ({ ...mirror, updatedAt: now }),
      push: async request => {
        pushes.push(request);
        if (refuse(request)) throw new Error('Too big.');
        const reply = { changes: [...changes] };
        changes.length = 0;
        return reply;
      },
      apply,
      getState: async () => state,
      setState: async next => {
        state = next;
      },
      now: () => now,
    });
    return { sync, pushes, state: () => state, later: (ms: number) => (now += ms) };
  };

  it('sends the picture when it changed or a minute passed, and tells what it made and what it could not', async () => {
    const apply = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('"Morning news" is already running.'));
    const { sync, pushes, state, later } = setUp(
      [
        { id: 'c1', at: 1, change: { kind: 'paused', id: 'w1', paused: true } },
        { id: 'c2', at: 1, change: { kind: 'run', id: 'w1' } },
      ],
      apply,
    );
    await sync.tick();
    expect(pushes[0]).toMatchObject({ mirror: { workflows: [] }, ack: [], failed: [] });
    expect(state()).toMatchObject({
      ack: ['c1'],
      failed: [{ id: 'c2', message: '"Morning news" is already running.' }],
    });
    await sync.tick();
    // The same picture is not sent again so soon, but what was made is said
    expect(pushes[1]).toMatchObject({ mirror: null, ack: ['c1'], failed: [{ id: 'c2' }] });
    later(MIRROR_RESEND_MS);
    await sync.tick();
    expect(pushes[2]).toMatchObject({ mirror: { workflows: [] }, ack: [] });
    // Nothing to send or report: Ava Brain is not asked again at once
    await sync.tick();
    expect(pushes).toHaveLength(3);
    later(5_000);
    await sync.tick();
    expect(pushes).toHaveLength(4);
    expect(apply).toHaveBeenCalledWith({ kind: 'run', id: 'w1' }, 1, 'c2');
  });

  it('still makes his changes when Ava Brain refuses the picture', async () => {
    const apply = vi.fn().mockResolvedValue(undefined);
    const { sync, pushes, state } = setUp(
      [{ id: 'c1', at: 1, change: { kind: 'paused', id: 'w1', paused: true } }],
      apply,
      request => request.mirror !== null,
    );
    await expect(sync.tick()).rejects.toThrow('Too big.');
    expect(pushes).toMatchObject([{ mirror: { workflows: [] } }, { mirror: null }]);
    expect(apply).toHaveBeenCalledOnce();
    expect(state().ack).toEqual(['c1']);
  });
});

describe('his changes from the app', () => {
  it('pauses and runs a workflow the browser has, unattended, but not a "Run now" that waited too long', async () => {
    fake.workflows.set('w1', { id: 'w1', name: 'Morning news', status: 'active' });
    await applyWorkflowChange({ kind: 'paused', id: 'w1', paused: false }, 1, 'c1', 2);
    expect(fake.setPaused).not.toHaveBeenCalled();
    await applyWorkflowChange({ kind: 'paused', id: 'w1', paused: true }, 1, 'c2', 2);
    expect(fake.setPaused).toHaveBeenCalledWith('w1', true);

    await applyWorkflowChange({ kind: 'run', id: 'w1' }, 1000, 'c3', 2000);
    expect(fake.start).toHaveBeenCalledWith('w1', {
      trigger: { type: 'manual', detail: 'desktop' },
      attended: false,
      firingKey: 'desktop:c3',
    });
    // The same click again (a tick that stopped before it said so) finds its run
    fake.runs.push({ workflowId: 'w1', firingKey: 'desktop:c3' });
    await applyWorkflowChange({ kind: 'run', id: 'w1' }, 1000, 'c3', 2000);
    expect(fake.start).toHaveBeenCalledOnce();
    await expect(applyWorkflowChange({ kind: 'run', id: 'w1' }, 0, 'c4', 60 * 60_000)).rejects.toThrow(
      /Click Run now again/,
    );
    await expect(applyWorkflowChange({ kind: 'run', id: 'gone' }, 1, 'c5', 2)).rejects.toThrow(
      /no longer in the browser/,
    );
  });

  const markdown = (name: string, body: string) =>
    `---\nname: ${name}\ndescription: How I like notes kept\n---\n\n${body}\n`;

  it('edits only his own skill, on the copy he saw, and renames it as the browser’s settings do', async () => {
    fake.skills = [skill(), skill({ id: 'gmail', name: 'gmail', source: 'builtin', updatedAt: 0 })];
    fake.save.mockResolvedValue({ id: 'my-notes' });
    const edit = (changes: Partial<Extract<SkillsChange, { kind: 'edit' }>> = {}) =>
      applySkillChange({
        kind: 'edit',
        id: 'my-notes',
        markdown: markdown('my-notes', 'Shorter.'),
        base: 5,
        ...changes,
      });

    await edit();
    expect(fake.save).toHaveBeenCalledWith(markdown('my-notes', 'Shorter.'), 'written', '', { editOf: 'my-notes' });
    await expect(edit({ base: 4 })).rejects.toThrow(/changed in the browser/);
    await expect(edit({ markdown: markdown('my-notes', 'Sh\u200Borter.') })).rejects.toThrow(/cannot see/);
    // A name another skill has would replace it
    await expect(edit({ markdown: markdown('gmail', 'Mine now.') })).rejects.toThrow(/Another skill/);
    await expect(
      applySkillChange({ kind: 'edit', id: 'gmail', markdown: markdown('gmail', 'x'), base: 0 }),
    ).rejects.toThrow(/Only a skill you wrote/);

    fake.save.mockResolvedValueOnce({ id: 'kept-notes' });
    await edit({ markdown: markdown('kept-notes', 'Shorter.') });
    expect(fake.remove).toHaveBeenCalledWith('my-notes');
    expect(fake.setEnabled).not.toHaveBeenCalled();
  });

  it('keeps a skill he turned off off, and never edits one the app showed cut short', async () => {
    fake.skills = [skill({ enabled: false })];
    fake.save.mockResolvedValue({ id: 'my-notes' });
    await applySkillChange({ kind: 'edit', id: 'my-notes', markdown: markdown('my-notes', 'Shorter.'), base: 5 });
    expect(fake.setEnabled).toHaveBeenCalledWith('my-notes', false);
    fake.skills = [skill({ body: 'x'.repeat(25_000) })];
    await expect(
      applySkillChange({ kind: 'edit', id: 'my-notes', markdown: markdown('my-notes', 'Short.'), base: 5 }),
    ).rejects.toThrow(/too long/);
  });

  it('takes a rename it made already as made, and an edit whose keywords differ as not made', async () => {
    // The renamed skill is there, the old one too: the tick stopped between saving and removing
    fake.skills = [
      skill(),
      skill({ id: 'kept-notes', name: 'kept-notes', body: 'Shorter.', keywords: [], updatedAt: 9 }),
    ];
    await applySkillChange({ kind: 'edit', id: 'my-notes', markdown: markdown('kept-notes', 'Shorter.'), base: 5 });
    expect(fake.save).not.toHaveBeenCalled();
    expect(fake.remove).toHaveBeenCalledWith('my-notes');
    // Same text, but the browser's copy has keywords the edit does not: changed since he looked
    fake.skills = [skill({ body: 'Shorter.', updatedAt: 9 })];
    await expect(
      applySkillChange({ kind: 'edit', id: 'my-notes', markdown: markdown('my-notes', 'Shorter.'), base: 5 }),
    ).rejects.toThrow(/changed in the browser/);
  });

  it('takes an edit it made already as made', async () => {
    fake.skills = [skill({ body: 'Shorter.', keywords: [], updatedAt: 9 })];
    await applySkillChange({ kind: 'edit', id: 'my-notes', markdown: markdown('my-notes', 'Shorter.'), base: 5 });
    expect(fake.save).not.toHaveBeenCalled();
  });

  it('never edits an installed skill, and turns one on or off only when it changes', async () => {
    fake.skills = [skill({ trust: 'external', source: 'imported' })];
    await expect(
      applySkillChange({ kind: 'edit', id: 'my-notes', markdown: markdown('my-notes', 'x'), base: 5 }),
    ).rejects.toThrow(/Someone else wrote/);
    await applySkillChange({ kind: 'enabled', id: 'my-notes', enabled: true });
    expect(fake.setEnabled).not.toHaveBeenCalled();
    await applySkillChange({ kind: 'enabled', id: 'my-notes', enabled: false });
    expect(fake.setEnabled).toHaveBeenCalledWith('my-notes', false);
  });
});
