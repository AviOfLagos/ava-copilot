import { awaitingReview, revealInvisible } from '@extension/storage';
import type { JobRecord, RunRecord, RunStep, SkillRecord, WorkflowRecord } from '@extension/storage';
import {
  MIRROR_RUNS_MAX,
  MIRROR_SKILL_BODY_MAX,
  MIRROR_SKILLS_MAX,
  MIRROR_WORKFLOW_NODES_MAX,
  MIRROR_WORKFLOWS_MAX,
} from '@src/shared/lib/protocol/companion';
import type {
  MirrorRun,
  MirrorSkill,
  MirrorWorkflow,
  MirrorWorkflowNode,
  SkillsMirror,
  WorkflowsMirror,
} from '@src/shared/lib/protocol/companion';
import { parseSpec } from '../workflows/spec';

/**
 * The extension's workflows and skills in the Ava app (docs/desktop-port.md §3, wave 2): a picture of each for Ava
 * Brain, and the paired tick that sends it and makes his changes from the app. Plain code; the wiring (what is read,
 * how a change is made) is in workflows-wire.ts.
 */

const clip = (text: string | null | undefined, max: number) => (text ?? '').slice(0, max);
const clipOrNull = (text: string | null | undefined, max: number) => (text ? text.slice(0, max) : null);

// The field that says what a node does, by the first one it has
const DETAIL_FIELDS = [
  'cron',
  'event',
  'urlPattern',
  'url',
  'query',
  'task',
  'instructions',
  'command',
  'tool',
  'title',
  'text',
  'message',
] as const;

export function nodeDetail(node: Record<string, unknown>): string {
  for (const field of DETAIL_FIELDS) {
    const value = node[field];
    if (typeof value === 'string' && value.trim()) return clip(value.trim().replace(/\s+/g, ' '), 300);
  }
  return '';
}

export interface WorkflowsInputs {
  workflows: WorkflowRecord[];
  // The newest runs first, any workflow's
  runs: RunRecord[];
  steps: RunStep[];
  jobs: JobRecord[];
  now: number;
}

// Steps are sent only for the newest runs of each workflow (the detail shows the latest)
const RUNS_WITH_STEPS = 3;

function mirrorRun(run: RunRecord, steps: RunStep[] | null): MirrorRun {
  return {
    id: run.id,
    status: run.status,
    trigger: { type: clip(run.trigger.type, 40), detail: clip(run.trigger.detail, 200) },
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    error: clipOrNull(run.error?.message, 300),
    costUsd: Math.max(0, run.costUsd || 0),
    tainted: run.tainted,
    steps: (steps ?? [])
      .sort((a, b) => a.index - b.index)
      .slice(0, MIRROR_WORKFLOW_NODES_MAX)
      .map(step => ({
        nodeId: clip(step.nodeId, 40),
        status: step.status,
        approval: step.approval ?? null,
        error: clipOrNull(step.error?.message, 300),
      })),
  };
}

export function buildWorkflowsMirror(inputs: WorkflowsInputs): WorkflowsMirror {
  const stepsOf = new Map<string, RunStep[]>();
  for (const step of inputs.steps) stepsOf.set(step.runId, [...(stepsOf.get(step.runId) ?? []), step]);
  const workflows = [...inputs.workflows].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MIRROR_WORKFLOWS_MAX);
  return {
    workflows: workflows.map((workflow): MirrorWorkflow => {
      // A draft never created has only its draft's nodes
      const spec = parseSpec(workflow.spec) ?? parseSpec(workflow.draft?.spec);
      const nodes: MirrorWorkflowNode[] = (spec?.nodes ?? []).slice(0, MIRROR_WORKFLOW_NODES_MAX).map(node => ({
        id: clip(node.id, 40),
        type: clip(node.type, 40),
        label: clip(node.label, 80),
        detail: nodeDetail(node as unknown as Record<string, unknown>),
        timezone: node.type === 'trigger.schedule' ? clip(node.timezone, 64) : null,
      }));
      const runs = inputs.runs
        .filter(run => run.workflowId === workflow.id)
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, MIRROR_RUNS_MAX)
        .map((run, index) => mirrorRun(run, index < RUNS_WITH_STEPS ? (stepsOf.get(run.id) ?? []) : null));
      const job = inputs.jobs.find(item => item.key === `workflow:${workflow.id}`);
      return {
        id: workflow.id,
        name: clip(workflow.name, 80),
        description: clip(workflow.description, 500),
        status: workflow.status,
        version: Math.max(0, workflow.version),
        failuresInRow: Math.max(0, workflow.failuresInRow),
        lastRunAt: workflow.lastRunAt,
        lastRunStatus: workflow.lastRunStatus ?? null,
        hasDraft: Boolean(workflow.draft),
        nextRunAt: workflow.status === 'active' && job?.status === 'scheduled' ? job.runAt : null,
        nodes,
        runs,
        updatedAt: workflow.updatedAt,
      };
    }),
    updatedAt: inputs.now,
  };
}

// All skill bodies in one picture, together (Ava Brain takes a push of up to 3 MB)
export const MIRROR_SKILL_BODIES_BUDGET = 2_000_000;

/** Whether the picture of this skill cuts anything, so an edit made on it would cut the real one. */
export function skillClipped(skill: SkillRecord): boolean {
  return (
    skill.id.length > 100 ||
    skill.name.length > 100 ||
    skill.description.length > 500 ||
    skill.urls.length > 30 ||
    skill.urls.some(url => url.length > 300) ||
    skill.keywords.length > 50 ||
    skill.keywords.some(word => word.length > 100) ||
    skill.body.length > MIRROR_SKILL_BODY_MAX
  );
}

