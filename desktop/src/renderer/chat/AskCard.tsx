import { Hand } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import type { InteractionView } from '@protocol';
import { Icon } from '../icons';

/**
 * Ava's ask in a window chat (docs/agent-ui/spec.md §3.1), made from the record Ava Brain keeps of it: what she would
 * do, with its exact inputs, and his click: Allow once, Always allow (where the ask offers it), or Deny. The record
 * also says what became of it, so the card reads the same after the window reloads. Typing "YES <code>" still works,
 * as on WhatsApp. Amber: it waits for his click. Drawn as a permission block (direction B, #419): the ask, the facts and
 * the exact text, then the choices numbered 1, 2, 3… that the number keys pick while the card is the newest open one.
 */

export type AskDecision = 'once' | 'job' | 'always' | 'deny';

/**
 * The choices an open request offers, in the order the card numbers them. A browser step's choices are Brave's, and a
 * hold-to-allow card is never keyed, so neither gets numbers.
 */
export function choicesFor(request: InteractionView): AskDecision[] {
  const approval = request.approval;
  if (!approval) return [];
  if (request.browser || approval.card?.hold) return [];
  return [
    'once',
    ...(approval.canJob ? ['job' as const] : []),
    ...(approval.canAlways ? ['always' as const] : []),
    'deny',
  ];
}

