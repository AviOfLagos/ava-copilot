import { DESKTOP_WORKSPACES_ROUTES, desktopWorkspacesReplySchema } from '@protocol';
import type { DesktopWorkspacesReply, WorkspacesChange } from '@protocol';
import { useState } from 'react';
import { z } from 'zod';
import { callView, useView } from '../ui';
import { freshness, recentFailure } from './workspaces-text';
import './workspaces.css';

const okSchema = z.object({ ok: z.literal(true) }).passthrough();
type Note = { tone: 'ok' | 'error'; text: string } | null;
type Asking = { change: WorkspacesChange; words: string; answer: (done: boolean) => void } | null;

export const SAVED = 'Saved: the browser makes it.';

/**
 * The picture the browser sent, read every few seconds while shown, and his changes for it. Shared by the Workspaces,
 * Product and Numbers views: they are one page in the extension. A change that lets agents spend more waits for his
 * second click here, and Ava Brain refuses it without.
 */
export function useWorkspaces(active: boolean) {
  const { loaded, reload } = useView(DESKTOP_WORKSPACES_ROUTES.read, desktopWorkspacesReplySchema, {
    active,
    everyMs: 4000,
  });
  const [note, setNote] = useState<Note>(null);
  const [asking, setAsking] = useState<Asking>(null);

  const send = async (change: WorkspacesChange, confirmed = false, done = SAVED): Promise<boolean> => {
    setNote(null);
    try {
      await callView(DESKTOP_WORKSPACES_ROUTES.change, { change, confirmed }, okSchema);
      setNote({ tone: 'ok', text: done });
      return true;
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
      return false;
    } finally {
      reload();
    }
  };
  /** Sends at once, or, with `confirm` words, after his second click. Resolves true once it waits for the browser. */
  const change = (next: WorkspacesChange, confirm?: string, done = SAVED): Promise<boolean> => {
    if (!confirm) return send(next, false, done);
    asking?.answer(false);
    return new Promise<boolean>(answer => setAsking({ change: next, words: confirm, answer }));
  };
  const answer = async (yes: boolean) => {
    if (!asking) return;
    setAsking(null);
    asking.answer(yes ? await send(asking.change, true) : false);
  };

  const notes = (reply: DesktopWorkspacesReply) => {
    const stale = freshness(reply, Date.now());
    const failure = recentFailure(reply, Date.now());
    return (
      <>
        {stale ? <div className="note note-browser">{stale}</div> : null}
        {failure ? <div className="note note-error">The browser could not make a change: {failure.message}</div> : null}
        {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
        {asking ? (
          <div className="note note-hold ws-ask" role="alertdialog" aria-label="Confirm more spending">
            <span>{asking.words}</span>
            <span className="ws-actions">
              <button type="button" className="primary" onClick={() => void answer(true)}>
                Confirm
              </button>
              <button type="button" className="ghost" onClick={() => void answer(false)}>
                Cancel
              </button>
            </span>
          </div>
        ) : null}
      </>
    );
  };

  return { loaded, change, notes };
}

export function WaitingChip() {
  return (
    <span className="chip chip-hold">
      <span className="dot" />
      Waits for the browser
    </span>
  );
}
