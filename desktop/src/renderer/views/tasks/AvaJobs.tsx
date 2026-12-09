import { Repeat } from 'lucide-react';
import {
  DESKTOP_JOB_ROUTES,
  desktopJobReplySchema,
  desktopJobsReplySchema,
  FAILURE_LABEL,
  jobRunSchema,
  jobSchema,
} from '@protocol';
import type { Job } from '@protocol';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { BrowserLive } from '../../BrowserLive';
import { callView, Empty, useView } from '../ui';
import { useFocusRequest } from '../focus';
import { jobChip, nextLine, runLine, scheduleFrom, scheduleLine, sortJobs } from './jobs-text';
import type { JobWhen } from './jobs-text';

const commandReply = z.object({ ok: z.literal(true), job: jobSchema.nullable(), runs: z.array(jobRunSchema) });
type Command = 'start' | 'run' | 'stop' | 'retry' | 'pause' | 'resume' | 'delete';

const requestId = () => `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * "Ava is doing" on the Tasks page (docs/desktop-tasks-browser.md, part 2): the tasks Ava works on by herself, a form
 * to give her one, and each one's runs with what she did and found. A run that uses the browser shows the live card.
 */
export function AvaJobs({
  active,
  draft,
  onDraftUsed,
}: {
  active: boolean;
  // A task from his board he handed to Ava ("Ava, do this")
  draft: { title: string; notes: string; taskId: string } | null;
  onDraftUsed: () => void;
}) {
  const { loaded, reload } = useView(DESKTOP_JOB_ROUTES.list, desktopJobsReplySchema, { active, everyMs: 3000 });
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (draft) setAdding(true);
  }, [draft]);

  // A notification's click (views/focus.ts): the task opens, marked, its first action focused; or it is gone.
  // Answered from a read made after the click
  const { request, done } = useFocusRequest('tasks');
  const [marked, setMarked] = useState<{ id: string; act: boolean } | null>(null);
  const [gone, setGone] = useState(false);
  const before = useRef<unknown>(null);
  useEffect(() => {
    if (!request) return;
    before.current = loaded;
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.seq]);
  useEffect(() => {
    if (!request || loaded === before.current || loaded.state === 'loading') return;
    if (loaded.state === 'ok' && request.id) {
      const found = loaded.data.jobs.some(job => job.id === request.id);
      setOpenId(found ? request.id : null);
      setMarked(found ? { id: request.id, act: request.source === 'click' } : null);
      setGone(!found);
    }
    done();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, loaded]);

  const command = async (id: string, which: Command) => {
    setError(null);
    try {
      await callView(DESKTOP_JOB_ROUTES.command, { id, command: which }, commandReply);
      if (which === 'delete') setOpenId(null);
    } catch (failure) {
      setError((failure as Error).message);
    }
    reload();
  };

  if (loaded.state !== 'ok') {
    return loaded.state === 'error' ? <div className="note note-error note-wide">{loaded.message}</div> : null;
  }
  const jobs = sortJobs(loaded.data.jobs);
  const open = openId ? jobs.find(job => job.id === openId) : undefined;
  const now = Date.now();

  return (
    <section className="jobs" aria-label="Ava is doing">
      <header className="jobs-head">
        <h2>Ava is doing</h2>
        {!adding ? (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            New task for Ava
          </button>
        ) : null}
      </header>
      {!loaded.data.ready ? (
        <div className="note note-hold note-wide">
          Ava has no model yet, so nothing runs. Set one in Settings › Model.
        </div>
      ) : null}
      {error ? <div className="note note-error note-wide">{error}</div> : null}
      {gone && !open ? (
        <div className="note note-wide" role="status">
          That task is not here any more: it was deleted or finished long ago. Here is what Ava is doing now.
        </div>
      ) : null}
      {adding ? (
        <NewJob
          draft={draft}
          onDone={id => {
            setAdding(false);
            onDraftUsed();
            if (id) setOpenId(id);
            reload();
          }}
        />
      ) : null}
      {open ? (
        <JobDetail
          job={open}
          now={now}
          marked={marked?.id === open.id ? (marked.act ? 'act' : 'show') : null}
          onBack={() => {
            setOpenId(null);
            setMarked(null);
            setGone(false);
          }}
          onCommand={which => void command(open.id, which)}
        />
      ) : jobs.length === 0 ? (
        <Empty icon={Repeat} title="Ava is free" compact>
          Give her a task with the button above, or ask in the chat: “every weekday at 9, check my inbox for invoices”.
        </Empty>
      ) : (
        <ul className="work-list" aria-label="Ava’s tasks">
          {jobs.map(job => (
            <JobRow
              key={job.id}
              job={job}
              now={now}
              onOpen={() => setOpenId(job.id)}
              onCommand={which => void command(job.id, which)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Chip({ job }: { job: Job }) {
  const chip = jobChip(job);
  const className = {
    live: 'chip chip-live',
    hold: 'chip chip-hold',
    ok: 'chip chip-ok',
    error: 'chip chip-error',
    muted: 'chip chip-muted',
  }[chip.tone];
  return <span className={className}>{chip.label}</span>;
}

function JobRow({
  job,
  now,
  onOpen,
  onCommand,
}: {
  job: Job;
  now: number;
  onOpen: () => void;
  onCommand: (which: Command) => void;
}) {
  const meta = [scheduleLine(job.schedule), nextLine(job, now)].filter(Boolean).join(' · ');
  return (
    <li className="work-item">
      <button type="button" className="work-words job-open" onClick={onOpen} aria-label={`Open "${job.title}"`}>
        <span className="work-title">{job.title}</span>
        <span className="work-meta muted">{meta}</span>
        {job.note ? <span className="work-meta muted">{job.note}</span> : null}
      </button>
      <Chip job={job} />
      {job.status === 'proposed' ? (
        <button type="button" className="ghost" onClick={() => onCommand('start')}>
          Start
        </button>
      ) : job.status === 'running' ? (
        <button type="button" className="ghost" onClick={() => onCommand('stop')}>
          Stop
        </button>
      ) : job.status === 'failed' ? (
        <button type="button" className="ghost" onClick={() => onCommand('retry')}>
          Retry
        </button>
      ) : null}
    </li>
  );
}

function JobDetail({
  job,
  now,
  marked,
  onBack,
  onCommand,
}: {
  job: Job;
  now: number;
  // Opened from a notification ('act': its first action focused) or an ava:// link ('show': only marked)
  marked: 'act' | 'show' | null;
  onBack: () => void;
  onCommand: (which: Command) => void;
}) {
  const card = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!marked || !card.current) return;
    card.current.scrollIntoView({ block: 'center' });
    if (marked === 'act') card.current.querySelector<HTMLButtonElement>('.browser-live-actions button')?.focus();
  }, [marked, job.id]);
  const { loaded } = useView(DESKTOP_JOB_ROUTES.get, desktopJobReplySchema, {
    body: { id: job.id },
    everyMs: job.status === 'running' ? 2000 : 6000,
  });
  const runs = loaded.state === 'ok' ? loaded.data.runs : [];
  const repeating = job.schedule !== null && job.schedule.kind !== 'once';
  return (
    <div className={marked ? 'card job-detail job-marked' : 'card job-detail'} ref={card} data-job-id={job.id}>
      <button type="button" className="ghost" onClick={onBack}>
        ← All of Ava’s tasks
      </button>
      <h3>{job.title}</h3>
      <p className="muted">
        {scheduleLine(job.schedule)}
        {nextLine(job, now) ? ` · ${nextLine(job, now)}` : ''} · <Chip job={job} />
      </p>
      {job.instructions ? <p className="job-instructions">{job.instructions}</p> : null}
      {job.taskId && (job.schedule === null || job.schedule.kind === 'once') ? (
        <p className="muted">From your task list: ticked done when she finishes.</p>
      ) : null}
      {job.note ? <div className={job.status === 'failed' ? 'note note-error' : 'note'}>{job.note}</div> : null}
      {job.status === 'running' ? <BrowserLive chatId={job.conversation} working /> : null}
      <div className="browser-live-actions">
        {job.status === 'proposed' ? (
          <button type="button" className="primary" onClick={() => onCommand('start')}>
            Start
          </button>
        ) : null}
        {job.status === 'running' ? (
          <button type="button" className="ghost danger" onClick={() => onCommand('stop')}>
            Stop
          </button>
        ) : job.status !== 'proposed' && !job.paused ? (
          <button type="button" className="ghost" onClick={() => onCommand(job.status === 'failed' ? 'retry' : 'run')}>
            {job.status === 'failed' ? 'Retry' : 'Run now'}
          </button>
        ) : null}
        {repeating && job.status !== 'proposed' ? (
          <button type="button" className="ghost" onClick={() => onCommand(job.paused ? 'resume' : 'pause')}>
            {job.paused ? 'Resume schedule' : 'Pause schedule'}
          </button>
        ) : null}
        <button type="button" className="ghost danger" onClick={() => onCommand('delete')}>
          Delete
        </button>
      </div>
      <h4>Runs</h4>
      {runs.length === 0 ? (
        <p className="muted">No runs yet.</p>
      ) : (
        <ol className="job-runs">
          {runs.map(run => (
            <li key={run.id}>
              <div className="work-title">{runLine(run)}</div>
              {run.log.length ? (
                <ul className="job-log" aria-label="What Ava did">
                  {run.log.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {run.result ? <p className="job-result">{run.result}</p> : null}
              {run.error ? (
                <p className="note note-error">
                  {run.failure ? <span className="job-failure">{FAILURE_LABEL[run.failure]} · </span> : null}
                  {run.error}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const pad = (value: number) => String(value).padStart(2, '0');

function NewJob({
  draft,
  onDone,
}: {
  draft: { title: string; notes: string; taskId: string } | null;
  onDone: (id?: string) => void;
}) {
  const today = new Date();
  const [title, setTitle] = useState(draft?.title ?? '');
  const [instructions, setInstructions] = useState(draft?.notes ?? '');
  const [when, setWhen] = useState<JobWhen>('now');
  const [date, setDate] = useState(`${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`);
  const [time, setTime] = useState('09:00');
  const [day, setDay] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const schedule = scheduleFrom({ when, date, time, day }, Date.now());
    if (typeof schedule === 'string') {
      setError(schedule);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const reply = await callView(
        DESKTOP_JOB_ROUTES.create,
        // A repeating job never ticks his task: only a one-off one that finishes does
        {
          requestId: requestId(),
          title,
          instructions,
          schedule,
          ...(draft && (when === 'now' || when === 'once') ? { taskId: draft.taskId } : {}),
        },
        desktopJobReplySchema,
      );
      onDone(reply.job.id);
    } catch (failure) {
      setError((failure as Error).message);
      setSaving(false);
    }
  };

  return (
    <form
      className="card job-new"
      aria-label="New task for Ava"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}>
      <label>
        What should Ava do?
        <input value={title} maxLength={200} required onChange={event => setTitle(event.target.value)} />
      </label>
      <label>
        Details (optional)
        <textarea
          rows={3}
          value={instructions}
          maxLength={4000}
          placeholder="Where to look, what to find, what to tell you"
          onChange={event => setInstructions(event.target.value)}
        />
      </label>
      <label>
        When
        <select value={when} onChange={event => setWhen(event.target.value as JobWhen)}>
          <option value="now">Now</option>
          <option value="once">Once, at a time</option>
          <option value="daily">Every day</option>
          <option value="weekdays">Every weekday</option>
          <option value="weekly">Every week</option>
        </select>
      </label>
      {when === 'once' ? (
        <label>
          Day
          <input type="date" value={date} onChange={event => setDate(event.target.value)} />
        </label>
      ) : null}
      {when === 'weekly' ? (
        <label>
          On
          <select value={day} onChange={event => setDay(Number(event.target.value))}>
            {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((name, index) => (
              <option key={name} value={index}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {when !== 'now' ? (
        <label>
          Time
          <input type="time" value={time} onChange={event => setTime(event.target.value)} />
        </label>
      ) : null}
      <p className="muted">Ava works on her own. Anything that sends, posts or buys still waits for your click.</p>
      {draft && (when === 'now' || when === 'once') ? (
        <p className="muted">When she finishes, it is ticked done on your task list.</p>
      ) : null}
      {error ? <div className="note note-error">{error}</div> : null}
      <div className="browser-live-actions">
        <button type="submit" className="primary" disabled={saving || title.trim().length < 2}>
          {when === 'now' ? 'Start now' : 'Save'}
        </button>
        <button type="button" className="ghost" onClick={() => onDone()}>
          Cancel
        </button>
      </div>
    </form>
  );
}
