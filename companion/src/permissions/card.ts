import { toolInfo } from './store';
import type { AskCardView } from '@protocol';

/**
 * What a permission card says (docs/agent-ui/spec.md §3.2): the question as a plain sentence, what happens, where,
 * exactly what would be sent, and why Ava asks. All of it is made here in code from the tool and its inputs; a model
 * writes none of the sentences, and its inputs appear only as quoted data.
 */

// The most of a call's inputs a card shows whole; past this it says so and "always" is not offered
export const PAYLOAD_MAX = 20_000;

/** Why Ava asks: a fixed list, never a model's words. */
export const WHY = {
  send: 'Sending always needs your OK.',
  risky: 'Paying, deleting and sharing always need your OK.',
  web: 'This chat read outside content, so Ava checks with you.',
  cost: 'Another model can cost more than what this chat uses now, so Ava asks first.',
  repeat: 'This would run again without asking you each time.',
  rule: (label: string) => `You set “${label}” to Ask first.`,
  service: (tool: string, service: string) => `You set “${tool}” on ${service} to ask first.`,
} as const;

/** Tools whose step cannot be taken back: their card says so, and never offers more than Allow once. */
const FINAL = new Set(['forget', 'send_whatsapp', 'report_to_team']);

/** Whether "Always allow" may be offered for a tool at all: only for looking and for changes that can be undone. */
export function mayAlways(tool: string): boolean {
  const { kind } = toolInfo(tool);
  return (kind === 'read' || kind === 'change') && !FINAL.has(tool);
}

/**
 * Characters he cannot see (controls, direction marks, zero-width, tags) shown as what they are: what the card shows
 * is then exactly what he reads. A new line and a tab stay.
 */
