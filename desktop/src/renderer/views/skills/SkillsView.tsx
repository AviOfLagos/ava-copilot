import { ArrowLeft } from 'lucide-react';
import { DESKTOP_SKILLS_ROUTES, desktopSkillsReplySchema, hasHiddenCharacters } from '@protocol';
import type { DesktopSkillsReply, MirrorSkill, SkillsChange } from '@protocol';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { callView, Page, Row, Section, Status, Toggle, useView } from '../ui';
import '../inbox/work.css';
import '../workflows/workflows.css';
import { freshness, PENDING } from '../workflows/workflows-text';
import {
  appliesTo,
  canEdit,
  CONFIRM_EDIT,
  markdownOf,
  ordered,
  recentFailure,
  shownEnabled,
  skillLine,
  SOURCE_WORDS,
  waitingFor,
} from './skills-text';
import { Icon } from '../../icons';

const okSchema = z.object({ ok: z.literal(true) }).passthrough();
type Note = { tone: 'ok' | 'error'; text: string } | null;

/**
 * The browser's Skills in the app (docs/desktop-port.md §3, wave 2): his own and the built-in playbooks, each to read
 * and turn on or off, and his own to edit (with a second click, since a skill is guidance Ava follows). The browser
 * makes each change. Installing a skill from a link, its review and teaching one stay in the browser.
 */
