import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_SKILLS_ROUTES,
  DESKTOP_WORKFLOWS_ROUTES,
  desktopSkillsReplySchema,
  desktopWorkflowsReplySchema,
  hasHiddenCharacters,
  MIRROR_PUSH_ROUTES,
  skillsPushReplySchema,
  workflowsPushReplySchema,
} from '@protocol';
import type { MirrorSkill, MirrorWorkflow, SkillsMirror, WorkflowsMirror } from '@protocol';
import { AppError } from '../errors';
import { checkSkillChange, checkWorkflowChange, skillsStore, workflowsStore } from '../workflows-view/routes';
import { startTestBrain } from './helpers';

// Made-up workflows and skills only: the repo is public
const workflow = (changes: Partial<MirrorWorkflow> = {}): MirrorWorkflow => ({
  id: 'w1',
  name: 'Morning news',
  description: 'Reads the news and puts the best in the brief',
  status: 'active',
  version: 2,
  failuresInRow: 0,
  lastRunAt: 1,
  lastRunStatus: 'succeeded',
  hasDraft: false,
  nextRunAt: 1000,
  nodes: [
    { id: 'n1', type: 'trigger.schedule', label: 'Every morning', detail: '30 7 * * *', timezone: 'UTC' },
    { id: 'n2', type: 'out.brief_section', label: 'Brief', detail: 'News', timezone: null },
  ],
  runs: [],
  updatedAt: 1,
  ...changes,
});
const workflows = (...items: MirrorWorkflow[]): WorkflowsMirror => ({ workflows: items, updatedAt: 1 });
const skill = (changes: Partial<MirrorSkill> = {}): MirrorSkill => ({
  id: 'my-notes',
  name: 'my-notes',
  description: 'How I like notes kept',
  source: 'written',
  enabled: true,
  updatedAt: 5,
  urls: ['https://notes.example.com/*'],
  keywords: [],
  body: 'Keep them short.',
  external: false,
  awaitingReview: false,
  from: null,
  references: 0,
  truncated: false,
  versions: [],
  ...changes,
});
const skills = (...items: MirrorSkill[]): SkillsMirror => ({ skills: items, updatedAt: 1 });
const MARKDOWN = '---\nname: my-notes\ndescription: How I like notes kept\n---\n\nKeep them very short.\n';

const refusal = (run: () => void) => {
  try {
    run();
  } catch (error) {
    return error instanceof AppError ? error.kind : 'other';
  }
  return null;
};

describe('MirrorStore', () => {
  it('keeps the newest change per thing, hands the rest to the browser, and keeps what failed', () => {
    let n = 0;
    const store = workflowsStore(new DatabaseSync(':memory:'));
    // Its own ids, for a stable test
    Object.assign(store, { newId: () => `id${++n}` });
    store.queue({ kind: 'paused', id: 'w1', paused: true }, 1);
    store.queue({ kind: 'paused', id: 'w1', paused: false }, 2);
    store.queue({ kind: 'run', id: 'w1' }, 3);
    expect(store.pending().map(item => item.change)).toEqual([
      { kind: 'paused', id: 'w1', paused: false },
      { kind: 'run', id: 'w1' },
    ]);
    const reply = store.push({ mirror: workflows(workflow()), ack: [store.pending()[0].id], failed: [] }, 10);
    expect(reply.changes.map(item => item.change.kind)).toEqual(['run']);
    expect(store.mirror()?.receivedAt).toBe(10);
    store.push({ mirror: null, ack: [], failed: [{ id: reply.changes[0].id, message: 'It is already running.' }] }, 11);
    expect(store.read()).toMatchObject({ pending: [], failed: [{ at: 11, message: 'It is already running.' }] });
    // The picture stays as the last one sent
    expect(store.read().mirror?.workflows[0].name).toBe('Morning news');
  });

  it('keeps each feature in its own tables', () => {
    const db = new DatabaseSync(':memory:');
    workflowsStore(db).queue({ kind: 'run', id: 'w1' }, 1);
    expect(skillsStore(db).pending()).toEqual([]);
  });
});

