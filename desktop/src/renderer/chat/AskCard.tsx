import { useState } from 'react';
import type { InteractionView } from '@protocol';

/**
 * Ava's ask in a window chat (docs/agent-ui/spec.md §3.1), made from the record Ava Brain keeps of it: what she would
 * do, with its exact inputs, and his click: Allow once, Always allow (where the ask offers it), or Deny. The record
 * also says what became of it, so the card reads the same after the window reloads. Typing "YES <code>" still works,
 * as on WhatsApp. Amber: it waits for his click.
 */

export type AskDecision = 'once' | 'job' | 'always' | 'deny';

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** What became of a request that is no longer open, in his words. */
export function outcomeText(request: InteractionView): string {
  const choice = request.answer?.choice;
  switch (request.status) {
    case 'answered':
      if (choice === 'job') return 'You allowed it until Ava finished that answer.';
      return choice === 'always'
        ? 'You allowed it, always. Change it in Settings › Permissions.'
        : 'You allowed it once.';
    case 'denied':
      return choice === 'wrong-codes' ? 'Closed after three wrong codes. Nothing was done.' : 'You said no.';
    case 'expired':
      return `Ran out at ${time(request.settledAt ?? request.expiresAt)}. Nothing was done.`;
    case 'withdrawn':
      return 'Ava stopped before you answered. Nothing was done.';
    case 'skipped':
      return 'You skipped it.';
    case 'open':
      return '';
  }
}

/** Who asked, in his words. */
export function askedBy(request: InteractionView): string {
  if (request.origin.kind === 'chat') return 'You, in this chat';
  const name = request.origin.title ? ` “${request.origin.title}”` : '';
  return request.origin.kind === 'helper' ? `A helper${name}, started from this chat` : `A job${name}`;
}

export function AskCard({
  request,
  onAnswer,
}: {
  request: InteractionView;
  // His click; false when the request had closed meanwhile
  onAnswer: (id: string, decision: AskDecision) => Promise<boolean>;
}) {
  const [sending, setSending] = useState(false);
  // He clicked, and Ava Brain's next read has not said so yet
  const [clicked, setClicked] = useState<AskDecision | 'closed' | null>(null);
  const [failed, setFailed] = useState(false);
  const approval = request.approval;
  if (!approval) return null;
  const card = approval.card;
  const [title, ...rest] = approval.action.split('\n');
  const inputs = rest.join('\n').trim();
  const open = request.status === 'open' && !clicked;
  const answer = async (decision: AskDecision) => {
    setSending(true);
    setFailed(false);
    try {
      const settled = await onAnswer(request.id, decision);
      setClicked(settled ? decision : 'closed');
    } catch {
      // Ava Brain did not hear the click: the request still waits, so the buttons stay
      setFailed(true);
    }
    setSending(false);
  };
  const done =
    request.status !== 'open'
      ? outcomeText(request)
      : clicked === 'closed'
        ? 'This ask is closed: it was answered or ran out.'
        : clicked === 'deny'
          ? 'You said no.'
          : clicked === 'always'
            ? 'You allowed it, always. Change it in Settings › Permissions.'
            : clicked === 'job'
              ? 'You allowed it until Ava finishes this answer.'
              : 'You allowed it once.';
  return (
    <div
      className={`ask-card${open ? ' ask-card-open' : ''}`}
      role="group"
      aria-label="Ava asks before she does this"
      data-request={request.id}
      data-status={request.status}>
      {card ? (
        <>
          <div className="ask-card-ask">{card.ask}</div>
          <dl className="ask-card-facts">
            <dt>What happens</dt>
            <dd>
              {card.effect}
              {card.final ? <strong> This can’t be undone.</strong> : null}
            </dd>
            {card.where ? (
              <>
                <dt>Where</dt>
                <dd>{card.where}</dd>
              </>
            ) : null}
            <dt>Asked by</dt>
            <dd>{askedBy(request)}</dd>
          </dl>
          {card.payload ? (
            <>
              <div className="ask-card-label" id={`${request.id}-details`}>
                Exactly what Ava would use
                {card.payloadCut ? ' (too long to show whole)' : ''}
              </div>
              {/* Focusable, so the whole of a long input can be read with the keyboard */}
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
              <pre className="ask-card-inputs" role="region" tabIndex={0} aria-labelledby={`${request.id}-details`}>
                {card.payload}
              </pre>
            </>
          ) : null}
          <div className="muted ask-card-why">Why Ava asks: {card.why}</div>
        </>
      ) : (
        <>
          <div className="ask-card-title">
            Ava asks before she does this: <strong>{title.replace(/, with:$/, '')}</strong>
          </div>
          {inputs ? (
            // Focusable, so the whole of a long input can be read with the keyboard
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            <pre className="ask-card-inputs" tabIndex={0}>
              {inputs}
            </pre>
          ) : null}
        </>
      )}
      {open ? (
        <div className="ask-card-actions">
          <button type="button" className="primary" disabled={sending} onClick={() => void answer('once')}>
            Allow once
          </button>
          {approval.canJob ? (
            <button
              type="button"
              disabled={sending}
              title="This and the like of it, until Ava finishes this answer"
              onClick={() => void answer('job')}>
              Allow for this job
            </button>
          ) : null}
          {approval.canAlways ? (
            <button type="button" disabled={sending} onClick={() => void answer('always')}>
              {approval.alwaysScope ? `Always allow on ${approval.alwaysScope}` : 'Always allow'}
            </button>
          ) : null}
          <button type="button" className="ghost" disabled={sending} onClick={() => void answer('deny')}>
            Deny
          </button>
          {approval.code ? <span className="muted ask-card-code">or type YES {approval.code}</span> : null}
        </div>
      ) : (
        <div className="muted ask-card-done">{done}</div>
      )}
      {open && failed ? (
        <div className="muted ask-card-done" role="alert">
          That did not reach Ava Brain. Try again, or type the code.
        </div>
      ) : null}
    </div>
  );
}
