import type { DesktopWorkspacesReply, MirrorAudience, MirrorWorkspace, WorkspacesChange } from '@protocol';
import { useState } from 'react';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status, Toggle } from '../ui';
import { useWorkspaces, WaitingChip } from '../workspaces/data';
import { waiting as isWaiting } from '../workspaces/workspaces-text';
import {
  actionLine,
  AUDIENCE_HINT,
  ENABLE_WORDS,
  FREE_FIRE_WORDS,
  insightLines,
  listText,
  logLine,
  paceLine,
  parseList,
  replyProblem,
  stoppedLine,
} from './audience-text';
import './audience.css';

type Change = ReturnType<typeof useWorkspaces>['change'];
type Platform = MirrorAudience['platforms'][number];

const PROFILE_FIELDS: { key: keyof MirrorAudience['profile']; label: string; hint: string }[] = [
  { key: 'roles', label: 'Roles', hint: 'Job titles to look for' },
  { key: 'orgs', label: 'Organisations', hint: 'Companies, accelerators, communities' },
  { key: 'signals', label: 'Signals', hint: 'Words in a bio that make a fit more likely' },
  { key: 'exclude', label: 'Not these', hint: 'Words that rule someone out' },
  { key: 'searches', label: 'Searches', hint: 'What Ava searches for on X' },
];

/**
 * The audience builder for each workspace (docs/audience-builder.md). The browser owns it: this pane shows the
 * picture it sent through Ava Brain and sends his changes back. Switching it on, and free fire, need his second click.
 */
