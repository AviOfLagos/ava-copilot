import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { QuestionAnswer, QuestionView } from '@protocol';
import { words } from '../permissions/card';
import type { InteractionsStore } from './store';

/**
 * Questions Ava puts to him as a card (docs/agent-ui/spec.md §3.3): one to four, each with two to four choices, and
 * "Other" added here, never by the model. Only his click in the window answers one; Ava has no tool that can. The
 * words on the card are a model's: shown as plain text, and never allowed to ask for a secret.
 */

// What the model gives the `ask_avi` tool
export const askAviInput = z.object({
  questions: z
    .array(
      z.object({
        header: z.string().min(1).max(12).describe('A chip of at most 12 characters, e.g. "Dentist"'),
        question: z.string().min(3).max(200).describe('One plain question, ending with "?"'),
        multiSelect: z.boolean().default(false).describe('True when he may pick more than one'),
        recommended: z.boolean().default(false).describe('True when the first option is the one you would pick'),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(60).describe('1 to 5 words'),
              description: z.string().max(140).default('').describe('One short line: what picking it means'),
            }),
          )
          .min(2)
          .max(4)
          .describe('2 to 4 choices that differ. Never add "Other": the card adds it'),
      }),
    )
    .min(1)
    .max(4),
});
export type AskAviInput = z.infer<typeof askAviInput>;

export type QuestionResult =
  | { status: 'answered'; answers: { question: string; picked: string[]; other?: string }[] }
  | { status: 'skipped' }
  | { status: 'expired' }
  // #434: he did not answer within the turn. The card stays open; his answer, whenever it comes, starts the chat's
  // next turn. The model is told to end this turn waiting for him
  | { status: 'parked'; note: string }
  | { status: 'unavailable'; reason: string };

// As an approval: ten minutes, and no longer than the turn that asked. Then it parks (#434) instead of ending the task
export const QUESTION_MS = 10 * 60_000;
// A parked card stays open this long (a week): Inbox and Home list it as waiting for him meanwhile
export const PARK_MS = 7 * 24 * 60 * 60_000;
// The turn needs a moment after the card parks to say it is waiting
const PARK_BEFORE_END_MS = 30_000;
export const PARKED_NOTE =
  'He has not answered yet, and the card stays open in this chat. When he answers, however late, this chat carries on from his answer. End this turn now: say in one short line that you are waiting for his answer, and do nothing that depends on it.';
const WAITING_MAX = 5;
export const OTHER_MAX = 500;
// The window reads its open chat several times a second: this long without a read and no one is looking
export const SEEN_MS = 15_000;

// A question may never fish for a secret: those go in the vault, typed by him where they are used
const SECRET =
  /\b(pass ?words?|pass ?codes?|pass ?phrases?|otps?|cvv|cvc|(security|verification|login|sign[- ]?in|sms|2fa|2[- ]step|one[- ]time|auth\w*|\d[- ]digit) ?codes?|(card|account|routing|social security|passport|national id|bvn|nin) ?(numbers?|no\.?|details)|credit card|ssn|(api|secret|private|access) ?keys?|seed (phrases?|words)|mnemonic|recovery (phrases?|codes?)|maiden name|pins?|tokens?|secrets?|credentials?|log ?in details|contrase[nñ]a|mot de passe|passwort|senha)\b/i;
// Ordinary phrases that hold one of those words and ask for nothing ("pin this chat", "tokens under 4k"): taken out
// before the check. Everything else with the word in it is refused: the list allows, it never decides a refusal
const HARMLESS =
  /\bpin (this|that|it|the (chat|note|message|tab))\b|\b(under|over|fewer|more|max|input|output) tokens?\b|\btokens? (limit|budget|count|usage|under|over)\b|\bsecret santa\b/gi;
// A word that mixes alphabets (Latin with Cyrillic or Greek) is written to look like another word
const MIXED = /(?=[\p{L}]*\p{Script=Latin})(?=[\p{L}]*[\p{Script=Cyrillic}\p{Script=Greek}])[\p{L}]+/u;

// The same with the spaces and marks taken out ("p-a-s-s w.o.r.d"): only words long enough not to turn up by chance
const SECRET_SQUASHED =
  /password|passcode|passphrase|verificationcode|securitycode|onetimecode|cardnumber|accountnumber|apikey|secretkey|privatekey|seedphrase|recoveryphrase|recoverycode/;

