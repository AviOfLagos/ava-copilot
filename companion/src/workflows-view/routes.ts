import {
  DESKTOP_SKILLS_ROUTES,
  DESKTOP_WORKFLOWS_ROUTES,
  desktopSkillsChangeRequestSchema,
  desktopWorkflowsChangeRequestSchema,
  hasHiddenCharacters,
  MIRROR_PUSH_ROUTES,
  skillsChangeSchema,
  skillsMirrorSchema,
  skillsPushRequestSchema,
  workflowsChangeSchema,
  workflowsMirrorSchema,
  workflowsPushRequestSchema,
} from '@protocol';
import type { SkillsChange, SkillsMirror, WorkflowsChange, WorkflowsMirror } from '@protocol';
import type { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import { MirrorStore } from './mirror-store';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

const OPEN = new Set(['queued', 'running', 'waiting_user']);

export const workflowsStore = (db: DatabaseSync) =>
  new MirrorStore<WorkflowsMirror, WorkflowsChange>(
    db,
    'workflows',
    { mirror: workflowsMirrorSchema, change: workflowsChangeSchema },
    change => `${change.kind}:${change.id}`,
  );

export const skillsStore = (db: DatabaseSync) =>
  new MirrorStore<SkillsMirror, SkillsChange>(
    db,
    'skills',
    { mirror: skillsMirrorSchema, change: skillsChangeSchema },
    // Two new skills are two changes; anything else replaces his earlier change of the same kind to the same skill
    change =>
      change.kind === 'add'
        ? `add:${change.candidate.sha256}`
        : change.kind === 'merge'
          ? `merge:${change.id}:${change.candidate.sha256}`
          : `${change.kind}:${change.id}`,
  );

/** Checks his workflow change against the browser's last picture; throws a plain sentence when it cannot be made. */
export function checkWorkflowChange(change: WorkflowsChange, mirror: WorkflowsMirror | null): void {
  const workflow = mirror?.workflows.find(item => item.id === change.id);
  if (!workflow) fail('not_found', 'The browser has no such workflow. Open your browser so the list is current.');
  if (workflow.status === 'draft') {
    fail('invalid', `"${workflow.name}" is still a draft: click Create on it in the browser first. Drafts never run.`);
  }
  if (change.kind === 'run' && workflow.runs.some(run => OPEN.has(run.status))) {
    fail('invalid', `"${workflow.name}" is already running.`);
  }
}

/** Checks his skill change; an edit is only of a skill he wrote, made on the copy he saw, and with his second click. */
export function checkSkillChange(change: SkillsChange, mirror: SkillsMirror | null, confirmed: boolean): void {
  if (change.kind === 'add') {
    if (!confirmed) fail('forbidden', 'What you add becomes guidance Ava follows: confirm it with a second click.');
    return;
  }
  const skill = mirror?.skills.find(item => item.id === change.id);
  if (!skill) fail('not_found', 'The browser has no such skill. Open your browser so the list is current.');
  if (change.kind === 'enabled') {
    if (change.enabled && skill.awaitingReview) {
      fail(
        'forbidden',
        'Someone else wrote this skill: read it in the browser’s Skills and turn it on from its review.',
      );
    }
    return;
  }
  if (skill.source === 'builtin')
    fail('forbidden', 'A built-in skill is not edited here. Turn it off, or write your own.');
  if (change.kind === 'merge') {
    if (skill.truncated) fail('forbidden', 'This skill is too long to update here: add the new one as its own skill.');
    if (change.base !== skill.updatedAt) fail('invalid', 'This skill changed in the browser a moment ago. Look again.');
    if (!confirmed) fail('forbidden', 'What you save becomes guidance Ava follows: confirm it with a second click.');
    return;
  }
  if (change.kind === 'restore') {
    if (!skill.versions.some(version => version.at === change.at)) fail('not_found', 'That version is no longer here.');
    if (change.base !== skill.updatedAt) fail('invalid', 'This skill changed in the browser a moment ago. Look again.');
    if (!confirmed) fail('forbidden', 'Going back changes the guidance Ava follows: confirm it with a second click.');
    return;
  }
  if (skill.external) fail('forbidden', 'Someone else wrote this skill: edit it in the browser, where its review is.');
  if (skill.truncated) fail('forbidden', 'This skill is too long to edit here: edit it in the browser’s Skills.');
  if (change.base !== skill.updatedAt) fail('invalid', 'This skill changed in the browser a moment ago. Look again.');
  if (hasHiddenCharacters(change.markdown)) {
    fail('invalid', 'The text has characters a reader cannot see. Take them out and save again.');
  }
  if (!confirmed) fail('forbidden', 'What you save becomes guidance Ava follows: confirm it with a second click.');
}

/**
 * Workflows and Skills in the Ava app (docs/desktop-port.md §3, wave 2). The paired extension sends its picture of
 * each and takes his changes (auth 'api'); the window reads the picture and queues changes (auth 'desktop'). The
 * extension makes each change with its own code, so the same checks hold there.
 */
export function workflowsViewRoutes(deps: {
  workflows: MirrorStore<WorkflowsMirror, WorkflowsChange>;
  skills: MirrorStore<SkillsMirror, SkillsChange>;
  now: () => number;
}): Route[] {
  return [
    {
      method: 'POST',
      path: MIRROR_PUSH_ROUTES.workflows,
      name: 'workflows-view.push',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 2_000_000,
      async handler({ body }) {
        return json(deps.workflows.push(parse(workflowsPushRequestSchema, body), deps.now()));
      },
    },
    {
      method: 'POST',
      path: MIRROR_PUSH_ROUTES.skills,
      name: 'skills-view.push',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 3_000_000,
      async handler({ body }) {
        return json(deps.skills.push(parse(skillsPushRequestSchema, body), deps.now()));
      },
    },
    {
      method: 'POST',
      path: DESKTOP_WORKFLOWS_ROUTES.read,
      name: 'desktop.workflows',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json(deps.workflows.read());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_WORKFLOWS_ROUTES.change,
      name: 'desktop.workflows.change',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const { change } = parse(desktopWorkflowsChangeRequestSchema, body);
        checkWorkflowChange(change, deps.workflows.mirror()?.mirror ?? null);
        return json({ ok: true, id: deps.workflows.queue(change, deps.now()).id });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_SKILLS_ROUTES.read,
      name: 'desktop.skills',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json(deps.skills.read());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_SKILLS_ROUTES.change,
      name: 'desktop.skills.change',
      auth: 'desktop',
      rate: 'desktop',
      maxBodyBytes: 600_000,
      async handler({ body }) {
        const { change, confirmed } = parse(desktopSkillsChangeRequestSchema, body);
        checkSkillChange(change, deps.skills.mirror()?.mirror ?? null, confirmed);
        return json({ ok: true, id: deps.skills.queue(change, deps.now()).id });
      },
    },
  ];
}
