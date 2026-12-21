/**
 * Spoken commands understood by meaning, not exact words (docs/team-plan.md §1, "Say it your way", #46). A small
 * classifier on the device, no model: it runs first and is sure about whole short commands ("give me a sec",
 * "push the reminder forward a bit"). When he addressed Ava and used a command word the patterns did not settle, it
 * says `unsure` with its best guess, and only then may the caller ask a model. Ordinary speech is never a command:
 * a long sentence, or a short one that is not built like an order, comes back null. No imports, so the desktop app
 * and the extension share the file.
 */

export type VoiceIntent = 'stop' | 'pause' | 'resume' | 'snooze' | 'skip' | 'quiet';

export interface IntentMatch {
  intent: VoiceIntent;
  // Settled by the patterns (true), or a guess for a model to confirm (false)
  sure: boolean;
  // For snooze: how long, when he said
  minutes?: number;
}

const NAME = '(?:(?:hey|ok|okay) )?(?:ava|eva)';
// Words that may open or close a command without changing it
const FILLER = '(?:(?:ok|okay|so|um|uh|well|right|now|please|just|for now|thanks|thank you|ava|eva|hey) )*';

// Whole-utterance patterns, tried in this order (the first that fits wins)
const PATTERNS: [VoiceIntent, RegExp][] = [
  [
    'quiet',
    /^(?:(?:be|go|stay|keep) quiet|quiet(?: down| mode| please)?|(?:do not|don't|dont) disturb(?: me)?|(?:do not|don't|dont) talk(?: for a while| anymore)?|mute(?: yourself| voice| the voice)?|shush|hush|keep it down|no more talking|stop talking for (?:a while|now)|stay silent|silence)$/,
  ],
  [
    'snooze',
    /^(?:snooze(?: it| that| this| the reminder| the alarm)?(?: for .+)?|(?:push|move|put) (?:the |that |this |it )?(?:reminder |alarm |it |that )?(?:forward|back|off|out|later)(?: a bit| a little| a while| by .+)?|remind me (?:again )?(?:later|in .+)|(?:not now|later) remind me(?: later)?|ask me again(?: later| in .+)?|bug me (?:again )?(?:later|in .+))$/,
  ],
  [
    'resume',
    /^(?:resume(?: it| that| talking)?|carry on|continue|go on|go ahead|keep going|keep talking|(?:let's|lets) (?:get )?back to (?:that|it|what you were saying)|get back to (?:that|it)|back to (?:that|it)|where were we|pick (?:it )?(?:back )?up(?: again)?|as you were|you can (?:go on|continue|carry on|talk again|speak again))$/,
  ],
  [
    'skip',
    /^(?:skip(?: it| that| this| this one| that one)?|next(?: one| please| item)?|(?:go to |on to )?the next one|move on|on to the next|never ?mind (?:that|this) one|(?:that's|thats) enough of (?:that|this) one)$/,
  ],
  [
    'pause',
    /^(?:pause(?: it| that| this| the voice| for a (?:moment|second|sec|bit))?|hold (?:that|it|this) (?:thought|there)|hang on to that)$/,
  ],
  [
    'stop',
    /^(?:stop(?: it| that| there| now| talking| speaking| reading| right there)?|(?:shut up|enough|(?:that's|thats|that is) enough|that will do|that'll do|okay enough|cut it out|hold on(?: a (?:sec|second|moment|minute|bit))?|hang on(?: a (?:sec|second|moment|minute|bit))?|wait(?: a (?:sec|second|moment|minute|bit))?|one (?:sec|second|moment|minute)|just a (?:sec|second|moment|minute)|give me a (?:sec|second|moment|minute|bit|breather|breath|chance)|let me (?:think|finish|speak|talk|get a word in)|let me finish(?: please)?|(?:hold|wait) (?:up|there)|hold your horses|one at a time|not so fast|that's not what i (?:said|meant)))$/,
  ],
];

// A command word with nothing else to go on: addressed to Ava, it is worth asking a model
const CUES: [RegExp, VoiceIntent][] = [
  [/\b(?:quiet|silent|mute|disturb)\b/, 'quiet'],
  [/\b(?:snooze|remind|reminder|postpone|delay)\b/, 'snooze'],
  [/\b(?:resume|continue|carry|back to)\b/, 'resume'],
  [/\b(?:skip|next)\b/, 'skip'],
  [/\bpause\b/, 'pause'],
  [/\b(?:stop|wait|hold|hang|enough|sec|second|moment)\b/, 'stop'],
];

const MAX_WORDS_UNADDRESSED = 7;
const MAX_WORDS_ADDRESSED = 14;

const NUMBERS: Record<string, number> = {
  a: 1,
  one: 1,
  two: 2,
  three: 3,
  five: 5,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  'forty five': 45,
  sixty: 60,
  hour: 60,
  'an hour': 60,
  'half an hour': 30,
};

function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "for ten minutes", "in 5 minutes", "by an hour": the minutes he named, if he did. */
function minutesIn(said: string): number | undefined {
  const half = said.match(/\b(half an hour|an hour)\b/);
  if (half) return NUMBERS[half[1]];
  const m = said.match(/\b(\d+|forty five|[a-z]+) (minutes?|mins?|hours?)\b/);
  if (!m) return undefined;
  const count = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBERS[m[1]];
  if (!count) return undefined;
  return /^h/.test(m[2]) ? count * 60 : count;
}

/** The command an utterance is, or null for ordinary talk. `nameWords` is what she answers to (default "Ava"). */
export function classifyIntent(text: string, nameWords: string[] = ['ava']): IntentMatch | null {
  let said = plain(text);
  if (!said) return null;
  const name = plain(nameWords.join(' '));
  const customName = name && name !== 'ava' ? new RegExp(`^(?:(?:hey|ok|okay) )?${name} `) : null;
  let addressed = false;
  for (const opener of [new RegExp(`^${NAME} `), customName]) {
    if (opener && opener.test(said)) {
      said = said.replace(opener, '');
      addressed = true;
    }
  }
  // "stop, Ava" / "give me a sec Ava"
  const tail = said.replace(new RegExp(` ${NAME}$`), '');
  if (tail !== said) {
    said = tail;
    addressed = true;
  }
  // Leading and trailing filler: "okay just give me a sec please"
  const bare = said
    .replace(new RegExp(`^${FILLER}`), '')
    .replace(/(?: (?:please|thanks|thank you|for now|now))+$/, '')
    .trim();
  const words = bare.split(' ').length;
  if (!bare || words > (addressed ? MAX_WORDS_ADDRESSED : MAX_WORDS_UNADDRESSED)) return null;
  for (const [intent, pattern] of PATTERNS) {
    if (pattern.test(bare)) {
      const minutes = intent === 'snooze' ? minutesIn(bare) : undefined;
      return minutes ? { intent, sure: true, minutes } : { intent, sure: true };
    }
  }
  if (!addressed) return null;
  for (const [cue, intent] of CUES) {
    if (cue.test(bare)) return { intent, sure: false };
  }
  return null;
}