/** Whether words, as the card would show them, ask for a secret. Best effort: the card has its own rules too. */
export function asksSecret(shown: string): boolean {
  // What `visible()` wrote out as \\u{..} was put there to hide or split a word
  const plain = shown.replace(/\\u\{[0-9a-f]+\}/g, '').toLowerCase();
  if (MIXED.test(plain) || SECRET_SQUASHED.test(plain.replace(/[^\p{L}\p{N}]/gu, ''))) return true;
  // The words are never changed before they are checked. A match is let go only when it lies wholly inside one of
  // the harmless phrases; any other match refuses
  const harmless = [...plain.matchAll(HARMLESS)].map(found => [found.index, found.index + found[0].length]);
  for (const found of plain.matchAll(new RegExp(SECRET.source, 'gi'))) {
    const from = found.index;
    const to = from + found[0].length;
    if (!harmless.some(([start, end]) => from >= start && to <= end)) return true;
  }
  return false;
}

/** Why these questions may not be asked, or null. */
export function refusal(input: AskAviInput): string | null {
  // Checked on the very words the card shows, not on what the model sent
  const all = cardQuestions(input).flatMap(item => [
    item.header,
    item.question,
    ...item.options.flatMap(option => [option.label, option.description]),
  ]);
  if (all.some(asksSecret))
    return 'A question may not ask him for a password, a code, a key or a card or ID number. He keeps those in Settings › Keys; say what you need and he will add it there.';
  for (const item of input.questions) {
    const labels = item.options.map(option => words(option.label, 60).toLowerCase());
    if (new Set(labels).size !== labels.length) return 'Two choices of one question read the same.';
    if (labels.some(label => !label || /^other\b(?!\s+\p{L}{3,})/u.test(label)))
      return 'Leave "Other" out and give every choice a label: the card adds Other itself.';
  }
  return null;
}

/** The card's questions, with every word made plain text that cannot pass for the card's own. */
export function cardQuestions(input: AskAviInput): QuestionView['questions'] {
  return input.questions.map(item => ({
    header: words(item.header, 12),
    question: words(item.question, 200),
    multiSelect: item.multiSelect,
    recommended: item.recommended,
    options: item.options.map(option => ({
      label: words(option.label, 60),
      description: words(option.description, 140),
    })),
  }));
}

/** His click as the model is told it, or null when it does not answer every question. */
export function answersOf(
  questions: QuestionView['questions'],
  answers: QuestionAnswer[],
  // After outside content there is no "Other": he picks from the choices or skips, and types nothing into the card
  noOther = false,
): { question: string; picked: string[]; other?: string }[] | null {
  if (answers.length !== questions.length) return null;
  const out: { question: string; picked: string[]; other?: string }[] = [];
  for (const [at, item] of questions.entries()) {
    const answer = answers[at];
    const picked = [...new Set(answer.picked)];
    if (picked.some(index => !Number.isInteger(index) || index < 0 || index >= item.options.length)) return null;
    const other = (answer.other ?? '').trim().slice(0, OTHER_MAX);
    if (other && noOther) return null;
    if (!picked.length && !other) return null;
    // One choice, unless the question takes several: his own words count as one
    if (!item.multiSelect && picked.length + (other ? 1 : 0) > 1) return null;
    out.push({
      question: item.question,
      picked: picked.sort((a, b) => a - b).map(index => item.options[index].label),
      ...(other ? { other } : {}),
    });
  }
  return out;
}

/** His answer to a parked card, as his message to the chat, so the task carries on from it. */
export function lateAnswerText(
  result:
    { status: 'answered'; answers: { question: string; picked: string[]; other?: string }[] } | { status: 'skipped' },
): string {
  if (result.status === 'skipped') return 'I skipped your question. Carry on with what you have, or say what is left.';
  const lines = result.answers.map(answer => {
    const said = [...answer.picked, ...(answer.other ? [answer.other] : [])].join('; ');
    return `${answer.question} ${said}`;
  });
  return `My answer to your question:\n${lines.join('\n')}`;
}

