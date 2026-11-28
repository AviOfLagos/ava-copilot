import { randomBytes } from 'node:crypto';
import { KEYS_APP_SEEN_MS } from '@protocol';
import type { KeysAsk, KeysAskRequest, KeysEventRequest, KeysRun } from '@protocol';

/**
 * Ava Keys' live side in Ava Brain (#61): what agents ask Avi to do by hand, waiting for Done or "I can't" from the
 * app's Keys view, and the runs in progress. In memory only: a restart of Ava Brain drops an ask, and the Keys
 * process then falls back to its own dialog, as it does when the window stops asking while an ask waits.
 */

const ASKS_MAX = 20;
const RUNS_MAX = 30;
// One agent cannot push the others' runs out of the list
const RUNS_PER_AGENT = 5;
// A finished run stays in "live" this long, then only the log has it
const RUN_SHOWN_MS = 10 * 60_000;
// An answer is kept this long for a Keys process that asks again late
const ANSWER_KEPT_MS = 5 * 60_000;

type Answer = 'done' | 'cant' | 'timeout';

interface Asked extends KeysAsk {
  answer: Answer | null;
  answeredAt: number | null;
}

export class KeysDesk {
  private readonly asks = new Map<string, Asked>();
  private readonly runs = new Map<string, KeysRun>();
  private appSeenAt = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** The window asked Ava Brain something: it is open, so asks may go to it. */
  appSeen(): void {
    this.appSeenAt = this.now();
  }

  appOpen(): boolean {
    return this.appSeenAt > 0 && this.now() - this.appSeenAt < KEYS_APP_SEEN_MS;
  }

  private tidy(): void {
    const now = this.now();
    for (const [id, ask] of this.asks) {
      if (ask.answer === null && now > ask.until) {
        ask.answer = 'timeout';
        ask.answeredAt = now;
      }
      if (ask.answeredAt !== null && now - ask.answeredAt > ANSWER_KEPT_MS) this.asks.delete(id);
    }
    for (const [id, run] of this.runs) {
      if (run.state !== 'waiting' && now - run.at > RUN_SHOWN_MS) this.runs.delete(id);
    }
  }

  /** An agent's ask_human. Not shown (`shown` false) when the window is closed: the Keys process shows a dialog. */
  ask(request: Omit<KeysAskRequest, 'requestId'>): { id: string; shown: boolean } {
    this.tidy();
    if (!this.appOpen()) return { id: '', shown: false };
    const open = [...this.asks.values()].filter(ask => ask.answer === null);
    if (open.length >= ASKS_MAX) return { id: '', shown: false };
    const id = `ka_${randomBytes(9).toString('base64url')}`;
    this.asks.set(id, {
      id,
      agent: request.agent,
      purpose: request.purpose,
      steps: request.steps.map(step => step.text),
      at: this.now(),
      until: this.now() + request.timeoutSeconds * 1000,
      answer: null,
      answeredAt: null,
    });
    return { id, shown: true };
  }

  /** Where an ask stands, for the Keys process waiting on it. */
  wait(id: string): Answer | 'pending' | 'gone' {
    this.tidy();
    const ask = this.asks.get(id);
    if (!ask) return 'gone';
    if (ask.answer === null && !this.appOpen()) {
      // The window closed or was hidden: nobody sees it here, so the Keys process shows the dialog
      this.asks.delete(id);
      return 'gone';
    }
    return ask.answer ?? 'pending';
  }

  /** His click in the Keys view. False when that ask is no longer waiting. */
  answer(id: string, answer: 'done' | 'cant'): boolean {
    this.tidy();
    const ask = this.asks.get(id);
    if (!ask || ask.answer !== null) return false;
    ask.answer = answer;
    ask.answeredAt = this.now();
    return true;
  }

  /** A run's progress from the Keys process: waiting for Touch ID, then how it ended. */
  event(event: Omit<KeysEventRequest, 'requestId'>): void {
    this.tidy();
    this.runs.delete(event.id);
    this.runs.set(event.id, { ...event, at: this.now() });
    const own = [...this.runs.values()].filter(run => run.agent === event.agent);
    for (const run of own.slice(0, Math.max(0, own.length - RUNS_PER_AGENT))) this.runs.delete(run.id);
    while (this.runs.size > RUNS_MAX) this.runs.delete(this.runs.keys().next().value!);
  }

  /** What the Keys view shows now: asks still waiting, and runs live or just ended, newest first. */
  view(): { asks: KeysAsk[]; runs: KeysRun[] } {
    this.tidy();
    return {
      asks: [...this.asks.values()]
        .filter(ask => ask.answer === null)
        .map(({ answer: _answer, answeredAt: _answeredAt, ...ask }) => ask),
      runs: [...this.runs.values()].reverse(),
    };
  }
}