export function SkillsView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_SKILLS_ROUTES.read, desktopSkillsReplySchema, { active, everyMs: 5000 });
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);

  const change = async (next: SkillsChange, done: string, confirmed = false): Promise<boolean> => {
    setNote(null);
    try {
      await callView(DESKTOP_SKILLS_ROUTES.change, { change: next, confirmed }, okSchema);
      setNote({ tone: 'ok', text: done });
      return true;
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
      return false;
    } finally {
      reload();
    }
  };

  return (
    <Page>
      <Status loaded={loaded}>
        {reply => {
          const now = Date.now();
          const stale = freshness(reply, now, 'skills');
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
          const open = openId ? reply.mirror?.skills.find(item => item.id === openId) : undefined;
          if (openId && open) {
            return (
              <SkillDetail
                key={open.id}
                skill={open}
                reply={reply}
                notes={notes}
                change={change}
                onBack={() => {
                  setOpenId(null);
                  setNote(null);
                }}
              />
            );
          }
          return (
            <SkillList
              reply={reply}
              notes={notes}
              change={change}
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

type ChangeFn = (next: SkillsChange, done: string, confirmed?: boolean) => Promise<boolean>;

function EnabledToggle({ skill, reply, change }: { skill: MirrorSkill; reply: DesktopSkillsReply; change: ChangeFn }) {
  const on = shownEnabled(skill, reply.pending);
  if (skill.awaitingReview) return <span className="chip chip-hold">Review in the browser</span>;
  return (
    <Toggle
      label={`/${skill.id} ${on ? 'on' : 'off'}`}
      checked={on}
      onChange={next =>
        void change(
          { kind: 'enabled', id: skill.id, enabled: next },
          next ? `/${skill.id} turned on: the browser makes it.` : `/${skill.id} turned off: the browser makes it.`,
        )
      }
    />
  );
}

function SkillList({
  reply,
  notes,
  change,
  onOpen,
}: {
  reply: DesktopSkillsReply;
  notes: ReactNode;
  change: ChangeFn;
  onOpen: (id: string) => void;
}) {
  const { yours, builtin } = ordered(reply.mirror?.skills ?? []);
  const rows = (skills: MirrorSkill[]) =>
    skills.map(skill => (
      <div key={skill.id} className="row-line">
        <button type="button" className="row-words skill-open" onClick={() => onOpen(skill.id)}>
          <span className="row-label">{skill.name}</span>
          <span className="row-hint">
            {skillLine(skill)}
            {waitingFor(reply.pending, skill.id) ? ` · ${PENDING}` : ''}
          </span>
        </button>
        <div className="row-control">
          <EnabledToggle skill={skill} reply={reply} change={change} />
        </div>
      </div>
    ));
  return (
    <>
      <header className="work-head">
        <h1>Skills</h1>
        <p className="muted">
          Markdown playbooks with tips for a site or kind of task. A skill loads when the page matches one of its URLs
          or the task uses one of its keywords.
        </p>
      </header>
      {notes}
      <Section
        title="Your skills"
        hint="Install one from a link, or teach Ava one, in the browser’s Skills. You can edit the ones you wrote here.">
        {yours.length ? rows(yours) : <p className="muted">No skills yet.</p>}
      </Section>
      <Section title="Built-in">{builtin.length ? rows(builtin) : <p className="muted">None.</p>}</Section>
    </>
  );
}

function SkillDetail({
  skill,
  reply,
  notes,
  change,
  onBack,
}: {
  skill: MirrorSkill;
  reply: DesktopSkillsReply;
  notes: ReactNode;
  change: ChangeFn;
  onBack: () => void;
}) {
  // The text he edits, and the copy it was made on (an edit made on an older copy is refused)
  const [editing, setEditing] = useState<{ markdown: string; base: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const hidden = editing ? hasHiddenCharacters(editing.markdown) : false;

  const save = async () => {
    if (!editing) return;
    setAsking(false);
    const saved = await change(
      { kind: 'edit', id: skill.id, markdown: editing.markdown, base: editing.base },
      'Saved: the browser makes it.',
      true,
    );
    if (saved) setEditing(null);
  };

  return (
    <article className="work-detail flow-detail">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <h1>{skill.name}</h1>
      <p className="muted">
        /{skill.id} · {SOURCE_WORDS[skill.source]}
        {waitingFor(reply.pending, skill.id) ? ` · ${PENDING}` : ''}
      </p>
      {notes}
      <Section title="This skill">
        <Row label={shownEnabled(skill, reply.pending) ? 'On' : 'Off'} hint={skill.description}>
          <EnabledToggle skill={skill} reply={reply} change={change} />
        </Row>
        <Row label="Applies to" hint={appliesTo(skill)} />
        {skill.from ? <Row label="From" hint={skill.from} /> : null}
        {skill.references ? <Row label="Files" hint={`${skill.references} more files come with it`} /> : null}
      </Section>
      {skill.awaitingReview ? (
        <div className="note note-hold note-wide">
          Someone else wrote this skill. Read it and turn it on from its review in the browser’s Skills.
        </div>
      ) : skill.external ? (
        <p className="muted">Someone else wrote this skill: it is edited in the browser, where its review is.</p>
      ) : null}

      {editing ? (
        <Section title="Edit">
          <textarea
            className="skill-editor"
            aria-label={`Markdown of /${skill.id}`}
            value={editing.markdown}
            spellCheck={false}
            onChange={event => setEditing({ ...editing, markdown: event.target.value })}
          />
          {hidden ? (
            <div className="note note-error note-wide">
              The text has characters a reader cannot see. Take them out before you save.
            </div>
          ) : null}
          {asking ? (
            <div className="note note-hold note-wide" role="alertdialog" aria-label="Confirm the edit">
              <span>{CONFIRM_EDIT}</span>
              <div className="actions">
                <button type="button" className="primary" onClick={() => void save()}>
                  Save
                </button>
                <button type="button" className="ghost" onClick={() => setAsking(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={hidden || !editing.markdown.trim()}
                onClick={() => setAsking(true)}>
                Save
              </button>
              <button type="button" className="ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          )}
        </Section>
      ) : (
        <Section title="What it says">
          {/* Shown as text, never as markup: an installed skill is someone else's words */}
          <div className="skill-body">{skill.body}</div>
          {skill.truncated ? (
            <p className="muted">
              This skill is too long to show whole here. Read and edit it in the browser’s Skills.
            </p>
          ) : null}
          {canEdit(skill) ? (
            <div className="actions">
              <button
                type="button"
                className="ghost"
                onClick={() => setEditing({ markdown: markdownOf(skill), base: skill.updatedAt })}>
                Edit
              </button>
            </div>
          ) : null}
        </Section>
      )}
    </article>
  );
}