interface Parked {
  conversation: string;
  questions: QuestionView['questions'];
  // Whether the turn had read outside content when it parked: then he picks from the choices, no own words
  noOther: boolean;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Waiting {
  // Whether the turn has read outside content, asked at the time of his click
  tainted: () => boolean;
  conversation: string;
  questions: QuestionView['questions'];
  resolve: (result: QuestionResult) => void;
}

export class Questions {
  private readonly waiting = new Map<string, Waiting>();
  // Cards whose turn ended before he answered (#434): his answer starts the chat's next turn
  private readonly parked = new Map<string, Parked>();
  // When a window that can draw the card last read each chat
  private readonly shown = new Map<string, number>();
  private readonly now: () => number;
  private readonly id: () => string;

  constructor(
    private readonly deps: {
      store: Pick<InteractionsStore, 'openedQuestion' | 'settledQuestion'> &
        Partial<Pick<InteractionsStore, 'parkedQuestion' | 'parkedQuestions'>>;
      // His answer to a parked card, as his words to its chat (#434). Without it a card that runs out expires
      // `own`: only what he typed himself (the card's words are the model's); `tainted`: asked after outside content
      resume?: (conversation: string, text: string, late: { own: string; tainted: boolean }) => void;
      now?: () => number;
      id?: () => string;
    },
  ) {
    this.now = deps.now ?? Date.now;
    this.id = deps.id ?? (() => `int_${randomBytes(10).toString('hex')}`);
    // Cards parked before Ava Brain started again are still his to answer
    if (deps.resume)
      for (const kept of deps.store.parkedQuestions?.() ?? [])
        this.keepParked(
          kept.id,
          kept.chatId,
          kept.question.questions,
          Boolean(kept.question.fromOutside),
          kept.expiresAt,
        );
  }

  /** A deleted chat's parked cards go with it: no late answer can start a turn there. */
  dropChat(conversation: string): void {
    for (const [id, item] of this.parked) {
      if (item.conversation !== conversation) continue;
      if (item.timer) clearTimeout(item.timer);
      this.parked.delete(id);
    }
  }

  /** Parked cards (tests, and the count of what waits). */
  parkedCount(): number {
    return this.parked.size;
  }

  private keepParked(
    id: string,
    conversation: string,
    questions: QuestionView['questions'],
    noOther: boolean,
    expiresAt: number,
  ): void {
    const left = expiresAt - this.now();
    if (left <= 0) {
      this.settle(id, { status: 'expired' });
      return;
    }
    const timer = setTimeout(() => {
      if (this.parked.delete(id)) this.settle(id, { status: 'expired' });
    }, left);
    timer.unref?.();
    this.parked.set(id, { conversation, questions, noOther, expiresAt, timer });
  }

  private settle(id: string, kept: Parameters<InteractionsStore['settledQuestion']>[1]): void {
    try {
      this.deps.store.settledQuestion(id, kept);
    } catch {
      // The card may show it open until Ava Brain starts again
    }
  }

