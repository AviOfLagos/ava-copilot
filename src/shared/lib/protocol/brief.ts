/**
 * Brief answers (#44): on by default, for Ava and every agent, in the browser and in Ava Brain. One text, so both
 * say the same; the switch is `briefAnswers` in the general settings record, which both sides share.
 */

export const BRIEF_ANSWERS_RULE =
  'Brief answers: lead with the answer itself. No preamble, no restating the question, no closing summary or offer of more help. At most about three sentences, unless the user asks for more or the task needs a list, code or a draft they asked for.';

// Said aloud: shorter still
export const BRIEF_SPOKEN_RULE = 'Spoken answers are shorter still: one or two short sentences.';

/** Whether brief answers are on in a general settings value (a missing or unreadable one: on, the default). */
export function briefAnswersOn(general: unknown): boolean {
  if (!general || typeof general !== 'object') return true;
  return (general as { briefAnswers?: unknown }).briefAnswers !== false;
}