export function AudienceView({ active }: ViewProps) {
  const { loaded, change, notes } = useWorkspaces(active);
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Page>
      <header className="ws-head">
        <h1>Audience</h1>
        <p className="muted">{AUDIENCE_HINT}</p>
      </header>
      <Status
        loaded={loaded}
        empty={reply =>
          reply.mirror && !reply.mirror.workspaces.length ? 'Make a workspace first; each has its own audience.' : null
        }>
        {reply => {
          const workspaces = reply.mirror?.workspaces ?? [];
          const id =
            chosen && workspaces.some(item => item.id === chosen)
              ? chosen
              : (workspaces.find(item => audienceOf(reply, item.id)?.enabled)?.id ??
                workspaces.find(item => item.isDefault)?.id ??
                workspaces[0]?.id);
          const workspace = workspaces.find(item => item.id === id) ?? null;
          const audience = workspace ? audienceOf(reply, workspace.id) : null;
          return (
            <>
              {notes(reply)}
              {workspaces.length > 1 ? (
                <label className="ws-pick">
                  Workspace
                  <select value={id ?? ''} onChange={event => setChosen(event.target.value)}>
                    {workspaces.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {audienceOf(reply, item.id)?.enabled ? ' (on)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {workspace && !reply.mirror?.audience ? (
                <p className="note note-browser">Update Ava Copilot in your browser to use the audience builder.</p>
              ) : null}
              {workspace ? (
                <Audience
                  key={workspace.id}
                  workspace={workspace}
                  audience={audience ?? blank(workspace.id)}
                  reply={reply}
                  change={change}
                />
              ) : null}
            </>
          );
        }}
      </Status>
    </Page>
  );
}

const audienceOf = (reply: DesktopWorkspacesReply, id: string) =>
  reply.mirror?.audience?.find(item => item.workspaceId === id) ?? null;

/** What a workspace that never had the builder shows: off, Confirm, X. */
function blank(workspaceId: string): MirrorAudience {
  return {
    workspaceId,
    enabled: false,
    description: '',
    profile: { roles: [], orgs: [], signals: [], exclude: [], searches: [] },
    platforms: ['x'],
    rules: [],
    freeFire: false,
    freeFireAllowed: false,
    caps: { followsPerHour: 3, followsPerDay: 20, likesPerDay: 30, repliesPerDay: 8, readsPerDay: 40 },
    hours: { start: 9, end: 18, days: [1, 2, 3, 4, 5] },
    stopped: null,
    running: null,
    style: { line: 'Still learning.', approved: 0, learned: false },
    waiting: [],
    approvedCount: 0,
    queued: 0,
    doNotEngage: [],
    log: [],
    insight: {
      reached: 0,
      follows: 0,
      likes: 0,
      replies: 0,
      followBacks: null,
      checked: 0,
      mutualsThisWeek: null,
      mutualsLastWeek: null,
      topics: [],
    },
  };
}

function Audience({
  workspace,
  audience,
  reply,
  change,
}: {
  workspace: MirrorWorkspace;
  audience: MirrorAudience;
  reply: DesktopWorkspacesReply;
  change: Change;
}) {
  const id = workspace.id;
  const pending = isWaiting(
    reply,
    item => item.kind.startsWith('audience-') && 'workspaceId' in item && item.workspaceId === id,
  );
  const send = (next: WorkspacesChange, confirm?: string, done?: string) => change(next, confirm, done);
  const empty = !audience.profile.roles.length && !audience.profile.orgs.length && !audience.profile.signals.length;
  return (
    <>
      <div className="ws-actions">
        {pending ? <WaitingChip /> : null}
        {audience.running ? <span className="chip">Now: {audience.running}</span> : null}
      </div>

      {audience.stopped ? (
        <div className="note note-error aud-stopped" role="alert">
          <span>{stoppedLine(audience.stopped)}</span>
          <button
            type="button"
            className="primary"
            onClick={() =>
              void send(
                { kind: 'audience-start', workspaceId: id },
                undefined,
                'Starting again: the browser picks it up.',
              )
            }>
            Start again
          </button>
        </div>
      ) : null}

      <Section title={workspace.name}>
        <Row label="Audience builder" hint={audience.enabled ? paceLine(audience) : 'Off. Nothing is read or done.'}>
          <Toggle
            label="Audience builder on"
            checked={audience.enabled}
            disabled={pending || (!audience.enabled && empty)}
            onChange={on =>
              void send({ kind: 'audience-settings', workspaceId: id, enabled: on }, on ? ENABLE_WORDS : undefined)
            }
          />
        </Row>
        {audience.enabled && !audience.stopped ? (
          <Row label="Stop now" hint="Stops the step running now and everything after it, until you start again.">
            <button
              type="button"
              className="ghost"
              onClick={() => void send({ kind: 'audience-stop', workspaceId: id })}>
              Stop
            </button>
          </Row>
        ) : null}
      </Section>

      {/* Keyed on the saved values: when the browser writes a new profile (Make the profile), the form shows it */}
      <Target
        key={`${id}:${JSON.stringify([audience.description, audience.profile])}`}
        audience={audience}
        id={id}
        send={send}
        disabled={pending}
      />
      <Waiting audience={audience} id={id} send={send} />
      <Platforms audience={audience} id={id} send={send} disabled={pending} />
      <Pace
        key={`${id}:${JSON.stringify([audience.caps, audience.hours])}`}
        audience={audience}
        id={id}
        send={send}
        disabled={pending}
      />
      <Insight audience={audience} />
      <Style audience={audience} id={id} send={send} />
      <People audience={audience} id={id} send={send} />
      <Log audience={audience} />
    </>
  );
}

type Send = (next: WorkspacesChange, confirm?: string, done?: string) => Promise<boolean>;

function Target({
  audience,
  id,
  send,
  disabled,
}: {
  audience: MirrorAudience;
  id: string;
  send: Send;
  disabled: boolean;
}) {
  const [words, setWords] = useState(audience.description);
  const [lists, setLists] = useState(() =>
    Object.fromEntries(PROFILE_FIELDS.map(field => [field.key, listText(audience.profile[field.key])])),
  );
  const profile = Object.fromEntries(
    PROFILE_FIELDS.map(field => [field.key, parseList(lists[field.key] ?? '')]),
  ) as MirrorAudience['profile'];
  return (
    <Section title="Who to reach" hint="Say it in plain words; Ava makes the profile below, and you can change it.">
      <label className="aud-field">
        <span className="row-label">Description</span>
        <textarea
          rows={3}
          value={words}
          maxLength={2000}
          placeholder="Founders, PMs, TPMs and recruiters at YC companies and Wellfound startups"
          onChange={event => setWords(event.target.value)}
        />
      </label>
      <div className="ws-actions">
        <button
          type="button"
          className="primary"
          disabled={disabled || !words.trim()}
          onClick={() =>
            void send(
              { kind: 'audience-profile', workspaceId: id, description: words.trim() },
              undefined,
              'Ava is reading it into a profile.',
            )
          }>
          Make the profile
        </button>
      </div>
      {PROFILE_FIELDS.map(field => (
        <label key={field.key} className="aud-field">
          <span className="row-label">{field.label}</span>
          <span className="row-hint">{field.hint}</span>
          <input
            value={lists[field.key] ?? ''}
            onChange={event => setLists({ ...lists, [field.key]: event.target.value })}
            aria-label={field.label}
          />
        </label>
      ))}
      <div className="ws-actions">
        <button
          type="button"
          className="ghost"
          disabled={disabled}
          onClick={() => void send({ kind: 'audience-settings', workspaceId: id, profile })}>
          Save the profile
        </button>
      </div>
    </Section>
  );
}

function Waiting({ audience, id, send }: { audience: MirrorAudience; id: string; send: Send }) {
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const items = audience.waiting.filter(item => item.kind !== 'open');
  const handOffs = audience.waiting.filter(item => item.kind === 'open');
  if (!audience.waiting.length) {
    return (
      <Section title="Waiting for you">
        <p className="muted">
          Nothing waits for you.
          {audience.approvedCount ? ` ${audience.approvedCount} approved actions run at pace.` : ''}
        </p>
      </Section>
    );
  }
  const isTicked = (item: MirrorAudience['waiting'][number]) => ticked[item.id] ?? item.preTicked;
  const textOf = (item: MirrorAudience['waiting'][number]) => texts[item.id] ?? item.text;
  const problems = items
    .filter(item => item.kind === 'reply' && isTicked(item))
    .map(item => replyProblem(textOf(item)))
    .filter(Boolean);
  const answer = () => {
    const approve = items
      .filter(isTicked)
      .map(item => (item.kind === 'reply' ? { id: item.id, text: textOf(item).trim() } : { id: item.id }));
    const skip = items.filter(item => !isTicked(item)).map(item => item.id);
    void send(
      { kind: 'audience-answer', workspaceId: id, approve, skip },
      undefined,
      `${approve.length} approved, ${skip.length} skipped.`,
    );
  };
  return (
    <Section
      title="Waiting for you"
      hint="Ticked ones run at pace once you approve; the rest are skipped and never planned again.">
      {items.length ? (
        <ul className="aud-plan">
          {items.map(item => (
            <li key={item.id} className="aud-item">
              <label className="aud-tick">
                <input
                  type="checkbox"
                  checked={isTicked(item)}
                  onChange={event => setTicked({ ...ticked, [item.id]: event.target.checked })}
                />
                <span>{actionLine(item)}</span>
              </label>
              {item.reasons.length ? <span className="row-hint">Fits: {item.reasons.join(', ')}</span> : null}
              {item.postText ? (
                <blockquote className="aud-post" title="What the platform showed">
                  {item.postText}
                </blockquote>
              ) : null}
              {item.kind === 'reply' ? (
                <>
                  <textarea
                    rows={2}
                    maxLength={300}
                    aria-label={`Reply to @${item.handle}`}
                    value={textOf(item)}
                    onChange={event => setTexts({ ...texts, [item.id]: event.target.value })}
                  />
                  {isTicked(item) && replyProblem(textOf(item)) ? (
                    <span className="aud-problem">{replyProblem(textOf(item))}</span>
                  ) : null}
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {items.length ? (
        <div className="ws-actions">
          <button type="button" className="primary aud-approve" disabled={problems.length > 0} onClick={answer}>
            Approve ticked
          </button>
        </div>
      ) : null}
      {handOffs.length ? (
        <>
          <p className="row-hint">On LinkedIn you click yourself: Ava opens the page in your browser.</p>
          <ul className="aud-plan">
            {handOffs.map(item => (
              <li key={item.id} className="aud-item aud-handoff">
                <span>{actionLine(item)}</span>
                <span className="ws-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() =>
                      void send(
                        { kind: 'audience-handoff', workspaceId: id, actionId: item.id, step: 'open' },
                        undefined,
                        'Opening it in your browser.',
                      )
                    }>
                    Open
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() =>
                      void send({ kind: 'audience-handoff', workspaceId: id, actionId: item.id, step: 'done' })
                    }>
                    Done
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() =>
                      void send({ kind: 'audience-handoff', workspaceId: id, actionId: item.id, step: 'skip' })
                    }>
                    Skip
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Section>
  );
}

function Platforms({
  audience,
  id,
  send,
  disabled,
}: {
  audience: MirrorAudience;
  id: string;
  send: Send;
  disabled: boolean;
}) {
  const toggle = (platform: Platform, on: boolean) => {
    const platforms = on
      ? [...new Set([...audience.platforms, platform])]
      : audience.platforms.filter(item => item !== platform);
    void send({ kind: 'audience-settings', workspaceId: id, platforms });
  };
  return (
    <Section title="Where, and what Ava may do there" hint="Each platform's own rules decide this; Ava keeps to them.">
      {audience.rules.map(rule => (
        <Row
          key={rule.platform}
          label={rule.name}
          hint={
            <>
              {rule.rule}{' '}
              <a href={rule.source} target="_blank" rel="noreferrer">
                Their rules
              </a>
            </>
          }>
          <Toggle
            label={`Use ${rule.name}`}
            checked={audience.platforms.includes(rule.platform)}
            disabled={disabled}
            onChange={on => toggle(rule.platform, on)}
          />
        </Row>
      ))}
      <Row
        label="Free fire"
        hint={
          audience.freeFireAllowed
            ? 'Follows, likes and replies go without asking, within the caps and hours. One click turns it off.'
            : 'Locked: the rules of the platforms you picked need your tick for every action.'
        }>
        <Toggle
          label="Free fire"
          checked={audience.freeFire}
          disabled={disabled || (!audience.freeFire && !audience.freeFireAllowed)}
          onChange={on =>
            void send({ kind: 'audience-settings', workspaceId: id, freeFire: on }, on ? FREE_FIRE_WORDS : undefined)
          }
        />
      </Row>
    </Section>
  );
}

function Pace({
  audience,
  id,
  send,
  disabled,
}: {
  audience: MirrorAudience;
  id: string;
  send: Send;
  disabled: boolean;
}) {
  const [caps, setCaps] = useState(audience.caps);
  const [hours, setHours] = useState(audience.hours);
  const number = (key: keyof MirrorAudience['caps'], label: string, max: number) => (
    <label className="aud-num">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        max={max}
        value={caps[key]}
        onChange={event =>
          setCaps({ ...caps, [key]: Math.max(0, Math.min(max, Math.floor(Number(event.target.value) || 0))) })
        }
      />
    </label>
  );
  const hour = (key: 'start' | 'end', label: string) => (
    <label className="aud-num">
      <span>{label}</span>
      <input
        type="number"
        min={0}
        max={23}
        value={hours[key]}
        onChange={event =>
          setHours({ ...hours, [key]: Math.max(0, Math.min(23, Math.floor(Number(event.target.value) || 0))) })
        }
      />
    </label>
  );
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return (
    <Section title="Pace" hint="A person's pace: these are the most it does, never a target.">
      <div className="aud-nums">
        {number('followsPerHour', 'Follows an hour', 3)}
        {number('followsPerDay', 'Follows a day', 40)}
        {number('likesPerDay', 'Likes a day', 60)}
        {number('repliesPerDay', 'Replies a day', 20)}
        {number('readsPerDay', 'Pages read a day', 80)}
        {hour('start', 'From (hour)')}
        {hour('end', 'Until (hour)')}
      </div>
      <div className="aud-days" role="group" aria-label="Active days">
        {days.map((day, index) => (
          <label key={day}>
            <input
              type="checkbox"
              checked={hours.days.includes(index)}
              onChange={event =>
                setHours({
                  ...hours,
                  days: event.target.checked
                    ? [...hours.days, index].sort()
                    : hours.days.filter(item => item !== index),
                })
              }
            />
            {day}
          </label>
        ))}
      </div>
      <div className="ws-actions">
        <button
          type="button"
          className="ghost"
          disabled={disabled}
          onClick={() => void send({ kind: 'audience-settings', workspaceId: id, caps, hours })}>
          Save the pace
        </button>
      </div>
    </Section>
  );
}

function Insight({ audience }: { audience: MirrorAudience }) {
  return (
    <Section
      title="Insight"
      hint="What the circle writes about turns into ideas for your own posts; nothing is posted for you.">
      {insightLines(audience.insight).map(line => (
        <Row key={line.label} label={line.label} hint={line.value} />
      ))}
      <Row label="In the queue" hint={`${audience.queued} people found and not engaged yet`} />
      {audience.insight.topics.length ? (
        <ul className="aud-topics">
          {audience.insight.topics.map(topic => (
            <li key={topic.topic}>{topic.idea}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">Topics show once Ava has read a few people's posts.</p>
      )}
    </Section>
  );
}

function Style({ audience, id, send }: { audience: MirrorAudience; id: string; send: Send }) {
  return (
    <Section
      title="Reply style Ava learned"
      hint="From the replies you approved, edited or turned down. A draft that fits it comes pre-ticked; it still waits for you.">
      <Row label={audience.style.learned ? 'Learned' : 'Learning'} hint={audience.style.line}>
        <button
          type="button"
          className="ghost"
          disabled={!audience.style.approved}
          onClick={() =>
            void send(
              { kind: 'audience-style-reset', workspaceId: id },
              undefined,
              'Reset: Ava learns your style again.',
            )
          }>
          Reset
        </button>
      </Row>
    </Section>
  );
}

function People({ audience, id, send }: { audience: MirrorAudience; id: string; send: Send }) {
  const [urls, setUrls] = useState('');
  const [blocked, setBlocked] = useState('');
  const [platform, setPlatform] = useState<Platform>('x');
  return (
    <Section title="People" hint="Add people you want to reach, and anyone Ava must never engage.">
      <label className="aud-field">
        <span className="row-label">Add people (profile addresses, one a line)</span>
        <textarea
          rows={2}
          value={urls}
          onChange={event => setUrls(event.target.value)}
          placeholder="https://x.com/name"
        />
      </label>
      <div className="ws-actions">
        <button
          type="button"
          className="ghost"
          disabled={!urls.trim()}
          onClick={async () => {
            const list = urls
              .split(/\s+/)
              .map(item => item.trim())
              .filter(Boolean)
              .slice(0, 50);
            if (await send({ kind: 'audience-add', workspaceId: id, urls: list })) setUrls('');
          }}>
          Add
        </button>
      </div>
      <div className="aud-dne-add">
        <select value={platform} onChange={event => setPlatform(event.target.value as Platform)} aria-label="Platform">
          <option value="x">X</option>
          <option value="linkedin">LinkedIn</option>
        </select>
        <input
          value={blocked}
          onChange={event => setBlocked(event.target.value)}
          placeholder="@handle or profile address"
          aria-label="Never engage"
        />
        <button
          type="button"
          className="ghost"
          disabled={!blocked.trim()}
          onClick={async () => {
            if (await send({ kind: 'audience-dne', workspaceId: id, platform, handle: blocked.trim(), on: true }))
              setBlocked('');
          }}>
          Never engage
        </button>
      </div>
      {audience.doNotEngage.length ? (
        <ul className="aud-dne">
          {audience.doNotEngage.map(entry => (
            <li key={`${entry.platform}:${entry.handle}`}>
              <span>
                {entry.platform === 'x' ? 'X' : 'LinkedIn'} @{entry.handle}
                {entry.reason === 'avi' ? '' : entry.reason === 'blocked' ? ' (blocked the account)' : ' (muted)'}
              </span>
              {entry.reason === 'avi' ? (
                <button
                  type="button"
                  className="ghost"
                  onClick={() =>
                    void send({
                      kind: 'audience-dne',
                      workspaceId: id,
                      platform: entry.platform,
                      handle: entry.handle,
                      on: false,
                    })
                  }>
                  Remove
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          Nobody on the do-not-engage list. Anyone who blocked the account, or is muted, is added by itself.
        </p>
      )}
    </Section>
  );
}

function Log({ audience }: { audience: MirrorAudience }) {
  const now = Date.now();
  return (
    <Section title="Every action">
      {audience.log.length ? (
        <ul className="aud-log">
          {audience.log.map((entry, index) => (
            <li key={`${entry.at}:${index}`} className={entry.ok ? '' : 'aud-failed'}>
              {logLine(entry, now)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing done yet.</p>
      )}
    </Section>
  );
}
