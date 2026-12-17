import { ArrowLeft } from 'lucide-react';
import { DESKTOP_SKILLS_ROUTES, desktopSkillPreviewReplySchema } from '@protocol';
import type { DesktopSkillPreviewReply, DesktopSkillPreviewRequest, SkillsChange } from '@protocol';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { callView, Row, Section } from '../ui';
import { Icon } from '../../icons';
import {
  appliesLine,
  CONFIRM_ADD,
  CONFIRM_UPDATE,
  filesRequest,
  FLAG_WORDS,
  FROM_HINTS,
  FROM_WORDS,
  inputRequest,
  revealHidden,
  similarLine,
} from './add-text';
import type { AddFrom, PickedFile } from './add-text';

type Preview = Extract<DesktopSkillPreviewReply, { type: 'skill' }>;
type ChangeFn = (next: SkillsChange, done: string, confirmed?: boolean) => Promise<boolean>;

const picked = (list: FileList | null): PickedFile[] =>
  [...(list ?? [])].map(file => ({
    path: file.webkitRelativePath || file.name,
    size: file.size,
    text: () => file.text(),
    bytes: () => file.arrayBuffer(),
  }));

/**
 * "Add a skill" (docs/skills.md): paste its text, give a link, or choose a file or folder. Ava Brain reads and checks
 * it; he sees what it says, what to look at twice and, when he has a similar skill, the update Ava proposes instead,
 * with its diff. Save takes a second click, since a skill is guidance Ava follows; it works as soon as the browser
 * makes it.
 */
