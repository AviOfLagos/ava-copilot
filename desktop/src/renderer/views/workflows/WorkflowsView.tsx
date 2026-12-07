import { ArrowLeft } from 'lucide-react';
import { DESKTOP_WORKFLOWS_ROUTES, desktopWorkflowsReplySchema } from '@protocol';
import type { DesktopWorkflowsReply, MirrorRun, MirrorWorkflow, WorkflowsChange } from '@protocol';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { callView, Page, Row, Section, Status, Toggle, useView } from '../ui';
import '../inbox/work.css';
import './workflows.css';
import {
  durationWords,
  freshness,
  isOpen,
  nodeGroup,
  nodeLine,
  PENDING,
  recentFailure,
  relative,
  sections,
  shownActive,
  startedBy,
  STATE_WORDS,
  STATUS_WORDS,
  tone,
  waiting,
  waitingSteps,
  workflowLine,
} from './workflows-text';
import { Icon } from '../../icons';

const okSchema = z.object({ ok: z.literal(true) }).passthrough();
type Note = { tone: 'ok' | 'error'; text: string } | null;

/**
 * The extension's Workflows page in the app (docs/desktop-port.md §3, wave 2): the list, each one's steps and runs,
 * turning one on or off, and Run now. The browser's workflows come from the picture it sends Ava Brain; a change waits
 * there until the browser makes it. Drafting and changing a workflow, and answering a step that waits for his click,
 * stay in the browser, where its model, diagram and gate are.
 */
export function WorkflowsView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_WORKFLOWS_ROUTES.read, desktopWorkflowsReplySchema, {
    active,
    everyMs: 4000,
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);

  const change = async (next: WorkflowsChange, done: string) => {
    setNote(null);
    try {
      await callView(DESKTOP_WORKFLOWS_ROUTES.change, { change: next }, okSchema);
      setNote({ tone: 'ok', text: done });
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
    } finally {
      reload();
    }
  };

  return (
    <Page>
      <Status loaded={loaded}>
        {reply => {
          const now = Date.now();
          const stale = freshness(reply, now, 'workflows');
          const failure = recentFailure(reply, now);
          const notes = (
            <>
              {stale ? <div className="note note-browser note-wide">{stale}</div> : null}
              {failure ? (
                <div className="note note-error note-wide">The browser could not make a change: {failure}</div>
              ) : null}
              {note ? <div className={`note note-${note.tone} note-wide`}>{note.text}</div> : null}
            </>
          );
          const open = openId ? reply.mirror?.workflows.find(item => item.id === openId) : undefined;
          if (openId && open) {
            return (
              <WorkflowDetail
                workflow={open}
                reply={reply}
                now={now}
                notes={notes}
                onBack={() => {
                  setOpenId(null);
                  setNote(null);
                }}
                change={change}
              />
            );
          }
          return (
            <WorkflowList
              reply={reply}
              now={now}
              notes={notes}
              onOpen={id => {
                setOpenId(id);
                setNote(null);
              }}
            />
          );
        }}
      </Status>
    </Page>
  );
}

function WorkflowList({
  reply,
  now,
  notes,
  onOpen,
}: {
  reply: DesktopWorkflowsReply;
  now: number;
  notes: ReactNode;
  onOpen: (id: string) => void;
}) {
  const workflows = reply.mirror?.workflows ?? [];
  const { review, yours } = sections(workflows);
  const item = (workflow: MirrorWorkflow) => (
    <li key={workflow.id}>
      <button type="button" className="work-item" onClick={() => onOpen(workflow.id)}>
        <span className={`work-dot ${tone(workflow.runs[0]?.status ?? workflow.lastRunStatus)}`} aria-hidden />
        <span className="work-words">
          <span className="work-title">{workflow.name}</span>
          <span className="work-meta muted">{workflowLine(workflow, now)}</span>
        </span>
        {workflow.hasDraft && workflow.status !== 'draft' ? <span className="chip">Change to review</span> : null}
        <span className={workflow.status === 'active' ? 'chip chip-on' : 'chip'}>{STATE_WORDS[workflow.status]}</span>
        {waiting(reply.pending, workflow.id).length ? <span className="chip chip-muted">{PENDING}</span> : null}
      </button>
    </li>
  );
  return (
    <>
      <header className="work-head">
        <h1>Workflows</h1>
        <p className="muted">
          Routines that run on their own: on a schedule, when a meeting ends, or when you ask. Each shows how it is
          wired.
        </p>
      </header>
      {notes}
      {workflows.length === 0 ? (
        <div className="empty-line">
          <strong>No workflows yet</strong>
          <span className="muted">
            Ask in the browser’s chat and the copilot drafts one for you to check, as a diagram. Nothing runs until you
            click Create.
          </span>
        </div>
      ) : (
        <>
          {review.length ? (
            <section className="flow-group">
              <h2>Waiting for your review</h2>
              <p className="muted flow-hint">Create or apply these in the browser’s Workflows, where the diagram is.</p>
              <ul className="work-list" aria-label="Waiting for your review">
                {review.map(item)}
              </ul>
            </section>
          ) : null}
          {yours.length ? (
            <section className="flow-group">
              <h2>Your workflows</h2>
              <ul className="work-list" aria-label="Your workflows">
                {yours.map(item)}
              </ul>
            </section>
          ) : null}
        </>
      )}
      <p className="muted flow-hint">
        To make a new workflow or change one, open Workflows in the browser: drafting one uses the browser’s model and
        its diagram.
      </p>
    </>
  );
}