  /** Puts the questions to him in a window chat and waits for his click, the end of the turn, or ten minutes. */
  async ask(
    conversation: string,
    input: AskAviInput,
    // The turn itself, not a copy: whether it has read outside content is asked again when he answers
    turn: { signal: AbortSignal; deadline: number; tainted?: boolean },
  ): Promise<QuestionResult> {
    if (!/^dc_/.test(conversation))
      return { status: 'unavailable', reason: 'Question cards show in the Ava window only. Ask him in words.' };
    // No window that can draw the card has this chat open: a card no one sees would only hold the answer up
    if (this.now() - (this.shown.get(conversation) ?? -Infinity) > SEEN_MS)
      return { status: 'unavailable', reason: 'His Ava window is not showing this chat. Ask him in words.' };
    const refused = refusal(input);
    if (refused) return { status: 'unavailable', reason: refused };
    if (turn.signal.aborted) return { status: 'expired' };
    if (this.waiting.size >= WAITING_MAX)
      return { status: 'unavailable', reason: 'Too many questions are waiting for him already.' };
    const parks = Boolean(this.deps.resume && this.deps.store.parkedQuestion);
    // A card that parks leaves the turn time to say it waits
    const until = Math.min(this.now() + QUESTION_MS, turn.deadline - (parks ? PARK_BEFORE_END_MS : 0));
    if (until - this.now() < 60_000)
      return { status: 'unavailable', reason: 'Too little time is left in this turn to ask him.' };
    const id = this.id();
    const questions = cardQuestions(input);
    try {
      this.deps.store.openedQuestion({
        id,
        chatId: conversation,
        questions,
        fromOutside: Boolean(turn.tainted),
        createdAt: this.now(),
        expiresAt: until,
      });
    } catch {
      // No record, no card: he could never answer it
      return { status: 'unavailable', reason: 'The question could not be shown to him. Ask him in words.' };
    }
    return new Promise<QuestionResult>(resolve => {
      const close = (result: QuestionResult, kept: Parameters<InteractionsStore['settledQuestion']>[1]) => {
        if (!this.waiting.delete(id)) return;
        turn.signal.removeEventListener('abort', stop);
        clearTimeout(timer);
        try {
          this.deps.store.settledQuestion(id, kept);
        } catch {
          // The card may show it open until Ava Brain starts again; his answer still reaches Ava
        }
        resolve(result);
      };
      const stop = () => close({ status: 'expired' }, { status: 'withdrawn' });
      const runOut = () => {
        if (!parks || !this.waiting.has(id)) return close({ status: 'expired' }, { status: 'expired' });
        // #434: the card stays open; the turn ends waiting for him, and his answer starts the next one
        const expiresAt = this.now() + PARK_MS;
        try {
          this.deps.store.parkedQuestion!(id, expiresAt);
        } catch {
          return close({ status: 'expired' }, { status: 'expired' });
        }
        this.waiting.delete(id);
        turn.signal.removeEventListener('abort', stop);
        this.keepParked(id, conversation, questions, Boolean(turn.tainted), expiresAt);
        resolve({ status: 'parked', note: PARKED_NOTE });
      };
      const timer = setTimeout(runOut, until - this.now());
      timer.unref?.();
      turn.signal.addEventListener('abort', stop, { once: true });
      this.waiting.set(id, {
        tainted: () => Boolean(turn.tainted),
        conversation,
        questions,
        resolve: result =>
          close(
            result,
            result.status === 'answered'
              ? {
                  status: 'answered',
                  // His own words went to Ava and are in her answer: the card keeps only that he gave some
                  answers: result.answers.map(answer => ({
                    question: answer.question,
                    picked: answer.picked,
                    ...(answer.other ? { other: 'your own answer' } : {}),
                  })),
                }
              : { status: 'skipped' },
          ),
      });
    });
  }

  /** A window that draws question cards has just read this chat. */
  seen(conversation: string): void {
    if (this.shown.size > 200) this.shown.clear();
    this.shown.set(conversation, this.now());
  }

  /** His click on the card: his answers, or Skip. False when the card is closed or the answers do not fit it. */
  answer(
    conversation: string,
    id: string,
    reply: { skip: true } | { skip: false; answers: QuestionAnswer[] },
  ): boolean {
    const item = this.waiting.get(id);
    if (!item) return this.answerParked(conversation, id, reply);
    if (item.conversation !== conversation) return false;
    if (reply.skip) {
      item.resolve({ status: 'skipped' });
      return true;
    }
    const answers = answersOf(item.questions, reply.answers, item.tainted());
    if (!answers) return false;
    item.resolve({ status: 'answered', answers });
    return true;
  }

  /** His click on a card whose turn already ended: the card closes, and his answer goes to the chat as his words. */
  private answerParked(
    conversation: string,
    id: string,
    reply: { skip: true } | { skip: false; answers: QuestionAnswer[] },
  ): boolean {
    const item = this.parked.get(id);
    if (!item || item.conversation !== conversation || !this.deps.resume) return false;
    if (item.expiresAt <= this.now()) {
      this.parked.delete(id);
      if (item.timer) clearTimeout(item.timer);
      this.settle(id, { status: 'expired' });
      return false;
    }
    let text: string;
    let own = '';
    if (reply.skip) {
      this.settle(id, { status: 'skipped' });
      text = lateAnswerText({ status: 'skipped' });
    } else {
      const answers = answersOf(item.questions, reply.answers, item.noOther);
      if (!answers) return false;
      this.settle(id, {
        status: 'answered',
        answers: answers.map(answer => ({
          question: answer.question,
          picked: answer.picked,
          ...(answer.other ? { other: 'your own answer' } : {}),
        })),
      });
      text = lateAnswerText({ status: 'answered', answers });
      own = answers.flatMap(answer => (answer.other ? [answer.other] : [])).join('\n');
    }
    this.parked.delete(id);
    if (item.timer) clearTimeout(item.timer);
    this.deps.resume(conversation, text, { own, tainted: item.noOther });
    return true;
  }
}