describe('Workflow and skill changes from the app', () => {
  it('refuses a workflow the browser does not have, a draft, and a second run', () => {
    expect(refusal(() => checkWorkflowChange({ kind: 'run', id: 'w1' }, null))).toBe('not_found');
    expect(
      refusal(() => checkWorkflowChange({ kind: 'run', id: 'w1' }, workflows(workflow({ status: 'draft' })))),
    ).toBe('invalid');
    const running = workflow({
      runs: [
        {
          id: 'r1',
          status: 'waiting_user',
          trigger: { type: 'schedule', detail: '' },
          startedAt: 1,
          endedAt: null,
          error: null,
          costUsd: 0,
          tainted: false,
          steps: [],
        },
      ],
    });
    expect(refusal(() => checkWorkflowChange({ kind: 'run', id: 'w1' }, workflows(running)))).toBe('invalid');
    // Pausing one that is running is fine
    expect(refusal(() => checkWorkflowChange({ kind: 'paused', id: 'w1', paused: true }, workflows(running)))).toBe(
      null,
    );
  });

  it('edits only his own skill, on the copy he saw, with no hidden characters, after his second click', () => {
    const edit = { kind: 'edit', id: 'my-notes', markdown: MARKDOWN, base: 5 } as const;
    expect(refusal(() => checkSkillChange(edit, skills(skill()), true))).toBe(null);
    expect(refusal(() => checkSkillChange(edit, skills(skill()), false))).toBe('forbidden');
    expect(refusal(() => checkSkillChange({ ...edit, base: 4 }, skills(skill()), true))).toBe('invalid');
    expect(refusal(() => checkSkillChange(edit, skills(skill({ source: 'builtin' })), true))).toBe('forbidden');
    expect(refusal(() => checkSkillChange(edit, skills(skill({ source: 'imported', external: true })), true))).toBe(
      'forbidden',
    );
    const hidden = { ...edit, markdown: MARKDOWN.replace('short', 'sh\u200Bort') };
    expect(hasHiddenCharacters(hidden.markdown)).toBe(true);
    expect(refusal(() => checkSkillChange(hidden, skills(skill()), true))).toBe('invalid');
    expect(refusal(() => checkSkillChange(edit, null, true))).toBe('not_found');
    // Shown cut short: an edit made on it would cut the real one
    expect(refusal(() => checkSkillChange(edit, skills(skill({ truncated: true })), true))).toBe('forbidden');
  });

  it('turns a skill on, but never one someone else wrote that waits for its review', () => {
    const on = { kind: 'enabled', id: 'my-notes', enabled: true } as const;
    expect(refusal(() => checkSkillChange(on, skills(skill()), false))).toBe(null);
    const review = skill({ source: 'imported', external: true, awaitingReview: true, enabled: false });
    expect(refusal(() => checkSkillChange(on, skills(review), false))).toBe('forbidden');
    expect(refusal(() => checkSkillChange({ ...on, enabled: false }, skills(review), false))).toBe(null);
  });
});

describe('Workflows and Skills routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => {
    await test?.stop();
  });

  const desktop = (path: string, body: unknown = {}) =>
    test.api(path, { method: 'POST', origin: null, token: test.brain.desktopToken, body: JSON.stringify(body) });

  it('takes the browser’s pictures, shows them to the window, and hands his changes back', async () => {
    test = await startTestBrain();
    await test.pair();
    const empty = desktopWorkflowsReplySchema.parse(await (await desktop(DESKTOP_WORKFLOWS_ROUTES.read)).json());
    expect(empty).toMatchObject({ mirror: null, receivedAt: null, pending: [] });

    // The extension's routes are not the window's, and the other way round
    expect((await test.api(DESKTOP_WORKFLOWS_ROUTES.read, { method: 'POST' })).status).toBe(403);
    expect((await desktop(MIRROR_PUSH_ROUTES.workflows, { mirror: null })).status).not.toBe(200);

    const pushed = await test.api(MIRROR_PUSH_ROUTES.workflows, {
      method: 'POST',
      body: JSON.stringify({ mirror: workflows(workflow()) }),
    });
    expect(workflowsPushReplySchema.parse(await pushed.json()).changes).toEqual([]);
    expect((await desktop(DESKTOP_WORKFLOWS_ROUTES.change, { change: { kind: 'run', id: 'nope' } })).status).toBe(404);
    expect((await desktop(DESKTOP_WORKFLOWS_ROUTES.change, { change: { kind: 'run', id: 'w1' } })).status).toBe(200);
    const next = await test.api(MIRROR_PUSH_ROUTES.workflows, {
      method: 'POST',
      body: JSON.stringify({ mirror: null }),
    });
    const changes = workflowsPushReplySchema.parse(await next.json()).changes;
    expect(changes.map(item => item.change)).toEqual([{ kind: 'run', id: 'w1' }]);

    // Skills: an edit needs his second click
    await test.api(MIRROR_PUSH_ROUTES.skills, { method: 'POST', body: JSON.stringify({ mirror: skills(skill()) }) });
    const edit = { kind: 'edit', id: 'my-notes', markdown: MARKDOWN, base: 5 };
    expect((await desktop(DESKTOP_SKILLS_ROUTES.change, { change: edit })).status).toBe(403);
    expect((await desktop(DESKTOP_SKILLS_ROUTES.change, { change: edit, confirmed: true })).status).toBe(200);
    const read = desktopSkillsReplySchema.parse(await (await desktop(DESKTOP_SKILLS_ROUTES.read)).json());
    expect(read.mirror?.skills[0].id).toBe('my-notes');
    expect(read.pending.map(item => item.change.kind)).toEqual(['edit']);
    const taken = await test.api(MIRROR_PUSH_ROUTES.skills, {
      method: 'POST',
      body: JSON.stringify({ mirror: null, ack: [read.pending[0].id] }),
    });
    expect(skillsPushReplySchema.parse(await taken.json()).changes).toEqual([]);
  });
});