function WorkflowDetail({
  workflow,
  reply,
  now,
  notes,
  onBack,
  change,
}: {
  workflow: MirrorWorkflow;
  reply: DesktopWorkflowsReply;
  now: number;
  notes: ReactNode;
  onBack: () => void;
  change: (next: WorkflowsChange, done: string) => Promise<void>;
}) {
  const pending = waiting(reply.pending, workflow.id);
  const live = workflow.runs.find(isOpen);
  const runAsked = pending.some(item => item.kind === 'run');
  const isDraft = workflow.status === 'draft';
  const on = shownActive(workflow, reply.pending);
  return (
    <article className="work-detail flow-detail">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <h1>{workflow.name}</h1>
      <p className="muted">
        {STATE_WORDS[workflow.status]}
        {workflow.nextRunAt !== null && workflow.status === 'active'
          ? ` · next ${relative(workflow.nextRunAt, now)}`
          : ''}
        {workflow.failuresInRow > 0 ? ` · ${workflow.failuresInRow} failures in a row` : ''}
        {pending.length ? ` · ${PENDING}` : ''}
      </p>
      {workflow.description ? <p className="work-body">{workflow.description}</p> : null}
      {notes}
      {isDraft || workflow.hasDraft ? (
        <div className="note note-hold note-wide">
          {isDraft ? 'Draft: check it, then create it' : 'A change waits for you'} — in the browser’s Workflows, where
          you see it as a diagram. Drafts never run.
        </div>
      ) : null}

      {!isDraft ? (
        <Section title="Runs on its own">
          <Row
            label={on ? 'On' : 'Paused'}
            hint={
              on
                ? 'It runs on its schedule or trigger. Anything it would send, post or change waits for your click.'
                : 'It does not run until you turn it on again. You can still run it now.'
            }>
            <Toggle
              label={on ? 'Pause' : 'Resume'}
              checked={on}
              onChange={next =>
                void change(
                  { kind: 'paused', id: workflow.id, paused: !next },
                  next ? 'Turned on: the browser makes it.' : 'Paused: the browser makes it.',
                )
              }
            />
          </Row>
          <Row
            label="Run now"
            hint={
              live
                ? `${STATUS_WORDS[live.status]} since ${relative(live.startedAt, now)}.`
                : 'It runs in the browser. Each step that acts for you waits for your click in the browser’s Inbox.'
            }>
            <button
              type="button"
              className="primary"
              disabled={Boolean(live) || runAsked}
              onClick={() => void change({ kind: 'run', id: workflow.id }, 'Asked: the browser starts it.')}>
              {runAsked ? PENDING : 'Run now'}
            </button>
          </Row>
        </Section>
      ) : null}

      <Section title="Steps">
        {workflow.nodes.length === 0 ? (
          <p className="muted">The browser has not sent its steps.</p>
        ) : (
          <ol className="flow-nodes">
            {workflow.nodes.map(node => (
              <li key={node.id} className="flow-node">
                <span className="chip chip-muted">{nodeGroup(node.type)}</span>
                <span className="work-words">
                  <span className="work-title">{node.label}</span>
                  {nodeLine(node) ? <span className="work-meta muted">{nodeLine(node)}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section title="Runs">
        {workflow.runs.length === 0 ? (
          <p className="muted">It has not run yet.</p>
        ) : (
          <ul className="flow-nodes" aria-label="Runs">
            {workflow.runs.map(run => (
              <RunLine key={run.id} run={run} workflow={workflow} now={now} />
            ))}
          </ul>
        )}
      </Section>
    </article>
  );
}

function RunLine({ run, workflow, now }: { run: MirrorRun; workflow: MirrorWorkflow; now: number }) {
  const waitingFor = waitingSteps(run, workflow.nodes);
  const meta = [startedBy(run), relative(run.startedAt, now), durationWords(run)].filter(Boolean).join(' · ');
  return (
    <li className="flow-run">
      <span className={`work-dot ${tone(run.status)}`} aria-hidden />
      <span className="work-words">
        <span className="work-title">{STATUS_WORDS[run.status]}</span>
        <span className="work-meta muted">
          {meta}
          {run.costUsd > 0 ? ` · $${run.costUsd.toFixed(run.costUsd < 0.01 ? 4 : 2)}` : ''}
        </span>
        {run.error ? <span className="work-meta flow-error">{run.error}</span> : null}
        {waitingFor.length ? (
          <span className="note note-hold flow-wait">
            “{waitingFor.join('”, “')}” waits for your click. Allow or Decline it in the browser’s Inbox, where Ava
            checks what it would do.
            {run.tainted ? ' This run read content from outside; check what it is about to do.' : ''}
          </span>
        ) : null}
      </span>
    </li>
  );
}
