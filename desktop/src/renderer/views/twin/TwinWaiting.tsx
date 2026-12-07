import { DESKTOP_TWIN_ROUTES, twinDraftReplySchema, twinWaitingReplySchema } from '@protocol';
import type { TwinDraftReply, TwinWaitingView } from '@protocol';
import { useState } from 'react';
import { callView, useView } from '../ui';
import { DraftCard } from './TwinVoice';
import { NUDGE_ASK, appName, freshLine, groupName, waitingKind, waitingTitle } from './twin-text';
import { Oops, useAct, useFresh } from './twin-ui';

/**
 * Who is waiting on him: people whose chat stands on a message of theirs with no answer, or on something he said
 * he would do. For each, the twin drafts what he would say; he copies it and sends it himself. Nothing here sends
 * anything, and the section is not shown at all while no one is waiting.
 */
export function WaitingSection({ active, mark }: { active: boolean; mark: string }) {
  const { loaded, reload } = useView(DESKTOP_TWIN_ROUTES.waiting, twinWaitingReplySchema, {
    active,
    everyMs: 30_000,
  });
  useFresh(mark, reload);
  const waiting = loaded.state === 'ok' ? loaded.data.waiting : [];
  if (!waiting.length) return null;
  const now = Date.now();
  return (
    <section className="ks" aria-label="Waiting on you">
      <h2>{waitingTitle(waiting.length)}</h2>
      <p className="muted">
        From the chats Ava has read. Ask for a draft, copy it, and send it yourself: nothing is sent from here.
      </p>
      <ul className="work-list" aria-label="People waiting">
        {waiting.map(item => (
          <WaitingRow key={`${item.person.id}:${item.kind}:${item.at}`} item={item} now={now} />
        ))}
      </ul>
    </section>
  );
}

function WaitingRow({ item, now }: { item: TwinWaitingView; now: number }) {
  const [draft, setDraft] = useState<TwinDraftReply | null>(null);
  const { busy, error, act } = useAct(() => undefined);
  const fresh = freshLine(item, now);
  const write = async () => {
    const reply = await act(() =>
      callView(
        DESKTOP_TWIN_ROUTES.draft,
        item.kind === 'reply'
          ? { person: item.person.id, incoming: item.incoming, ask: '' }
          : { person: item.person.id, incoming: '', ask: NUDGE_ASK },
        twinDraftReplySchema,
      ),
    );
    // A draft that could not be written leaves the one already shown
    if (reply) setDraft(reply);
  };
  return (
    <li className="work-item twin-waiting">
      <span className="twin-waiting-head">
        <span className="work-words">
          <span className="work-body">{item.person.name}</span>
          <span className="work-meta muted">
            {waitingKind(item)} · {appName(item.platform)} · {groupName(item.person.group)}
          </span>
          <span className="work-meta muted">{item.why}</span>
          {item.incoming ? <span className="twin-said">“{item.incoming}”</span> : null}
          {fresh ? <span className="work-meta muted">{fresh}</span> : null}
        </span>
        <span className="actions">
          <button
            type="button"
            className={draft ? 'ghost' : 'primary'}
            disabled={busy}
            aria-label={`${draft ? 'Write again' : 'What would I say'} to ${item.person.name}`}
            onClick={() => void write()}>
            {busy ? 'Writing…' : draft ? 'Write again' : 'What would I say?'}
          </button>
        </span>
      </span>
      <Oops>{error}</Oops>
      {draft ? (
        <DraftCard key={draft.id ?? 'none'} draft={draft} copy answers={item.kind === 'reply'} who={item.person.name} />
      ) : null}
    </li>
  );
}
