import { useState } from 'react';
import type { PendingAskView } from '@protocol';

/**
 * Ava's ask in a window chat (docs/desktop-chat-parity.md, PR 2), as Claude Code's approval prompt: what she would do,
 * with its exact inputs, and his click: Allow once, Always allow (where the ask offers it), or Deny. Typing
 * "YES <code>" still works, as on WhatsApp. Amber: it waits for his click.
 */

const ASK = /^Ava asks before she does this:\n([\s\S]*?)\n\nReply YES (\d{4})\b/;

/** The action and code of an ask note, or null for any other note. */
export function parseAsk(text: string): { action: string; code: string } | null {
  const match = ASK.exec(text);
  return match ? { action: match[1], code: match[2] } : null;
}

export type AskDecision = 'once' | 'always' | 'deny';
const DONE: Record<AskDecision, string> = {
  once: 'You allowed it once.',
  always: 'You allowed it, always.',
  deny: 'You said no.',
};

export function AskCard({
  action,
  code,
  pending,
  working,
  onDecide,
}: {
  action: string;
  code: string;
  // The ask as Ava Brain has it waiting, null once it is answered or ran out, undefined while not yet read
  pending: PendingAskView | null | undefined;
  // The chat is working: an ask not yet read may still be waiting
  working: boolean;
  onDecide: (code: string, decision: AskDecision) => Promise<boolean>;
}) {
  const [done, setDone] = useState<AskDecision | 'closed' | null>(null);
  const [sending, setSending] = useState(false);
  const [title, ...rest] = action.split('\n');
  const inputs = rest.join('\n').trim();
  // Open only while Ava Brain has it waiting, or while the turn runs and the asks are not read yet
  const open = !done && (pending ? true : pending === undefined && working);
  const decide = async (decision: AskDecision) => {
    setSending(true);
    const settled = await onDecide(code, decision).catch(() => false);
    setSending(false);
    setDone(settled ? decision : 'closed');
  };
  return (
    <div className={`ask-card${open ? ' ask-card-open' : ''}`} role="group" aria-label="Ava asks before she does this">
      <div className="ask-card-title">
        Ava asks before she does this: <strong>{title.replace(/, with:$/, '')}</strong>
      </div>
      {inputs ? <pre className="ask-card-inputs">{inputs}</pre> : null}
      {open ? (
        <div className="ask-card-actions">
          <button type="button" className="primary" disabled={sending} onClick={() => void decide('once')}>
            Allow once
          </button>
          {pending?.canAlways ? (
            <button type="button" disabled={sending} onClick={() => void decide('always')}>
              Always allow
            </button>
          ) : null}
          <button type="button" className="ghost" disabled={sending} onClick={() => void decide('deny')}>
            Deny
          </button>
          <span className="muted ask-card-code">or type YES {code}</span>
        </div>
      ) : (
        <div className="muted ask-card-done">
          {done && done !== 'closed' ? DONE[done] : 'This ask is closed: it was answered or ran out.'}
          {done === 'always' ? ' Change it in Settings › Permissions.' : ''}
        </div>
      )}
    </div>
  );
}
