import { redact } from '../log';
import { TOOL_INPUT_MAX, TOOL_OUTPUT_MAX, TOOLS_PER_MESSAGE_MAX } from './store';
import type { ToolStep } from './store';

/**
 * What a window chat's turn is doing right now (docs/desktop-chat-parity.md): its words as they stream, and its tool
 * steps in the order they ran, so the window shows them as Claude Code does. In memory only: the finished answer is
 * kept in the chat's messages.
 */

export type LivePart = { kind: 'text'; text: string } | ({ kind: 'tool'; running: boolean } & ToolStep);

export interface LiveTurn {
  // Counts up on every change, so the window reads only when something moved
  version: number;
  startedAt: number;
  phase: 'thinking' | 'compacting' | 'answering';
  parts: LivePart[];
  // Waiting to try the model again (#212): which try is next, of how many, until when, and why
  retry?: LiveRetry | null;
}

export interface LiveRetry {
  attempt: number;
  of: number;
  until: number;
  why: 'rate-limit' | 'busy' | 'unreachable';
}

// The most text one live turn holds (the stored answer is capped elsewhere)
const LIVE_TEXT_MAX = 60_000;

export class LiveTurns {
  private readonly turns = new Map<string, LiveTurn>();

  start(conversation: string, at: number): LiveTurn {
    // Numbered from its start time, so a later turn never repeats a number the window last read
    const turn: LiveTurn = { version: at * 1000 + 1, startedAt: at, phase: 'thinking', parts: [] };
    this.turns.set(conversation, turn);
    return turn;
  }

  get(conversation: string): LiveTurn | null {
    return this.turns.get(conversation) ?? null;
  }

  end(conversation: string, turn: LiveTurn): void {
    if (this.turns.get(conversation) === turn) this.turns.delete(conversation);
  }
}

export function setRetry(turn: LiveTurn, retry: LiveRetry | null) {
  turn.retry = retry;
  turn.version += 1;
}

export function setPhase(turn: LiveTurn, phase: LiveTurn['phase']) {
  turn.phase = phase;
  turn.version += 1;
}

export function addText(turn: LiveTurn, text: string) {
  if (!text) return;
  const last = turn.parts.at(-1);
  const size = turn.parts.reduce((sum, part) => sum + (part.kind === 'text' ? part.text.length : 0), 0);
  if (size >= LIVE_TEXT_MAX) return;
  if (last?.kind === 'text') last.text += text;
  else turn.parts.push({ kind: 'text', text });
  turn.phase = 'answering';
  turn.version += 1;
}

export function toolStarted(turn: LiveTurn, id: string, name: string, input: unknown) {
  if (turn.parts.filter(part => part.kind === 'tool').length >= TOOLS_PER_MESSAGE_MAX) return;
  turn.parts.push({
    kind: 'tool',
    id,
    name,
    input: shortJson(input, TOOL_INPUT_MAX),
    output: '',
    ok: true,
    running: true,
  });
  turn.version += 1;
}

export function toolEnded(turn: LiveTurn, id: string, ok: boolean, output: unknown, auto = false) {
  const part = turn.parts.find(item => item.kind === 'tool' && item.id === id);
  if (!part || part.kind !== 'tool') return;
  part.running = false;
  if (auto) part.auto = true;
  part.ok = ok;
  part.output = shortJson(output, TOOL_OUTPUT_MAX);
  turn.version += 1;
}

/** The tool steps as they are kept with the answer. */
export function stepsOf(turn: LiveTurn): ToolStep[] {
  return turn.parts.flatMap(part =>
    part.kind === 'tool'
      ? [
          {
            id: part.id,
            name: part.name,
            input: part.input,
            output: part.output,
            ok: part.ok,
            ...(part.auto ? { auto: true } : {}),
          },
        ]
      : [],
  );
}

/** All the words said so far, for an answer that was stopped part way. */
export function textOf(turn: LiveTurn): string {
  return turn.parts
    .flatMap(part => (part.kind === 'text' ? [part.text] : []))
    .join('\n\n')
    .trim();
}

/** A value shown to him: JSON, shortened, with anything that looks like a key taken out. */
export function shortJson(value: unknown, max: number): string {
  let text: string;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value) ?? '';
    } catch {
      text = String(value);
    }
  }
  text = redact(text);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
