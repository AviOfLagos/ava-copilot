import { describe, expect, it } from 'vitest';
import { DESKTOP_SKILLS_ROUTES, DESKTOP_WORKFLOWS_ROUTES } from '@protocol';
import type { MirrorRun, MirrorSkill, MirrorWorkflow } from '@protocol';
import { isViewPath } from '../../main/brain';
import { listViews } from '../views/registry';
import '../views/register';
import {
  freshness,
  nodeLine,
  scheduleWords,
  sections,
  shownActive,
  startedBy,
  triggerSummary,
  waitingSteps,
  workflowLine,
} from '../views/workflows/workflows-text';
import { appliesTo, canEdit, markdownOf, ordered, shownEnabled } from '../views/skills/skills-text';
import { parseSkill } from '../../../../src/storage/lib/skills/parse';

// Made-up workflows and skills only: the repo is public
const node = (type: string, detail: string, extra: Partial<MirrorWorkflow['nodes'][number]> = {}) => ({
  id: type,
  type,
  label: type,
  detail,
  timezone: null,
  ...extra,
});
const run = (changes: Partial<MirrorRun> = {}): MirrorRun => ({
  id: 'r1',
  status: 'waiting_user',
  trigger: { type: 'manual', detail: 'desktop' },
  startedAt: 0,
  endedAt: null,
  error: null,
  costUsd: 0,
  tainted: false,
  steps: [{ nodeId: 'out.inbox', status: 'waiting_user', approval: 'pending', error: null }],
  ...changes,
});
const workflow = (changes: Partial<MirrorWorkflow> = {}): MirrorWorkflow => ({
  id: 'w1',
  name: 'Morning news',
  description: '',
  status: 'active',
  version: 1,
  failuresInRow: 0,
  lastRunAt: null,
  lastRunStatus: null,
  hasDraft: false,
  nextRunAt: null,
  nodes: [node('trigger.schedule', '30 7 * * *', { timezone: 'UTC' }), node('out.inbox', 'Today')],
  runs: [],
  updatedAt: 1,
  ...changes,
});
const skill = (changes: Partial<MirrorSkill> = {}): MirrorSkill => ({
  id: 'my-notes',
  name: 'my-notes',
  description: 'How I like notes kept',
  source: 'written',
  enabled: true,
  updatedAt: 5,
  urls: [],
  keywords: ['notes'],
  body: 'Keep them short.',
  external: false,
  awaitingReview: false,
  from: null,
  references: 0,
  truncated: false,
  versions: [],
  ...changes,
});

describe('Workflows and Skills views', () => {
  it('are on the rail, after Knowledge, and read their own routes', () => {
    const ids = listViews().map(view => view.id);
    expect(ids).toContain('workflows');
    expect(ids).toContain('skills');
    expect(ids.indexOf('workflows')).toBeGreaterThan(ids.indexOf('knowledge'));
    for (const path of [...Object.values(DESKTOP_WORKFLOWS_ROUTES), ...Object.values(DESKTOP_SKILLS_ROUTES)]) {
      expect(isViewPath(path)).toBe(true);
    }
  });

  it('says a schedule and a trigger in his words', () => {
    expect(scheduleWords('30 7 * * *')).toBe('Every day at 07:30');
    expect(scheduleWords('0 9 * * 1-5')).toBe('Weekdays at 09:00');
    expect(scheduleWords('0 9 * * 1,3')).toBe('Mon, Wed at 09:00');
    expect(scheduleWords('*/15 * * * *')).toBe('Every 15 minutes');
    expect(scheduleWords('5 * * * *')).toBe('Every hour at :05');
    expect(scheduleWords('0 9 1 * *')).toBe('Schedule 0 9 1 * *');
    expect(triggerSummary(workflow().nodes)).toBe('Every day at 07:30');
    expect(triggerSummary([node('trigger.event', 'meeting_ended'), node('trigger.tab', '*.example.com/*')])).toBe(
      'When a meeting ends · When *.example.com/* opens',
    );
    expect(triggerSummary([node('trigger.manual', '')])).toBe('By hand');
    expect(nodeLine(workflow().nodes[0])).toBe('Every day at 07:30 (UTC)');
  });

  it('lists ones to review first, and shows his change before the browser makes it', () => {
    const draft = workflow({ id: 'w2', name: 'A draft', status: 'draft', hasDraft: true });
    const changed = workflow({ id: 'w3', name: 'Changed', hasDraft: true });
    const { review, yours } = sections([workflow(), draft, changed]);
    expect(review.map(item => item.id)).toEqual(['w2', 'w3']);
    expect(yours.map(item => item.id)).toEqual(['w3', 'w1']);
    const pending = [{ id: 'q1', at: 1, change: { kind: 'paused' as const, id: 'w1', paused: true } }];
    expect(shownActive(workflow(), pending)).toBe(false);
    expect(shownActive(workflow(), [])).toBe(true);
    expect(workflowLine(workflow({ nextRunAt: 120_000, lastRunStatus: 'failed', lastRunAt: 0 }), 60_000)).toBe(
      'Every day at 07:30 · next in 1 min. · last: Failed 1 min. ago',
    );
  });

  it('names the step that waits for his click, and who started the run', () => {
    expect(waitingSteps(run(), workflow().nodes)).toEqual(['out.inbox']);
    expect(startedBy(run())).toBe('Run now in the app');
    expect(startedBy(run({ trigger: { type: 'schedule', detail: '' } }))).toBe('On schedule');
  });

  it('says when the browser has not sent anything, or not lately', () => {
    expect(freshness({ receivedAt: null }, 0, 'workflows')).toMatch(/workflows are kept by Ava in your browser/);
    expect(freshness({ receivedAt: 0 }, 60_000, 'skills')).toBeNull();
    expect(freshness({ receivedAt: 0 }, 10 * 60_000, 'skills')).toMatch(/10 minutes ago/);
  });

  it('lists his skills first, edits only his own, and starts an edit from the same Markdown', () => {
    const builtin = skill({ id: 'gmail', name: 'gmail', source: 'builtin', updatedAt: 0, keywords: [], urls: [] });
    const installed = skill({ id: 'theirs', source: 'imported', external: true, awaitingReview: true });
    const { yours, builtin: built } = ordered([builtin, skill(), installed]);
    expect(yours.map(item => item.id).sort()).toEqual(['my-notes', 'theirs']);
    expect(built.map(item => item.id)).toEqual(['gmail']);
    expect([canEdit(skill()), canEdit(builtin), canEdit(installed), canEdit(skill({ truncated: true }))]).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(appliesTo(skill())).toBe('Any page, when the task says: notes');
    expect(appliesTo(builtin)).toBe('When you call it');
    const parsed = parseSkill(markdownOf(skill()));
    expect(parsed).toMatchObject({ name: 'my-notes', body: 'Keep them short.', keywords: ['notes'] });
    const pending = [{ id: 'q1', at: 1, change: { kind: 'enabled' as const, id: 'my-notes', enabled: false } }];
    expect(shownEnabled(skill(), pending)).toBe(false);
  });
});