export function AddSkill({ notes, change, onBack }: { notes: ReactNode; change: ChangeFn; onBack: () => void }) {
  const [from, setFrom] = useState<AddFrom>('text');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [items, setItems] = useState<{ name: string; url: string }[] | null>(null);
  // Update his similar skill (Ava's suggestion) or keep it as a new one
  const [asNew, setAsNew] = useState(false);
  const [asking, setAsking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Only the newest check's answer is shown
  const latest = useRef(0);
  // What he typed or chose changed: the skill shown is no longer the one he would add
  const forget = () => {
    latest.current += 1;
    setPreview(null);
    setItems(null);
    setAsking(false);
    setBusy(false);
  };
  const folderInput = useRef<HTMLInputElement>(null);

  const check = async (request?: DesktopSkillPreviewRequest) => {
    setProblem(null);
    setPreview(null);
    setItems(null);
    setAsking(false);
    setAsNew(false);
    setBusy(true);
    const mine = ++latest.current;
    try {
      const body =
        request ?? (from === 'files' ? await filesRequest(files) : inputRequest(from, from === 'url' ? url : text));
      const reply = await callView(DESKTOP_SKILLS_ROUTES.preview, body, desktopSkillPreviewReplySchema);
      if (mine !== latest.current) return;
      if (reply.type === 'collection') setItems(reply.items);
      else setPreview(reply);
    } catch (error) {
      if (mine === latest.current) setProblem((error as Error).message);
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  };

  const update = preview?.similar && preview.similar.changed && !asNew ? preview.similar : null;
  const save = async () => {
    if (!preview) return;
    setAsking(false);
    const done = await change(
      update
        ? { kind: 'merge', id: update.id, base: update.base, candidate: preview.candidate, sha256: update.sha256 }
        : { kind: 'add', id: '', candidate: preview.candidate },
      update
        ? `“${update.name}” gets the new tips: the browser makes it.`
        : `“${preview.candidate.name}” added and on: the browser makes it.`,
      true,
    );
    if (done) onBack();
  };

  return (
    <article className="work-detail flow-detail">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <h1>Add a skill</h1>
      <p className="muted">A skill is a page of tips Ava follows in your browser. It never runs code.</p>
      {notes}
      <div className="segmented" role="group" aria-label="Add from">
        {(Object.keys(FROM_WORDS) as AddFrom[]).map(choice => (
          <button
            key={choice}
            type="button"
            className="segment"
            aria-pressed={from === choice}
            onClick={() => {
              setFrom(choice);
              setProblem(null);
              forget();
            }}>
            {FROM_WORDS[choice]}
          </button>
        ))}
      </div>
      <p className="muted">{FROM_HINTS[from]}</p>
      {from === 'text' ? (
        <textarea
          className="skill-editor"
          aria-label="The skill’s text"
          placeholder={'---\nname: my-skill\ndescription: When it helps\n---\n\nTips…'}
          value={text}
          spellCheck={false}
          onChange={event => {
            setText(event.target.value);
            forget();
          }}
        />
      ) : from === 'url' ? (
        <input
          type="url"
          className="skill-url"
          aria-label="Link to the skill"
          placeholder="https://github.com/…/SKILL.md"
          value={url}
          onChange={event => {
            setUrl(event.target.value);
            forget();
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') void check();
          }}
        />
      ) : (
        <div className="actions">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept=".md,.markdown,.txt,.zip"
            onChange={event => {
              setFiles(picked(event.target.files));
              forget();
              event.target.value = '';
            }}
          />
          <input
            ref={folderInput}
            type="file"
            hidden
            // A folder: every file in it, with its path
            {...({ webkitdirectory: '' } as Record<string, string>)}
            onChange={event => {
              setFiles(picked(event.target.files));
              forget();
              event.target.value = '';
            }}
          />
          <button type="button" className="ghost" onClick={() => fileInput.current?.click()}>
            Choose files
          </button>
          <button type="button" className="ghost" onClick={() => folderInput.current?.click()}>
            Choose a folder
          </button>
          <span className="muted">
            {files.length ? `${files.length} file${files.length === 1 ? '' : 's'} chosen` : 'Nothing chosen yet'}
          </span>
        </div>
      )}
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void check()}>
          {busy ? 'Reading…' : 'Check it'}
        </button>
      </div>
      {problem ? <div className="note note-error note-wide">{problem}</div> : null}

      {items ? (
        <Section title="This link holds several skills" hint="Pick one to read it.">
          {items.map(item => (
            <div key={item.url} className="row-line">
              <span className="row-words">
                <span className="row-label">{item.name}</span>
              </span>
              <div className="row-control">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => void check({ from: 'url', url: item.url, name: '' })}>
                  Read it
                </button>
              </div>
            </div>
          ))}
        </Section>
      ) : null}

      {preview ? (
        <>
          <Section title={preview.candidate.name}>
            <Row label="What it does" hint={preview.candidate.description || 'It does not say.'} />
            <Row label="Applies to" hint={appliesLine(preview.candidate)} />
            <Row label="From" hint={preview.candidate.origin.url} />
            <Row
              label="Can touch"
              hint="Only guidance for your browser. It runs no code and cannot change permissions or Ava."
            />
            {preview.candidate.references.length ? (
              <Row label="Files" hint={`${preview.candidate.references.length} more Markdown files come with it`} />
            ) : null}
            {preview.candidate.dropped.length ? (
              <Row
                label="Left out"
                hint={`${preview.candidate.dropped.length} files were not added (code is never installed): ${preview.candidate.dropped
                  .slice(0, 6)
                  .map(item => item.path)
                  .join(', ')}`}
              />
            ) : null}
          </Section>
          {preview.flags.length ? (
            <div className="note note-hold note-wide" role="note" aria-label="Look twice">
              <strong>Look twice before adding it</strong>
              <ul className="skill-flags">
                {preview.flags.map(flag => (
                  <li key={flag}>{FLAG_WORDS[flag]}</li>
                ))}
                {preview.outside.slice(0, 5).map(link => (
                  <li key={link}>{link}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {preview.similar ? (
            <div className="note note-browser note-wide">
              {preview.similar.changed
                ? similarLine(preview.similar)
                : `Your skill “${preview.similar.name}” already says all of this. You can still add it as its own skill.`}
              {preview.similar.changed ? (
                <div className="segmented" role="group" aria-label="Update or add">
                  <button type="button" className="segment" aria-pressed={!asNew} onClick={() => setAsNew(false)}>
                    Update “{preview.similar.name}”
                  </button>
                  <button type="button" className="segment" aria-pressed={asNew} onClick={() => setAsNew(true)}>
                    Add as a new skill
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          {update ? (
            <Section
              title="What changes"
              hint={`Green lines are added to your skill. Nothing of it is removed.${preview.candidate.references.length ? ' Its extra files are not added in an update.' : ''}`}>
              <div className="skill-body skill-diff" aria-label="The update’s changes">
                {update.diff.map((line, index) => (
                  <div key={index} className={`diff-${line.op}`}>
                    {line.op === 'add' ? '+ ' : line.op === 'del' ? '- ' : '  '}
                    {revealHidden(line.text)}
                  </div>
                ))}
              </div>
            </Section>
          ) : (
            <Section title="What it says">
              {/* Shown as text, never as markup: someone else's words */}
              <div className="skill-body">{revealHidden(preview.candidate.body)}</div>
              {/* Every extra file it brings, whole: he adds all of it */}
              {preview.candidate.references.map(reference => (
                <div key={reference.path}>
                  <p className="muted">{reference.path}</p>
                  <div className="skill-body">{revealHidden(reference.body)}</div>
                </div>
              ))}
            </Section>
          )}
          {asking ? (
            <div className="note note-hold note-wide" role="alertdialog" aria-label="Confirm adding the skill">
              <span>{update ? CONFIRM_UPDATE : CONFIRM_ADD}</span>
              <div className="actions">
                <button type="button" className="primary" onClick={() => void save()}>
                  {update ? 'Update' : 'Add'}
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
                disabled={Boolean(preview.similar && !preview.similar.changed && !asNew)}
                onClick={() => setAsking(true)}>
                {update ? `Update “${update.name}”` : 'Add skill'}
              </button>
              {preview.similar && !preview.similar.changed && !asNew ? (
                <button type="button" className="ghost" onClick={() => setAsNew(true)}>
                  Add it anyway
                </button>
              ) : null}
              <button type="button" className="ghost" onClick={onBack}>
                Cancel
              </button>
            </div>
          )}
        </>
      ) : null}
    </article>
  );
}
