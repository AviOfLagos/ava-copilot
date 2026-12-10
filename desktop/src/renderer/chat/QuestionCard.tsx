import { useEffect, useId, useRef, useState } from 'react';
import type { InteractionView, QuestionAnswer } from '@protocol';
import { closesIn } from './AskCard';

/**
 * Ava's question in a window chat (docs/agent-ui/spec.md §3.3): one to four questions, shown one at a time, each with
 * choices and "Other". He answers with Submit, or skips. The words are a model's: shown as plain text only. Amber: it
 * waits for his click.
 */

export type QuestionReply = { skip: true } | { skip: false; answers: QuestionAnswer[] };

interface Pick {
  picked: number[];
  // "Other" is ticked, with these words
  other: boolean;
  text: string;
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Whether one question has an answer: a choice, or "Other" with words in it. */
export const answered = (pick: Pick): boolean => pick.picked.length > 0 || (pick.other && pick.text.trim().length > 0);

/** What the window sends for his picks. */
export const replyOf = (picks: Pick[]): QuestionAnswer[] =>
  picks.map(pick => ({
    picked: [...pick.picked].sort((a, b) => a - b),
    ...(pick.other && pick.text.trim() ? { other: pick.text.trim() } : {}),
  }));

/** His picks at the start: the first choice only where Ava marked it as the one she would pick. */
export const startPicks = (request: InteractionView): Pick[] =>
  (request.question?.questions ?? []).map(item => ({
    picked: item.recommended && !item.multiSelect ? [0] : [],
    other: false,
    text: '',
  }));

/** What became of a question that is no longer open. */
export function questionOutcome(request: InteractionView): string {
  switch (request.status) {
    case 'answered':
      return 'You answered.';
    case 'skipped':
      return 'You skipped this.';
    case 'expired':
      return `Ran out at ${time(request.settledAt ?? request.expiresAt)}. Ava went on without an answer.`;
    default:
      return 'Ava stopped before you answered.';
  }
}

export function QuestionCard({
  request,
  onAnswer,
}: {
  request: InteractionView;
  // False when Ava Brain no longer waits for it, or the answer did not fit
  onAnswer: (id: string, reply: QuestionReply) => Promise<boolean>;
}) {
  const name = useId();
  const [picks, setPicks] = useState(() => startPicks(request));
  const [at, setAt] = useState(0);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = useRef(false);
  // Moving between questions puts the keyboard, and a screen reader, on the new one
  const legend = useRef<HTMLLegendElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) legend.current?.focus();
    moved.current = true;
  }, [at]);
  const question = request.question;
  if (!question) return null;
  const { questions } = question;
  const open = request.status === 'open' && !done;
  const send = async (reply: QuestionReply) => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setFailed(null);
    try {
      const settled = await onAnswer(request.id, reply);
      if (settled) setDone(reply.skip ? 'You skipped this.' : 'You answered.');
      else setFailed('Ava did not take that answer. If you typed your own, pick a choice instead, or skip.');
    } catch {
      setFailed('That did not reach Ava Brain. Try again.');
    }
    busy.current = false;
    setSending(false);
  };
  if (!open) {
    return (
      <div className="ask-card question-card" role="group" aria-label="Ava’s question" data-request={request.id}>
        <ul className="question-card-answers">
          {questions.map((item, index) => {
            const given = question.answers?.[index];
            const said = given ? [...given.picked, ...(given.other ? [given.other] : [])].join(', ') : null;
            return (
              <li key={index}>
                <span className="muted">{item.question}</span>
                {said ? <strong> {said}</strong> : null}
              </li>
            );
          })}
        </ul>
        <div className="muted ask-card-done">{done ?? questionOutcome(request)}</div>
      </div>
    );
  }
  const item = questions[at];
  const pick = picks[at];
  const change = (next: Partial<Pick>) =>
    setPicks(current => current.map((old, index) => (index === at ? { ...old, ...next } : old)));
  const toggle = (index: number) => {
    if (!item.multiSelect) return change({ picked: [index], other: false });
    change({ picked: pick.picked.includes(index) ? pick.picked.filter(i => i !== index) : [...pick.picked, index] });
  };
  const last = at === questions.length - 1;
  const type = item.multiSelect ? 'checkbox' : 'radio';
  const title = `${name}-title`;
  // After outside content he types nothing into the card
  const offersOther = !question.fromOutside;
  return (
    <div
      className="ask-card ask-card-open question-card"
      role="group"
      aria-labelledby={title}
      data-request={request.id}
      data-status="open">
      <div className="question-card-top">
        <span className="question-card-mark">Needs your input</span>
        <span className="question-card-chip">{item.header}</span>
        {questions.length > 1 ? (
          <span className="muted question-card-step">
            Question {at + 1} of {questions.length}
          </span>
        ) : null}
      </div>
      <fieldset className="question-card-set" disabled={sending}>
        <legend id={title} className="ask-card-ask" tabIndex={-1} ref={legend}>
          {item.question}
        </legend>
        {item.multiSelect ? <div className="muted">Pick any that fit.</div> : null}
        {item.options.map((option, index) => (
          <label key={index} className="question-card-option">
            <input
              type={type}
              name={`${name}-${at}`}
              checked={pick.picked.includes(index)}
              onChange={() => toggle(index)}
            />
            <span>
              <span className="question-card-label">
                {option.label}
                {index === 0 && item.recommended ? <span className="muted"> (recommended)</span> : null}
              </span>
              {option.description ? <span className="muted question-card-about">{option.description}</span> : null}
            </span>
          </label>
        ))}
        {offersOther ? (
          <label className="question-card-option">
            <input
              type={type}
              name={`${name}-${at}`}
              checked={pick.other}
              onChange={() => change(item.multiSelect ? { other: !pick.other } : { other: true, picked: [] })}
            />
            <span>
              <span className="question-card-label">Other</span>
              {pick.other ? (
                <textarea
                  className="question-card-other"
                  rows={2}
                  maxLength={500}
                  value={pick.text}
                  // eslint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus
                  aria-label="Your own answer"
                  placeholder="Your own answer"
                  onChange={event => change({ text: event.target.value })}
                />
              ) : null}
            </span>
          </label>
        ) : null}
      </fieldset>
      <div className="muted ask-card-why">
        {question.fromOutside
          ? 'This chat read outside content before Ava asked, so you can only pick or skip. Ava never asks for passwords or codes here.'
          : 'Ava never asks for passwords or codes here.'}
      </div>
      <div className="ask-card-actions">
        {at > 0 ? (
          <button type="button" disabled={sending} onClick={() => setAt(at - 1)}>
            Back
          </button>
        ) : null}
        {last ? (
          <button
            type="button"
            className="primary"
            disabled={sending || !picks.every(answered)}
            onClick={() => void send({ skip: false, answers: replyOf(picks) })}>
            Submit
          </button>
        ) : (
          <button type="button" className="primary" disabled={sending || !answered(pick)} onClick={() => setAt(at + 1)}>
            Next
          </button>
        )}
        <button
          type="button"
          className="ghost"
          disabled={sending}
          title="Ava carries on with what she has, or stops and says what is left"
          onClick={() => void send({ skip: true })}>
          Skip
        </button>
        <span className="muted ask-card-code">
          {closesIn(request, Date.now()) ?? 'If you skip, Ava goes on without it or says what is left.'}
        </span>
      </div>
      {failed ? (
        <div className="muted ask-card-done" role="alert">
          {failed}
        </div>
      ) : null}
    </div>
  );
}