/** The number key (1–9, no modifier) as a choice's place, or null. */
export function choiceKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !/^[1-9]$/.test(event.key)) return null;
  return Number(event.key) - 1;
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** What became of a request that is no longer open, in his words. */
export function outcomeText(request: InteractionView): string {
  const choice = request.answer?.choice;
  switch (request.status) {
    case 'answered':
      if (request.browser)
        return request.answer?.via === 'panel'
          ? 'You answered it in Brave.'
          : request.browser.handover
            ? 'You did it. Ava went on.'
            : 'You allowed it once.';
      if (choice === 'job') return 'You allowed it until Ava finished that answer.';
      return choice === 'always'
        ? 'You allowed it, always. Change it in Settings › Permissions.'
        : 'You allowed it once.';
    case 'denied':
      if (request.browser?.handover) return 'You stopped it.';
      return choice === 'wrong-codes' ? 'Closed after three wrong codes. Nothing was done.' : 'You said no.';
    case 'expired':
      return `Ran out at ${time(request.settledAt ?? request.expiresAt)}. Nothing was done.`;
    case 'withdrawn':
      if (request.browser) return 'This step is over: the task ended or moved on. Nothing was done from here.';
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

// The card counts down only near the end, so it stays quiet until it matters
export const COUNTDOWN_MS = 2 * 60_000;
export const HOLD_MS = 800;
// How long "Sent to Brave." stands before the card can be answered again
export const BROWSER_WAIT_MS = 12_000;

/** "Closes in 1:40" in the request's last two minutes, else null. */
export function closesIn(request: InteractionView, now: number): string | null {
  const left = request.expiresAt - now;
  if (request.status !== 'open' || left <= 0 || left > COUNTDOWN_MS) return null;
  const seconds = Math.ceil(left / 1000);
  return `Closes in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * What "Ask again" sends into the chat as his message: Ava then starts over and asks afresh. A fixed sentence: nothing
 * a model wrote (a task's title, a tool's name) may come back as his own words.
 */
export const ASK_AGAIN = 'Please try that again. Your last request ran out before I answered.';

/** A button that acts only when held: for what cannot be undone. Works with the mouse, touch, Enter and Space. */
function HoldButton({ disabled, onHeld, children }: { disabled: boolean; onHeld: () => void; children: string }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [holding, setHolding] = useState(false);
  // A screen reader or voice control activates a button with a click and cannot hold: it gets a second, plain step
  const [confirm, setConfirm] = useState(false);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (disabled || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      stop();
      onHeld();
    }, HOLD_MS);
  };
  useEffect(() => stop, []);
  const key = (event: { key: string; repeat: boolean; preventDefault: () => void }) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) start();
  };
  if (confirm) {
    return (
      <button type="button" className="primary" disabled={disabled} onClick={onHeld}>
        Confirm: {children.toLowerCase()}
      </button>
    );
  }
  return (
    <button
      type="button"
      className={`primary ask-card-hold${holding ? ' ask-card-holding' : ''}`}
      disabled={disabled}
      title="Press and hold for a moment"
      onPointerDown={event => {
        if (event.button === 0) start();
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={key}
      onKeyUp={stop}
      onBlur={stop}
      // A click with no pointer behind it (the keys above never make one) comes from assistive technology
      onClick={event => {
        if (event.detail === 0) setConfirm(true);
      }}>
      Hold to {children.toLowerCase()}
    </button>
  );
}

export function AskCard({
  request,
  onAnswer,
  onAskAgain,
  shortcut = false,
}: {
  request: InteractionView;
  // His click; false when the request had closed meanwhile
  onAnswer: (id: string, decision: AskDecision, note?: string) => Promise<boolean>;
  // "Ask again" on a request that ran out: sends his message into the chat (absent: not offered)
  onAskAgain?: (text: string) => void;
  // ⌘↵ allows it once: only the newest open card gets it, and never one that must be held
  shortcut?: boolean;
}) {
  // The clock, only while a countdown could show
  const [now, setNow] = useState(() => Date.now());
  const counting = request.status === 'open';
  useEffect(() => {
    if (!counting) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [counting]);
  // "Add note", opened by the small link beside Deny: sent with whichever answer he gives
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [asked, setAsked] = useState(false);
  const [sending, setSending] = useState(false);
  // He clicked, and Ava Brain's next read has not said so yet
  const [clicked, setClicked] = useState<AskDecision | 'closed' | null>(null);
  const [failed, setFailed] = useState(false);
  const approval = request.approval;
  const card = approval?.card;
  // A browser step's click is only passed on. If Brave has not said what became of it, the buttons come back
  const pending = Boolean(request.browser) && request.status === 'open' && clicked !== null;
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setClicked(null), BROWSER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  const open = request.status === 'open' && !clicked;
  const busy = useRef(false);
  const answer = async (decision: AskDecision) => {
    // One answer at a time, however fast the keys or clicks come
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setFailed(false);
    try {
      // His note goes with whatever he chose
      const settled = await onAnswer(request.id, decision, note.trim() || undefined);
      setClicked(settled ? decision : 'closed');
    } catch {
      // Ava Brain did not hear the click: the request still waits, so the buttons stay
      setFailed(true);
    }
    busy.current = false;
    setSending(false);
  };
  // ⌘↵ = Allow once, only while this window has the keyboard: typing in another app can never approve
  const root = useRef<HTMLDivElement>(null);
  const live = useRef(answer);
  live.current = answer;
  const choices = useRef(choicesFor(request));
  choices.current = choicesFor(request);
  const num = (decision: AskDecision) => {
    const place = choices.current.indexOf(decision);
    return place < 0 ? undefined : String(place + 1);
  };
  // A browser step (§3.5): the extension in Brave owns it. A sign-in or a code is his to do, never a key's
  const browser = request.browser;
  const keyed = Boolean(approval) && shortcut && open && !sending && !card?.hold && !browser;
  useEffect(() => {
    if (!keyed) return;
    const keys = (event: KeyboardEvent) => {
      const place = choiceKey(event);
      const allow = event.key === 'Enter' && event.metaKey;
      if ((!allow && place === null) || event.repeat || !document.hasFocus()) return;
      // Never while he types (a message, an edit, a note): there ⌘↵ is his text's own key
      const at = event.target instanceof HTMLElement ? event.target : null;
      if (event.isComposing) return;
      if (
        at &&
        (at.isContentEditable || at.closest('[role="textbox"]') || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))
      )
        return;
      // Only a card he can see whole
      // A card in a hidden page measures 0 × 0 at the top: that is not one he can see
      const box = root.current?.getBoundingClientRect();
      if (!box || !box.width || !box.height || root.current?.closest('[hidden]')) return;
      if (box.top < 0 || box.bottom > window.innerHeight) return;
      const decision = allow ? 'once' : choices.current[place ?? -1];
      if (!decision) return;
      event.preventDefault();
      void live.current(decision);
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [keyed]);
  if (!approval) return null;
  const [title, ...rest] = approval.action.split('\n');
  const inputs = rest.join('\n').trim();
  const done =
    request.status !== 'open'
      ? outcomeText(request)
      : clicked === 'closed'
        ? 'This ask is closed: it was answered or ran out.'
        : browser
          ? 'Sent to Brave.'
          : clicked === 'deny'
            ? 'You said no.'
            : clicked === 'always'
              ? 'You allowed it, always. Change it in Settings › Permissions.'
              : clicked === 'job'
                ? 'You allowed it until Ava finishes this answer.'
                : 'You allowed it once.';
  return (
    <div
      ref={root}
      className={`ask-card perm${open ? ' ask-card-open' : ''}`}
      role="group"
      aria-label="Ava asks before she does this"
      data-request={request.id}
      data-status={request.status}>
      {card ? (
        <>
          <div className="perm-head">
            <Icon icon={Hand} size={15} aria-hidden />
            <div className="ask-card-ask">{card.ask}</div>
            {open ? <span className="perm-tag">waits for you</span> : null}
          </div>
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
            {(card.facts ?? []).map(fact => (
              <Fragment key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </Fragment>
            ))}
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
          <div className="perm-head">
            <Icon icon={Hand} size={15} aria-hidden />
            <div className="ask-card-title">
              Ava asks before she does this: <strong>{title.replace(/, with:$/, '')}</strong>
            </div>
            {open ? <span className="perm-tag">waits for you</span> : null}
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
      {open && browser ? (
        <div className="ask-card-actions">
          {browser.canAnswer ? (
            <>
              {card?.hold ? (
                <HoldButton disabled={sending} onHeld={() => void answer('once')}>
                  Allow once
                </HoldButton>
              ) : (
                <button type="button" className="primary" disabled={sending} onClick={() => void answer('once')}>
                  {browser.handover ? 'I’ve done it' : 'Allow once'}
                </button>
              )}
              <button type="button" className="ghost" disabled={sending} onClick={() => void answer('deny')}>
                {browser.handover ? 'Stop' : 'Deny'}
              </button>
              <span className="muted ask-card-code">or answer in Ava’s panel in Brave</span>
            </>
          ) : (
            <span className="muted">Answer this in Ava’s panel in Brave.</span>
          )}
        </div>
      ) : open ? (
        <div className="ask-card-actions perm-opts">
          {card?.hold ? (
            <HoldButton disabled={sending} onHeld={() => void answer('once')}>
              Allow once
            </HoldButton>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={sending}
              data-num={keyed ? num('once') : undefined}
              aria-keyshortcuts={keyed ? `Meta+Enter ${num('once')}` : undefined}
              onClick={() => void answer('once')}>
              Allow once
            </button>
          )}
          {approval.canJob ? (
            <button
              type="button"
              disabled={sending}
              data-num={keyed ? num('job') : undefined}
              aria-keyshortcuts={keyed ? num('job') : undefined}
              title="This and the like of it, until Ava finishes this answer"
              onClick={() => void answer('job')}>
              Allow for this job
            </button>
          ) : null}
          {approval.canAlways ? (
            <button
              type="button"
              disabled={sending}
              data-num={keyed ? num('always') : undefined}
              aria-keyshortcuts={keyed ? num('always') : undefined}
              onClick={() => void answer('always')}>
              {approval.alwaysScope ? `Always allow on ${approval.alwaysScope}` : 'Always allow'}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost"
            disabled={sending}
            data-num={keyed ? num('deny') : undefined}
            aria-keyshortcuts={keyed ? num('deny') : undefined}
            onClick={() => void answer('deny')}>
            Deny
          </button>
          {noting ? null : (
            <button
              type="button"
              className="link ask-card-note-link"
              disabled={sending}
              onClick={() => setNoting(true)}>
              Add note
            </button>
          )}
          <span className="muted ask-card-code">
            {closesIn(request, now) ? <span className="ask-card-countdown">{closesIn(request, now)}</span> : null}
            {closesIn(request, now) && approval.code ? ' · ' : null}
            {keyed ? <span className="ask-card-keys">Keys 1–{choices.current.length} · ⌘↵ allows once · </span> : null}
            {approval.code ? `or type YES ${approval.code}` : null}
          </span>
          {noting ? (
            <input
              className="ask-card-note"
              type="text"
              maxLength={200}
              value={note}
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              aria-label="A note for Ava, sent with your answer"
              placeholder="A note for Ava, then choose above"
              onChange={event => setNote(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                setNoting(false);
                setNote('');
              }}
            />
          ) : null}
        </div>
      ) : (
        <div className="muted ask-card-done">
          {done}
          {request.answer?.note ? ` Your note: “${request.answer.note}”` : null}
          {request.status === 'expired' && onAskAgain && !asked ? (
            <>
              {' '}
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setAsked(true);
                  onAskAgain(ASK_AGAIN);
                }}>
                Ask again
              </button>
            </>
          ) : null}
        </div>
      )}
      {open && failed ? (
        <div className="muted ask-card-done" role="alert">
          {browser
            ? 'That did not reach Ava Brain. Try again, or answer in Brave.'
            : 'That did not reach Ava Brain. Try again, or type the code.'}
        </div>
      ) : null}
    </div>
  );
}
