import { DESKTOP_KNOWLEDGE_ROUTES, PROTECTED_PLACE_NOTE, knowledgeSourcesReplySchema } from '@protocol';
import type { KnowledgeSourceView } from '@protocol';
import { useState } from 'react';
import { Status, callView, useView } from '../ui';
import { sourceLine, sourceName } from './knowledge-text';

/**
 * What he added to his knowledge in the app (docs/desktop-knowledge-memory.md): Documents › Ava (always there,
 * watched), and the files, folders and links he adds here. Each says how it stands; he can read one again or remove it.
 */
export function SourcesPanel({ active }: { active: boolean }) {
  const { loaded, reload } = useView(DESKTOP_KNOWLEDGE_ROUTES.sources, knowledgeSourcesReplySchema, {
    active,
    everyMs: 4000,
  });
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Places refused as protected (Ava's own code, Ava Brain's folder): his "Add anyway" allows those, once each
  const [held, setHeld] = useState<[string, unknown][]>([]);
  // One call, its error shown; `quiet` keeps busy and the error for a run of several (adding files)
  const send = async (path: string, body: unknown): Promise<string | null> => {
    try {
      await callView(path, body, knowledgeSourcesReplySchema);
      return null;
    } catch (failure) {
      return (failure as Error).message;
    }
  };
  const run = async (calls: [string, unknown][]) => {
    setError(null);
    setHeld([]);
    setBusy(true);
    const errors: string[] = [];
    const protectedOnes: [string, unknown][] = [];
    try {
      for (const [path, body] of calls) {
        const why = await send(path, body);
        if (why?.includes(PROTECTED_PLACE_NOTE)) protectedOnes.push([path, body]);
        if (why && !errors.includes(why)) errors.push(why);
      }
      setHeld(protectedOnes);
    } finally {
      setBusy(false);
      if (errors.length) setError(errors.join(' '));
      reload();
    }
    return errors.length === 0;
  };
  const call = (path: string, body: unknown) => run([[path, body]]);
  const choose = async (kind: 'file' | 'folder') => {
    let paths: string[];
    try {
      paths = await window.ava.choosePaths(kind);
    } catch (failure) {
      setError((failure as Error).message);
      return;
    }
    if (paths.length) await run(paths.map(target => [DESKTOP_KNOWLEDGE_ROUTES.addSource, { kind, target }]));
  };
  const now = Date.now();
  return (
    <section className="ks" aria-label="Added to your knowledge">
      <h2>Added to your knowledge</h2>
      <p className="muted">
        Ava reads these on this Mac and answers from them, saying which file or page each answer came from. Anything you
        put in Documents › Ava is read on its own.
      </p>
      <div className="ks-add">
        <button type="button" disabled={busy} onClick={() => void choose('file')}>
          Add files…
        </button>
        <button type="button" disabled={busy} onClick={() => void choose('folder')}>
          Add a folder…
        </button>
        <form
          className="ks-link"
          onSubmit={event => {
            event.preventDefault();
            if (!link.trim()) return;
            void call(DESKTOP_KNOWLEDGE_ROUTES.addSource, { kind: 'link', target: link.trim() }).then(ok => {
              if (ok) setLink('');
            });
          }}>
          <input
            type="url"
            className="work-search"
            placeholder="Paste a web address"
            aria-label="Paste a web address"
            value={link}
            onChange={event => setLink(event.target.value)}
          />
          <button type="submit" className="primary" disabled={busy || !link.trim()}>
            Add link
          </button>
        </form>
      </div>
      {error ? (
        <div className="note note-error note-wide" role="alert">
          {error}
          {held.length ? (
            <>
              {' '}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(held.map(([path, body]) => [path, { ...(body as object), allowProtected: true }]))
                }>
                Add anyway
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      <Status loaded={loaded}>
        {data => (
          <ul className="work-list" aria-label="Sources">
            {data.sources.map(source => (
              <SourceRow key={source.id} source={source} now={now} call={call} />
            ))}
          </ul>
        )}
      </Status>
    </section>
  );
}

function SourceRow({
  source,
  now,
  call,
}: {
  source: KnowledgeSourceView;
  now: number;
  call: (path: string, body: unknown) => Promise<boolean>;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <li className={`work-item ks-${source.state}`}>
      <span className="work-words">
        <span className="work-body">{sourceName(source)}</span>
        <span className="work-meta muted">{sourceLine(source, now)}</span>
      </span>
      <span className="actions">
        <button
          type="button"
          className="ghost"
          disabled={source.state === 'reading'}
          onClick={() => void call(DESKTOP_KNOWLEDGE_ROUTES.rereadSource, { id: source.id })}>
          Read again
        </button>
        {source.builtin ? null : (
          <button
            type="button"
            className="ghost"
            aria-label={armed ? 'Click again to remove' : `Remove ${sourceName(source)}`}
            onBlur={() => setArmed(false)}
            onClick={() =>
              armed ? void call(DESKTOP_KNOWLEDGE_ROUTES.removeSource, { id: source.id }) : setArmed(true)
            }>
            {armed ? 'Click again to remove' : 'Remove'}
          </button>
        )}
      </span>
    </li>
  );
}