export const visible = (text: string): string =>
  text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, char =>
    char === '\n' || char === '\t' ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`,
  );

// A short piece of a model's or a service's words, for inside a sentence: one line, no quote marks of its own
const host = (value: unknown): string => {
  try {
    return new URL(String(value)).host;
  } catch {
    return '';
  }
};

/** Tools whose Always is for one part only (a site), never the whole tool. */
export const SCOPED = new Set(['read_web_page']);

/**
 * What part of a tool an "Always allow" or "Allow for this job" covers, from the call's inputs: a page's site. Null:
 * the tool has no smaller part, so the answer covers the tool. The scope is also what he reads on the button.
 */
export function scopeOf(tool: string, input: unknown): string | null {
  if (!SCOPED.has(tool)) return null;
  return host((input as { url?: unknown } | null)?.url) || null;
}

/**
 * Whether "Allow for this job" may be offered: the like of this step goes ahead until Ava finishes the answer. Never
 * for a step that cannot be undone or reaches a person; a service's tool asks each time in its own code.
 */
export function mayJob(tool: string): boolean {
  // Reading a page or handing work to the browser brings outside content into the turn, which ends any such answer at
  // once: the button would promise what cannot happen, so those steps offer Allow once (and a site's Always) only
  return mayAlways(tool) && !SCOPED.has(tool);
}

export const words = (value: unknown, max = 80): string => {
  if (typeof value !== 'string') return '';
  // Every kind of quote mark becomes one that cannot close the sentence's own; letters that look blank are dropped
  const flat = visible(value.normalize('NFKC').replace(/\s+/g, ' ').trim())
    .replace(/[\p{Pi}\p{Pf}"\u201a\u201e\u301d-\u301f]/gu, '’')
    .replace(/[\u2800\u3164\u115f\u1160\uffa0]/g, '');
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

type Lines = Pick<AskCardView, 'ask' | 'effect' | 'where'>;
type Input = Record<string, unknown>;

const LINES: Record<string, (input: Input) => Lines> = {
  remember: () => ({
    ask: 'Allow Ava to keep this note about you?',
    effect: 'Adds one note to what she remembers. You can remove it later.',
    where: 'Her notes, on this Mac',
  }),
  forget: () => ({
    ask: 'Allow Ava to remove one of her notes?',
    effect: 'Removes the note.',
    where: 'Her notes, on this Mac',
  }),
  add_task: input => ({
    ask: words(input.title) ? `Allow Ava to add the task “${words(input.title)}”?` : 'Allow Ava to add a task?',
    effect: 'Adds it to your tasks in Ava. You can change or remove it.',
    where: 'Your tasks in Ava',
  }),
  set_task_status: input => ({
    ask: words(input.status, 20)
      ? `Allow Ava to mark a task “${words(input.status, 20)}”?`
      : 'Allow Ava to change a task?',
    effect: 'Changes a task she added. You can change it back.',
    where: 'Your tasks in Ava',
  }),
  give_ava_task: input => ({
    ask: words(input.title)
      ? `Allow Ava to give herself the job “${words(input.title)}”?`
      : 'Allow Ava to give herself a job?',
    effect: 'She does it later or on a schedule, on her own. You can stop it in Tasks.',
    where: 'Ava’s own jobs',
  }),
  use_browser: () => ({
    ask: 'Allow Ava to hand this to your browser?',
    effect: 'Your browser does it. Anything that sends there still waits for your click in its panel.',
    where: 'Your browser on this Mac',
  }),
  read_web_page: input => ({
    ask: host(input.url) ? `Allow Ava to open ${host(input.url)}?` : 'Allow Ava to open a web page?',
    effect: 'Only reads the page. Changes nothing.',
    where: host(input.url) || null,
  }),
};

function payloadOf(raw: string): Pick<AskCardView, 'payload' | 'payloadCut'> {
  const value = visible(raw);
  return value.length > PAYLOAD_MAX
    ? { payload: value.slice(0, PAYLOAD_MAX), payloadCut: true }
    : { payload: value, payloadCut: false };
}

/** The card of one of Ava's own tools, asked about at the gate. */
export function toolCard(tool: string, input: unknown, context: { tainted?: boolean; auto?: boolean }): AskCardView {
  const info = toolInfo(tool);
  const value = (input ?? {}) as Input;
  const lines: Lines = LINES[tool]?.(value) ?? {
    ask: `Allow Ava to ${lowerFirst(info.label)}?`,
    effect: info.kind === 'read' ? 'Only looks. Changes nothing.' : 'What happens: not known for this tool.',
    where: null,
  };
  const whole = JSON.stringify(value, null, 1);
  return {
    ...lines,
    final: FINAL.has(tool),
    // Removing something for good takes a held button, not a click
    ...(FINAL.has(tool) ? { hold: true } : {}),
    ...payloadOf(whole === '{}' ? '' : whole),
    // In Auto mode her own look-ups and changes go ahead unless the chat read outside content: then that is the reason
    why:
      context.auto && context.tainted && (info.kind === 'read' || info.kind === 'change')
        ? WHY.web
        : FINAL.has(tool)
          ? WHY.risky
          : WHY.rule(info.label),
  };
}

/** His words with a no, as the step's result: his, so they may guide what Ava does next. */
export const denyAnswer = (note: string, done = 'Nothing was done.') =>
  note ? `He did not allow it. He said: “${visible(note)}”. ${done}` : `He did not allow it. ${done}`;

const REPEATS: Record<string, string> = { daily: 'every day', weekdays: 'every weekday', weekly: 'every week' };

/** What Ava knows of the chat a cost card names: its title, and the model it uses now. */
export interface CostTarget {
  id: string;
  title: string;
  model: string;
}

/**
 * A cost card (docs/agent-ui/spec.md §3.6), or null when the call is not one: a step that costs more or repeats, on
 * a named target. Decided here from a fixed list; a model never decides that a step is free. Ava Brain keeps no
 * price list, so the cost line never names a number.
 */
export function costCard(tool: string, input: unknown, target?: CostTarget): AskCardView | null {
  const value = (input ?? {}) as Input;
  if (tool === 'switch_model') {
    const to = words(value.model, 60) || 'another model';
    // The chat by its title and the end of its id, so he can match it in the list
    const named = target ? `this chat “${words(target.title, 60)}” (${target.id.slice(-4)})` : 'this chat';
    return {
      ask: `Allow Ava to switch ${named} to ${to}?`,
      effect: 'From your next message this chat uses that model. You can change it back in the chat’s Model menu.',
      final: false,
      where: null,
      payload: '',
      payloadCut: false,
      why: WHY.cost,
      cost: true,
      facts: [
        { label: 'Change', value: `${target ? words(target.model, 60) : 'the model now'} → ${to}` },
        { label: 'Cost', value: 'It may cost more. Ava can’t tell how much.' },
      ],
    };
  }
  if (tool === 'give_ava_task' && typeof value.repeat === 'string' && REPEATS[value.repeat]) {
    const title = words(value.title);
    return {
      ask: `Allow Ava to run ${title ? `“${title}”` : 'a job'} ${REPEATS[value.repeat]}?`,
      effect: 'She does it on her own each time, without asking. You can stop it in Tasks.',
      final: false,
      where: 'Ava’s own jobs',
      ...payloadOf(JSON.stringify(value, null, 1)),
      why: WHY.repeat,
      cost: true,
      facts: [{ label: 'Cost', value: 'Each run uses your model. Ava can’t tell how much.' }],
    };
  }
  return null;
}

/** His words with a yes, added to the step's result: his, so they may guide what Ava does next. */
export const withNote = (result: unknown, note: string): unknown =>
  note && result && typeof result === 'object' && !Array.isArray(result)
    ? { ...result, he_said: visible(note) }
    : result;

/** A WhatsApp message, asked about with its exact words. `who` is his phonebook's name, never the model's. */
export function sendCard(who: string, text: string): AskCardView {
  return {
    ask: `Allow Ava to send this WhatsApp message to ${who}?`,
    effect: 'Sends it from your WhatsApp.',
    final: true,
    where: `WhatsApp, ${who}`,
    ...payloadOf(text),
    why: WHY.send,
  };
}

/** A report for Ava's public repo, asked about with the exact words that would be posted (docs/self-reports.md). */
export function reportCard(where: string, text: string): AskCardView {
  return {
    ask: 'Allow Ava to post this report to her team? Anyone on GitHub can read it.',
    effect: 'Posts it publicly on GitHub. Check that nothing private is in it.',
    final: true,
    where,
    ...payloadOf(text),
    why: WHY.send,
  };
}

/** A connected service's tool. What it does cannot be known from its name, so the card never reassures. */
export function serviceCard(tool: string, service: string, inputs: string): AskCardView {
  return {
    ask: `Allow Ava to use “${words(tool, 60)}” on ${words(service, 60)}?`,
    effect: 'What happens: not known for this service.',
    final: false,
    where: words(service, 60),
    ...payloadOf(inputs),
    why: WHY.service(words(tool, 60), words(service, 60)),
  };
}
