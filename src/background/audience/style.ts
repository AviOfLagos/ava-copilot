import type { ReplyStyle } from '@extension/storage';

/**
 * The reply style he accepts, learned from his own clicks: how long his approved replies are, whether they ask, and
 * whether they use emoji. Plain code he can read in the app ("2–3 short sentences, often a question, no emoji") and
 * reset. A later draft that fits it is pre-ticked in the plan; it is never sent on that alone where the platform's
 * rules need his tick (policy.ts).
 */

// Approved replies needed before the style says anything
export const STYLE_MIN_APPROVED = 3;
const SAMPLES_KEPT = 5;
const EMOJI = /\p{Extended_Pictographic}/u;

export const emptyStyle = (now: number): ReplyStyle => ({
  approved: 0,
  edited: 0,
  rejected: 0,
  minChars: 0,
  maxChars: 0,
  questionShare: 0,
  emoji: false,
  samples: [],
  resetAt: now,
});

/** The style after he approved a reply (`edited`: he changed the words first; the words are what he approved). */
export function learnApproved(style: ReplyStyle, text: string, edited: boolean): ReplyStyle {
  const length = text.trim().length;
  const first = style.approved === 0;
  const asks = text.includes('?') ? 1 : 0;
  return {
    ...style,
    approved: style.approved + 1,
    edited: style.edited + (edited ? 1 : 0),
    minChars: first ? length : Math.min(style.minChars, length),
    maxChars: first ? length : Math.max(style.maxChars, length),
    questionShare: (style.questionShare * style.approved + asks) / (style.approved + 1),
    emoji: first ? EMOJI.test(text) : style.emoji || EMOJI.test(text),
    samples: [text.trim(), ...style.samples.filter(sample => sample !== text.trim())].slice(0, SAMPLES_KEPT),
  };
}

export const learnRejected = (style: ReplyStyle): ReplyStyle => ({ ...style, rejected: style.rejected + 1 });

/**
 * Whether a draft fits what he has approved: enough approvals, more approved than turned down, about the same length
 * (a little slack each way), emoji only if he has used them, and not one of his edits away (an edit means the draft
 * was not right). A question is fine either way.
 */
export function fitsStyle(style: ReplyStyle, text: string): boolean {
  if (style.approved < STYLE_MIN_APPROVED) return false;
  if (style.rejected >= style.approved) return false;
  // Mostly edited means Ava's drafts are not there yet
  if (style.edited * 2 > style.approved) return false;
  const length = text.trim().length;
  if (length < Math.floor(style.minChars * 0.8) || length > Math.ceil(style.maxChars * 1.2)) return false;
  if (!style.emoji && EMOJI.test(text)) return false;
  return true;
}

/** The learned rule in one line, for the app. */
export function describeStyle(style: ReplyStyle): string {
  if (style.approved < STYLE_MIN_APPROVED) {
    const left = STYLE_MIN_APPROVED - style.approved;
    return `Still learning: approve ${left} more ${left === 1 ? 'reply' : 'replies'} and Ava pre-ticks the ones that fit.`;
  }
  const asks =
    style.questionShare >= 0.6
      ? 'usually ends with a question'
      : style.questionShare >= 0.3
        ? 'sometimes asks a question'
        : 'rarely asks a question';
  return `${style.minChars}–${style.maxChars} characters, ${asks}, ${style.emoji ? 'emoji allowed' : 'no emoji'}. From ${style.approved} approved (${style.edited} edited), ${style.rejected} turned down.`;
}
