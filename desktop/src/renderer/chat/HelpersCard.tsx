import { useEffect, useId, useState } from 'react';
import type { HelperDetail, HelperView } from '@protocol';
import { FLOOR_PREFS_EVENT, mutedAgents, setAgentMuted } from '../voice/floor-prefs';
import { helperActive, helperName, helpersLine, helperState } from './helpers-text';

/**
 * The chat's helpers (docs/agent-ui/spec.md §3.4): who is at work, what each can and can't do (Ava Brain's words, made
 * from the tools it was given), and his three controls: Open, Stop, Message. Nothing here answers a helper's request;
 * that is the request's own card in the chat. Every word a model wrote is shown as plain text, the title in quotes.
 */

const GO_ON = 'Go on from where you stopped.';

export interface HelperActions {
  read: (id: string) => Promise<HelperDetail | null>;
  stop: (id?: string) => Promise<void>;
  // A plain sentence when it was not sent
  message: (id: string, text: string) => Promise<string | null>;
}

function HelperOpen({ helper, actions }: { helper: HelperView; actions: HelperActions }) {
  const [detail, setDetail] = useState<HelperDetail | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useId();
  const { read } = actions;
  // Read again when its state changes (a new answer, an end)
  useEffect(() => {
    let live = true;
    void read(helper.id).then(found => {
      if (live) setDetail(found);
    });
    return () => {
      live = false;
    };
  }, [read, helper.id, helper.status, helper.needsYou, helper.endedAt]);
  const send = async (words: string) => {
    if (busy || !words.trim()) return;
    setBusy(true);
    const problem = await actions.message(helper.id, words.trim());
    setBusy(false);
    setNote(problem);
    if (!problem) setText('');
  };
  if (!detail)
    return (
      <p className="muted helper-open" role="status">
        Reading…
      </p>
    );
  return (
    <div className="helper-open">
      <p className="helper-label">Its job, as Ava wrote it</p>
      <p className="helper-words">{detail.job}</p>
      {detail.messages.length ? (
        <ol className="helper-log" aria-label={`What ${helperName(helper)} was told and answered`}>
          {detail.messages.map((message, at) => (
            <li key={at}>
              <span className="helper-label">{message.role === 'helper' ? 'Helper' : 'To the helper'}</span>
              <span className="helper-words">{message.text}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {helperActive(helper) ? (
        <p className="muted">You can write to it once it has reported.</p>
      ) : (
        <form
          className="helper-message"
          onSubmit={event => {
            event.preventDefault();
            void send(text);
          }}>
          <label htmlFor={field} className="helper-label">
            Message this helper
          </label>
          <div className="helper-message-row">
            <input
              id={field}
              value={text}
              maxLength={4000}
              disabled={busy}
              onChange={event => setText(event.target.value)}
              placeholder="It keeps the same limits"
            />
            <button type="submit" className="small" disabled={busy || !text.trim()}>
              Send
            </button>
          </div>
        </form>
      )}
      {note ? (
        <p className="helper-note" role="alert">
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** Who is muted on the floor (#45): a muted helper's lines are never spoken, only kept as captions. */
function useMuted(): string[] {
  const [muted, setMuted] = useState<string[]>(mutedAgents);
  useEffect(() => {
    const read = () => setMuted(mutedAgents());
    window.addEventListener(FLOOR_PREFS_EVENT, read);
    return () => window.removeEventListener(FLOOR_PREFS_EVENT, read);
  }, []);
  return muted;
}

export function HelpersCard({ helpers, actions }: { helpers: HelperView[]; actions: HelperActions }) {
  const [open, setOpen] = useState<string | null>(null);
  const muted = useMuted();
  const [note, setNote] = useState<string | null>(null);
  if (!helpers.length) return null;
  const anyActive = helpers.some(helperActive);
  return (
    <section className="helpers-card" aria-label="Helpers in this chat">
      <header className="helpers-head">
        <span className="helpers-count" role="status">
          {helpersLine(helpers)}
        </span>
        {anyActive && helpers.length > 1 ? (
          <button type="button" className="ghost small" onClick={() => void actions.stop()}>
            Stop all
          </button>
        ) : null}
      </header>
      <ul className="helpers-rows">
        {helpers.map(helper => {
          const state = helperState(helper);
          const shown = open === helper.id;
          return (
            <li key={helper.id} className="helper-row">
              <div className="helper-line">
                <span className={`helper-dot helper-dot-${state.tone}`} aria-hidden="true" />
                <span className="helper-title">{helperName(helper)}</span>
                <span className={`helper-state helper-state-${state.tone}`}>{state.words}</span>
                <span className="helper-buttons">
                  {helper.status === 'interrupted' ? (
                    <button
                      type="button"
                      className="ghost small"
                      aria-label={`Go on: ${helperName(helper)}`}
                      onClick={() => void actions.message(helper.id, GO_ON).then(setNote)}>
                      Go on
                    </button>
                  ) : null}
                  {helperActive(helper) ? (
                    <button
                      type="button"
                      className="ghost small"
                      aria-label={`Stop ${helperName(helper)}`}
                      onClick={() => void actions.stop(helper.id)}>
                      Stop
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ghost small"
                    aria-pressed={muted.includes(helper.id)}
                    aria-label={`${muted.includes(helper.id) ? 'Unmute' : 'Mute'} the voice of ${helperName(helper)}`}
                    onClick={() => setAgentMuted(helper.id, !muted.includes(helper.id))}>
                    {muted.includes(helper.id) ? 'Unmute' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    className="ghost small"
                    aria-expanded={shown}
                    aria-controls={`helper-${helper.id}`}
                    aria-label={`${shown ? 'Close' : 'Open'} ${helperName(helper)}`}
                    onClick={() => setOpen(shown ? null : helper.id)}>
                    {shown ? 'Close' : 'Open'}
                  </button>
                </span>
              </div>
              <p className="helper-can">
                {helper.can} · {helper.cant}
              </p>
              <div id={`helper-${helper.id}`}>{shown ? <HelperOpen helper={helper} actions={actions} /> : null}</div>
            </li>
          );
        })}
      </ul>
      {note ? (
        <p className="helper-note" role="alert">
          {note}
        </p>
      ) : null}
    </section>
  );
}
