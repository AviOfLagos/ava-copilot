import { db, parseSkill, skillId, skillStore, stripInvisible } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { RUN_REQUEST_FRESH_MS } from '@src/shared/lib/protocol/companion';
import type { SkillsChange, SkillsMirror, WorkflowsChange, WorkflowsMirror } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { workflowService } from '../workflows/instance';
import { DESKTOP_RUN_TRIGGER } from '../workflows/service';
import { buildSkillsMirror, buildWorkflowsMirror, DEFAULT_MIRROR_SYNC_STATE, MirrorSync } from './workflows-sync';
import type { MirrorSyncState } from './workflows-sync';

// What was last sent to Ava Brain, and his changes to tell it of (desktop-port, workflows and skills)
const workflowsState = createStorage<MirrorSyncState>('desktop-workflows-sync', DEFAULT_MIRROR_SYNC_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});
const skillsState = createStorage<MirrorSyncState>('desktop-skills-sync', DEFAULT_MIRROR_SYNC_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

// The newest runs read for the picture (the list shows the last ten of each workflow)
const RUNS_READ = 1500;

/**
 * His workflow change from the app, made by the workflow service as the browser's own page does. "Run now" starts an
 * unattended run: its steps that act for him wait for his click in the Inbox, and none is let through by a saved rule
 * (see DESKTOP_RUN_TRIGGER in ../workflows/service).
 */
export async function applyWorkflowChange(change: WorkflowsChange, queuedAt: number, now = Date.now()): Promise<void> {
  const workflow = await db.workflows.get(change.id);
  if (!workflow) throw new Error('This workflow is no longer in the browser.');
  if (change.kind === 'paused') {
    // Made already (a tick that stopped before it said so)
    if (workflow.status === (change.paused ? 'paused' : 'active')) return;
    await workflowService.setPaused(change.id, change.paused);
    return;
  }
  if (now - queuedAt > RUN_REQUEST_FRESH_MS) {
    throw new Error(`"${workflow.name}" did not run: the browser was closed when you asked. Click Run now again.`);
  }
  await workflowService.start(change.id, { trigger: { ...DESKTOP_RUN_TRIGGER }, attended: false });
}

/**
 * His skill change from the app, made through the skill store as the browser's Skills settings do. An edit is only of
 * a skill he wrote himself, made on the copy he saw, and with no characters a reader cannot see.
 */
export async function applySkillChange(change: SkillsChange): Promise<void> {
  if (change.kind === 'enabled') {
    const skill = (await skillStore.all()).find(item => item.id === change.id);
    if (!skill) throw new Error('This skill is no longer in the browser.');
    if (skill.enabled === change.enabled) return;
    await skillStore.setEnabled(change.id, change.enabled);
    return;
  }
  const current = await skillStore.get(change.id);
  if (!current || current.source === 'builtin') throw new Error('Only a skill you wrote is edited from the app.');
  if (current.trust === 'external') throw new Error('Someone else wrote this skill: edit it in the browser.');
  if (stripInvisible(change.markdown) !== change.markdown) {
    throw new Error('The text has characters a reader cannot see. Take them out and save again.');
  }
  const parsed = parseSkill(change.markdown);
  if (current.updatedAt !== change.base) {
    // Made already (a tick that stopped before it said so), or changed in the browser since he looked
    if (current.name === parsed.name && current.body === parsed.body && current.description === parsed.description) {
      return;
    }
    throw new Error(`"${current.name}" changed in the browser before your edit arrived. Look again and redo it.`);
  }
  const nextId = skillId(parsed.name);
  if (nextId !== current.id && (await skillStore.all()).some(item => item.id === nextId)) {
    throw new Error(`Another skill is called "${parsed.name}". Choose another name.`);
  }
  const saved = await skillStore.save(change.markdown, current.source, '', { editOf: current.id });
  // A renamed skill replaces the old one, as in the browser's Skills settings
  if (saved.id !== current.id) await skillStore.remove(current.id);
}

export const workflowsViewSync = new MirrorSync<WorkflowsMirror, WorkflowsChange>({
  read: async () => {
    const [workflows, runs, jobs] = await Promise.all([
      db.workflows.toArray(),
      db.runs.orderBy('startedAt').reverse().limit(RUNS_READ).toArray(),
      db.jobs.where('kind').equals('workflow').toArray(),
    ]);
    const ofWorkflows = runs.filter(run => run.kind === 'workflow');
    // Steps only of each workflow's newest runs
    const newest = new Map<string, string[]>();
    for (const run of ofWorkflows) {
      const ids = newest.get(run.workflowId ?? '') ?? [];
      if (ids.length < 3) newest.set(run.workflowId ?? '', [...ids, run.id]);
    }
    const steps = await db.runSteps
      .where('runId')
      .anyOf([...newest.values()].flat())
      .toArray();
    return buildWorkflowsMirror({ workflows, runs: ofWorkflows, steps, jobs, now: Date.now() });
  },
  push: request => companionClient.workflowsViewPush(request),
  apply: (change, queuedAt) => applyWorkflowChange(change, queuedAt),
  getState: async () => ({ ...DEFAULT_MIRROR_SYNC_STATE, ...(await workflowsState.get()) }),
  setState: state => workflowsState.set(state),
  now: Date.now,
});

export const skillsViewSync = new MirrorSync<SkillsMirror, SkillsChange>({
  read: async () => buildSkillsMirror(await skillStore.all(), Date.now()),
  push: request => companionClient.skillsViewPush(request),
  apply: change => applySkillChange(change),
  getState: async () => ({ ...DEFAULT_MIRROR_SYNC_STATE, ...(await skillsState.get()) }),
  setState: state => skillsState.set(state),
  now: Date.now,
});