/** His own skills and the built-in ones, as the browser's Skills lists them. An installed one's hidden characters show. */
export function buildSkillsMirror(
  skills: SkillRecord[],
  now: number,
  bodies = MIRROR_SKILL_BODIES_BUDGET,
): SkillsMirror {
  let budget = bodies;
  return {
    skills: skills.slice(0, MIRROR_SKILLS_MAX).map((skill): MirrorSkill => {
      const external = skill.trust === 'external';
      const whole = external ? revealInvisible(skill.body) : skill.body;
      let body = whole.length > MIRROR_SKILL_BODY_MAX ? `${whole.slice(0, MIRROR_SKILL_BODY_MAX)}\n…` : whole;
      // Past the budget a skill is listed without its text
      const over = body.length > budget;
      if (over) body = '';
      budget -= body.length;
      return {
        id: clip(skill.id, 100),
        name: clip(skill.name, 100),
        description: clip(skill.description, 500),
        source: skill.source,
        enabled: skill.enabled,
        updatedAt: skill.updatedAt,
        urls: skill.urls.slice(0, 30).map(url => clip(url, 300)),
        keywords: skill.keywords.slice(0, 50).map(word => clip(word, 100)),
        body,
        external,
        awaitingReview: awaitingReview(skill),
        from: external ? clipOrNull(skill.origin?.url, 300) : null,
        references: skill.references?.length ?? 0,
        truncated: over || skillClipped(skill),
        versions: (skill.versions ?? []).slice(0, 10).map(version => ({
          at: version.at,
          why: version.why,
          name: clip(version.name, 100),
          description: clip(version.description, 500),
        })),
      };
    }),
    updatedAt: now,
  };
}

// ── The paired tick ──────────────────────────────────────────────────────────────────────────────

export interface MirrorSyncState {
  sentHash: string | null;
  sentAt: number;
  // Changes made here, and ones that could not be, to tell Ava Brain on the next push
  ack: string[];
  failed: { id: string; message: string }[];
}
export const DEFAULT_MIRROR_SYNC_STATE: MirrorSyncState = { sentHash: null, sentAt: 0, ack: [], failed: [] };

export const MIRROR_READ_MS = 10_000;
export const MIRROR_RESEND_MS = 60_000;
// With nothing to send or report, Ava Brain is asked for his changes at most this often
export const PULL_IDLE_MS = 5_000;

export interface MirrorSyncDeps<M extends { updatedAt: number }, C> {
  read: () => Promise<M>;
  push: (request: {
    mirror: M | null;
    ack: string[];
    failed: { id: string; message: string }[];
  }) => Promise<{ changes: { id: string; at: number; change: C }[] }>;
  // Makes his change the way the browser's own page would; throws a plain sentence when it cannot
  apply: (change: C, queuedAt: number, id: string) => Promise<void>;
  getState: () => Promise<MirrorSyncState>;
  setState: (state: MirrorSyncState) => Promise<void>;
  now: () => number;
}

const hashOf = (mirror: { updatedAt: number }) => JSON.stringify({ ...mirror, updatedAt: 0 });

/**
 * One feature's paired tick: sends the picture when it changed (or a minute passed), and makes his changes from the
 * app. One tick at a time, so a slow change is not made twice.
 */
export class MirrorSync<M extends { updatedAt: number }, C> {
  private readAt = 0;
  private dirty = true;
  private last: M | null = null;
  private running = false;
  private pulledAt = 0;

  constructor(private readonly deps: MirrorSyncDeps<M, C>) {}

  /** Something changed here: the next tick reads again. */
  touch(): void {
    this.dirty = true;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.once();
    } finally {
      this.running = false;
    }
  }

  private async once(): Promise<void> {
    const now = this.deps.now();
    const state = { ...DEFAULT_MIRROR_SYNC_STATE, ...(await this.deps.getState()) };
    if (this.dirty || !this.last || now - this.readAt >= MIRROR_READ_MS) {
      this.last = await this.deps.read();
      this.readAt = now;
      this.dirty = false;
    }
    const hash = hashOf(this.last);
    const send = hash !== state.sentHash || now - state.sentAt >= MIRROR_RESEND_MS;
    const report = state.ack.length > 0 || state.failed.length > 0;
    if (!send && !report && now - this.pulledAt < PULL_IDLE_MS) return;
    const request = { ack: state.ack, failed: state.failed };
    let reply: Awaited<ReturnType<MirrorSyncDeps<M, C>['push']>>;
    // A picture Ava Brain refuses (too big, or not as it expects) must not hold his changes back
    let refused: unknown = null;
    try {
      reply = await this.deps.push({ ...request, mirror: send ? this.last : null });
    } catch (error) {
      if (!send) throw error;
      reply = await this.deps.push({ ...request, mirror: null });
      refused = error;
    }
    this.pulledAt = now;
    // A refused picture is tried again after the resend window, not on every tick
    const next: MirrorSyncState = {
      sentHash: send ? hash : state.sentHash,
      sentAt: send ? now : state.sentAt,
      ack: [],
      failed: [],
    };
    for (const queued of reply.changes) {
      try {
        await this.deps.apply(queued.change, queued.at, queued.id);
        next.ack.push(queued.id);
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : 'The browser could not make it.';
        next.failed.push({ id: queued.id, message: message.slice(0, 300) });
      }
      this.dirty = true;
      // Said at once, so a change made here is not made again by a tick that stops before the end
      await this.deps.setState({ ...next, ack: [...next.ack], failed: [...next.failed] });
    }
    await this.deps.setState(next);
    if (refused) throw refused;
  }
}
