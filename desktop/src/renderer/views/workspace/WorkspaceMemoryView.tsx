import { Brain } from 'lucide-react';
import { DESKTOP_KNOWLEDGE_ROUTES, desktopMemoryReplySchema } from '@protocol';
import type { DesktopMemoryNote } from '@protocol';
import { useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { Empty, Status, callView, useView } from '../ui';
import { memoryHere } from './sections-text';
import { WsPage, useShownWorkspace } from './WsSection';

const okReply = z.object({ ok: z.literal(true) });

/**
 * Memory inside a workspace (#422): what waits for his OK first (Keep or Forget, his click), then what Ava keeps for
 * this workspace, then what she keeps for everywhere. A kept fact can be moved between here and everywhere.
 */
export function WorkspaceMemoryView({ active, go, workspace: chosen = null }: ViewProps) {
  const shown = useShownWorkspace(active, chosen);
  const [error, setError] = useState<string | null>(null);
  const { loaded, reload } = useView(DESKTOP_KNOWLEDGE_ROUTES.memory, desktopMemoryReplySchema, {
    active: active && shown.id !== null,
    everyMs: 15_000,
  });
  const act = async (path: string, body: unknown) => {
    setError(null);
    try {
      await callView(path, body, okReply);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      reload();
    }
  };
  // Kept where Ava suggested it: here, or everywhere
  const keep = (note: DesktopMemoryNote) => act(DESKTOP_KNOWLEDGE_ROUTES.save, { id: note.id, keep: true });
  const forget = (note: DesktopMemoryNote) => act(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: note.id });
  const place = (note: DesktopMemoryNote, workspaceId: string | null) =>
    act(DESKTOP_KNOWLEDGE_ROUTES.save, { id: note.id, workspaceId });
  const name = shown.workspace?.name ?? 'this workspace';
  return (
    <WsPage title="Memory" current="ws-memory" go={go} shown={shown}>
      {error ? (
        <div className="note note-error" role="alert">
          {error}
        </div>
      ) : null}
      <Status loaded={loaded}>
        {data => {
          if (!shown.id) return null;
          const { waiting, here, everywhere } = memoryHere(data.notes, shown.id);
          if (!waiting.length && !here.length && !everywhere.length) {
            return (
              <Empty icon={Brain} title="Ava keeps nothing for this workspace yet">
                Say “remember that…” in a chat here, or add it in Memory. What she suggests waits here for your OK.
              </Empty>
            );
          }
          return (
            <>
              {waiting.length ? (
                <section className="wsm-group wsm-waiting" aria-label="Waits for your OK">
                  <h2>Waits for your OK</h2>
                  {waiting.map(note => (
                    <div key={note.id} className="wsm-note">
                      <span className="wsm-text">{note.text}</span>
                      <span className="wsm-actions">
                        <button type="button" onClick={() => void keep(note)}>
                          {note.workspaceId ? 'Keep' : 'Keep for everywhere'}
                        </button>
                        <button type="button" className="ghost" onClick={() => void forget(note)}>
                          Forget
                        </button>
                      </span>
                    </div>
                  ))}
                </section>
              ) : null}
              {here.length ? (
                <section className="wsm-group" aria-label={`Kept for ${name}`}>
                  <h2>Kept for {name}</h2>
                  {here.map(note => (
                    <div key={note.id} className="wsm-note">
                      <span className="wsm-text">{note.text}</span>
                      <span className="wsm-actions">
                        <button type="button" className="ghost" onClick={() => void place(note, null)}>
                          Use everywhere
                        </button>
                        <button type="button" className="ghost" onClick={() => void forget(note)}>
                          Forget
                        </button>
                      </span>
                    </div>
                  ))}
                </section>
              ) : null}
              {everywhere.length ? (
                <section className="wsm-group" aria-label="Kept for everywhere">
                  <h2>Kept for everywhere</h2>
                  {everywhere.map(note => (
                    <div key={note.id} className="wsm-note">
                      <span className="wsm-text">{note.text}</span>
                      <span className="wsm-actions">
                        <button type="button" className="ghost" onClick={() => void place(note, shown.id)}>
                          Only here
                        </button>
                      </span>
                    </div>
                  ))}
                </section>
              ) : null}
            </>
          );
        }}
      </Status>
    </WsPage>
  );
}
