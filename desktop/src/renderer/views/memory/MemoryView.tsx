import { Brain } from 'lucide-react';
import { DESKTOP_KNOWLEDGE_ROUTES, MEMORY_CATEGORIES, desktopMemoryReplySchema } from '@protocol';
import type { DesktopMemoryNote } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { callView, Empty, Page, Row, Status, Toggle, useView } from '../ui';
import { Goals } from './Goals';
import '../inbox/work.css';
import './memory.css';
import { ago } from '../inbox/work-text';
import { CATEGORY_LABEL, groupMemories, isSideNote, scopeLabel } from './memory-text';
import type { MemoryCategory } from './memory-text';

const okReply = z.object({ ok: z.literal(true) });
type Workspaces = { id: string; name: string }[];

function useSettled(value: string, ms = 250): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value.trim()), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * What Ava remembers about him (docs/desktop-knowledge-memory.md): one memory with Ava in his browser. What waits for
 * his OK on top, then him, people, preferences, goals and ongoing work. He adds, edits, moves to a workspace, keeps and
 * deletes; each change reaches the browser on its next sync.
 */
export function MemoryView({ active }: ViewProps) {
  const [typed, setTyped] = useState('');
  const query = useSettled(typed);
  const [error, setError] = useState<string | null>(null);
  const { loaded, reload } = useView(DESKTOP_KNOWLEDGE_ROUTES.memory, desktopMemoryReplySchema, {
    active,
    everyMs: 15_000,
    body: { query },
  });
  const act = async (path: string, body: unknown): Promise<boolean> => {
    setError(null);
    try {
      await callView(path, body, okReply);
      return true;
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    } finally {
      reload();
    }
  };
  const save = (body: Record<string, unknown>) => act(DESKTOP_KNOWLEDGE_ROUTES.save, body);
  const forget = (id: string) => act(DESKTOP_KNOWLEDGE_ROUTES.forget, { id });
  const now = Date.now();
  return (
    <Page>
      <header className="work-head">
        <h1>Memory</h1>
        <p className="muted">
          What Ava knows about you, the people you work with, how you like things done and what you are working on. The
          same memory as Ava in your browser. Say “remember that…” or “forget that…” in the chat, or change it here.
        </p>
      </header>
      <AddMemory save={save} />
      <input
        type="search"
        className="work-search"
        placeholder="Search what Ava remembers"
        aria-label="Search what Ava remembers"
        value={typed}
        onChange={event => setTyped(event.target.value)}
      />
      {error ? (
        <div className="note note-error note-wide" role="alert">
          {error}
        </div>
      ) : null}
      <Status loaded={loaded}>
        {data => {
          const { waiting, groups } = groupMemories(data.notes);
          return (
            <>
              {data.learn === undefined ? null : (
                <Row
                  label="Learn from my chats"
                  hint="When a chat in this app goes quiet, Ava suggests a few lasting facts from what you said. They wait here for your OK.">
                  <Toggle
                    label="Learn from my chats"
                    checked={data.learn}
                    onChange={on => void act(DESKTOP_KNOWLEDGE_ROUTES.learn, { on })}
                  />
                </Row>
              )}
              {data.shared ? null : (
                <div className="note note-wide">
                  Open Ava in your browser once, paired with this app, to bring your memory here. Until then, what Ava
                  keeps stays in this app, and moves in then.
                </div>
              )}
              {data.notes.length === 0 ? (
                <Empty icon={Brain} title={query ? `Nothing about “${query}”` : 'Ava doesn’t know you yet'}>
                  {query
                    ? 'Try another word, or add it above.'
                    : 'Add something above, or say “remember that…” in the chat. You see and can change everything she keeps.'}
                </Empty>
              ) : null}
              {waiting.length ? (
                <section className="memory-group" aria-label="Waiting for your OK">
                  <h2>Waiting for your OK</h2>
                  <p className="muted">Ava picked these up but uses them only once you keep them.</p>
                  <ul className="work-list">
                    {waiting.map(note => (
                      <li key={note.id} className="work-item memory-waiting">
                        <span className="work-words">
                          <span className="work-body">{note.text}</span>
                          <span className="work-meta muted">
                            {scopeLabel(note.workspaceId, data.workspaces)} · {ago(note.at, now)}
                          </span>
                        </span>
                        <span className="actions">
                          {isSideNote(note) ? null : (
                            <button
                              type="button"
                              className="primary"
                              onClick={() => void save({ id: note.id, keep: true })}>
                              Keep
                            </button>
                          )}
                          <button type="button" className="ghost" onClick={() => void forget(note.id)}>
                            Not right
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {groups.map(group => (
                <section key={group.key} className="memory-group" aria-label={group.label}>
                  <h2>{group.label}</h2>
                  <ul className="work-list">
                    {group.items.map(note => (
                      <MemoryItem
                        key={note.id}
                        note={note}
                        workspaces={data.workspaces}
                        now={now}
                        save={save}
                        forget={forget}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </>
          );
        }}
      </Status>
      {/* Read only while shown, and left out of a search: it searches memories */}
      {active && !query ? <Goals /> : null}
    </Page>
  );
}

function CategoryPicker({ value, onChange }: { value: MemoryCategory; onChange: (value: MemoryCategory) => void }) {
  return (
    <select aria-label="Kind" value={value} onChange={event => onChange(event.target.value as MemoryCategory)}>
      {MEMORY_CATEGORIES.map(category => (
        <option key={category} value={category}>
          {CATEGORY_LABEL[category]}
        </option>
      ))}
    </select>
  );
}

function AddMemory({ save }: { save: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [draft, setDraft] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('other');
  return (
    <form
      className="work-ask memory-add"
      onSubmit={event => {
        event.preventDefault();
        const text = draft.trim();
        if (!text) return;
        void save({ text, category }).then(ok => {
          if (ok) setDraft('');
        });
      }}>
      <input
        type="text"
        className="work-search"
        maxLength={280}
        placeholder="Something Ava should remember"
        aria-label="Something Ava should remember"
        value={draft}
        onChange={event => setDraft(event.target.value)}
      />
      <CategoryPicker value={category} onChange={setCategory} />
      <button type="submit" className="primary" disabled={!draft.trim()}>
        Remember
      </button>
    </form>
  );
}

function MemoryItem({
  note,
  workspaces,
  now,
  save,
  forget,
}: {
  note: DesktopMemoryNote;
  workspaces: Workspaces;
  now: number;
  save: (body: Record<string, unknown>) => Promise<boolean>;
  forget: (id: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [armed, setArmed] = useState(false);
  const [text, setText] = useState(note.text);
  const [category, setCategory] = useState<MemoryCategory>(note.category ?? 'other');
  const [workspaceId, setWorkspaceId] = useState<string>(note.workspaceId ?? '');
  const side = isSideNote(note);
  if (editing) {
    return (
      <li className="work-item memory-editing">
        <form
          className="memory-edit"
          onSubmit={event => {
            event.preventDefault();
            // Only what he changed goes: words changed in the browser meanwhile are not put back
            const changes: Record<string, unknown> = { id: note.id };
            if (text.trim() !== note.text) changes.text = text;
            if (category !== (note.category ?? 'other')) changes.category = category;
            if ((workspaceId || null) !== note.workspaceId) changes.workspaceId = workspaceId || null;
            void save(changes).then(ok => {
              if (ok) setEditing(false);
            });
          }}>
          <textarea
            aria-label="What Ava remembers"
            maxLength={280}
            rows={2}
            value={text}
            onChange={event => setText(event.target.value)}
          />
          <span className="actions">
            <CategoryPicker value={category} onChange={setCategory} />
            <select
              aria-label="Where Ava uses it"
              value={workspaceId}
              onChange={event => setWorkspaceId(event.target.value)}>
              <option value="">Everywhere</option>
              {note.workspaceId && !workspaces.some(workspace => workspace.id === note.workspaceId) ? (
                <option value={note.workspaceId}>In a workspace</option>
              ) : null}
              {workspaces.map(workspace => (
                <option key={workspace.id} value={workspace.id}>
                  In {workspace.name}
                </option>
              ))}
            </select>
            <button type="submit" className="primary" disabled={!text.trim()}>
              Save
            </button>
            <button type="button" className="ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </span>
        </form>
      </li>
    );
  }
  return (
    <li className="work-item">
      <span className="work-words">
        <span className="work-body">{note.text}</span>
        <span className="work-meta muted">
          {scopeLabel(note.workspaceId, workspaces)} · {ago(note.at, now)}
        </span>
      </span>
      <span className="actions">
        {side ? null : (
          <button
            type="button"
            className="ghost"
            aria-label={`Edit “${note.text.slice(0, 60)}”`}
            onClick={() => {
              setText(note.text);
              setCategory(note.category ?? 'other');
              setWorkspaceId(note.workspaceId ?? '');
              setEditing(true);
            }}>
            Edit
          </button>
        )}
        <button
          type="button"
          className="ghost"
          aria-label={armed ? 'Click again to delete' : `Delete “${note.text.slice(0, 60)}”`}
          onBlur={() => setArmed(false)}
          onClick={() => (armed ? void forget(note.id) : setArmed(true))}>
          {armed ? 'Click again to delete' : 'Delete'}
        </button>
      </span>
    </li>
  );
}
