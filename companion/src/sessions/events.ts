import { sessionEventSchema } from '@protocol';
import type { SessionEvent } from '@protocol';

/**
 * eve's session stream (stream version 27, NDJSON) as the protocol's session events.
 *
 * eve stores lines: an event line `{at, facts: [...]}` holds every event one state change made, and a progress record
 * `{progress}` holds one streamed delta. `startIndex` counts stored lines; transport records (`{"$eve": ...}`) are not
 * stored and do not count. The protocol keeps one position per event, so an event's index is
 * `line * PER_LINE + its place in the line`: a client that reconnects with cursor = index + 1 resumes in the middle of
 * a line without missing or repeating an event. Events the extension has no use for are skipped (their place still
 * counts). Later events leave things out (a merged delta names only its part, a settled call only its id), so a reader
 * maps the stream from its first line and sends only what is at or after its cursor. Shapes as recorded from eve 1.6.1 (src/__tests__/fixtures/eve-v27-approval.ndjson).
 */

type Data = Record<string, unknown>;

/** Room for the events of one stored line in a protocol index. A line never holds near this many. */
export const PER_LINE = 1000;

const text = (value: unknown, max = 100_000) => (typeof value === 'string' ? value.slice(0, max) : '');
const record = (value: unknown): Data => (value && typeof value === 'object' ? (value as Data) : {});

/**
 * What a stored line is: events, one progress record, or a transport record that is not part of the stream. A
 * `position` record (sent for an old v26 line with nothing to translate) stands for lines up to `next`.
 */
export type EveLine =
  | { kind: 'facts'; facts: Data[] }
  | { kind: 'progress'; progress: Data }
  | { kind: 'transport'; signal: string; next?: number };

export function classifyLine(raw: unknown): EveLine {
  const line = record(raw);
  if (typeof line.$eve === 'string')
    return {
      kind: 'transport',
      signal: line.$eve,
      ...(typeof line.next === 'number' && Number.isInteger(line.next) && line.next >= 0 ? { next: line.next } : {}),
    };
  if (line.progress && typeof line.progress === 'object') return { kind: 'progress', progress: record(line.progress) };
  return { kind: 'facts', facts: Array.isArray(line.facts) ? line.facts.map(record) : [] };
}

/**
 * Maps one session's stream, line by line from the first, remembering what later events leave out. A delta for a part
 * it never saw start is skipped (the finished text follows), and a call it never saw requested has tool ''.
 */
export class EveStreamMapper {
  private readonly runTurns = new Map<string, string>();
  private readonly parts = new Map<string, { kind: string; turnId: string }>();
  private readonly calls = new Map<string, { tool: string; input: unknown; turnId: string }>();
  private readonly usage = new Map<string, { inputTokens: number; outputTokens: number }>();
  private readonly hiddenCalls = new Set<string>();
  // A context change's kind, from its start (#327)
  private readonly contextKinds = new Map<string, string>();
  private openTurn: string | null = null;
  private idleSent = false;

  /** The protocol events of one stored line, `line` counted from the stream's first. */
  map(raw: unknown, line: number): SessionEvent[] {
    const parsed = classifyLine(raw);
    if (parsed.kind === 'transport') return [];
    const facts = parsed.kind === 'progress' ? [parsed.progress] : parsed.facts;
    const events: SessionEvent[] = [];
    facts.slice(0, PER_LINE).forEach((fact, place) => {
      const mapped = this.mapFact(fact, line * PER_LINE + place);
      if (mapped) events.push(mapped);
    });
    return events;
  }

  private turnOf(fact: Data): string {
    const scope = record(fact.scope);
    const data = record(fact.data);
    const runId = text(scope.runId, 200) || text(data.runId, 200);
    return text(scope.turnId, 100) || text(data.turnId, 100) || (runId ? (this.runTurns.get(runId) ?? '') : '');
  }

  private mapFact(fact: Data, index: number): SessionEvent | null {
    const data = record(fact.data);
    const scope = record(fact.scope);
    const runId = text(scope.runId, 200) || text(data.runId, 200);
    const turnId = this.turnOf(fact);
    if (runId && turnId) this.runTurns.set(runId, turnId);
    let mapped: SessionEvent | null = null;
    switch (fact.type) {
      case 'session.started':
        mapped = { type: 'session.started', index };
        break;
      case 'turn.started':
        this.openTurn = turnId;
        this.idleSent = false;
        mapped = { type: 'turn.started', index, turnId };
        break;
      case 'content.delta': {
        const partId = text(data.partId, 200);
        const known = this.parts.get(partId);
        const kind = text(data.kind, 40) || known?.kind || '';
        const partTurn = turnId || known?.turnId || '';
        if (partId && kind) this.parts.set(partId, { kind, turnId: partTurn });
        // Reasoning is not shown, and a part this reader never saw start is left to its finished text
        if (kind !== 'text' || !partTurn) return null;
        mapped = { type: 'message.delta', index, turnId: partTurn, text: text(data.delta) };
        break;
      }
      case 'content.completed':
        if (data.kind !== 'text') return null;
        mapped = { type: 'message', index, turnId, text: text(data.value), final: data.phase === 'reply' };
        break;
      case 'call.requested': {
        const capability = record(data.capability);
        const callId = text(data.callId, 200);
        const tool = text(capability.name, 200);
        this.calls.set(callId, { tool, input: data.input ?? null, turnId });
        // Calls the model never sees as its own work (eve's task controls, hidden tools) are not shown
        if (capability.kind === 'control' || capability.hidden === true) {
          this.hiddenCalls.add(callId);
          return null;
        }
        mapped = { type: 'tool.called', index, turnId, calls: [{ callId, tool, input: data.input ?? null }] };
        break;
      }
      case 'call.settled': {
        const callId = text(data.callId, 200);
        if (this.hiddenCalls.has(callId)) return null;
        const call = this.calls.get(callId);
        const error = record(data.error);
        mapped = {
          type: 'tool.result',
          index,
          turnId: turnId || call?.turnId || '',
          callId,
          tool: call?.tool ?? '',
          output: data.output ?? (data.error ? { error: text(error.message, 2000) || text(error.code, 200) } : null),
          status: text(data.outcome, 40) || 'completed',
        };
        break;
      }
      case 'interaction.opened': {
        const request = record(data.request);
        const callId = text(record(data.subject).callId, 200);
        const call = this.calls.get(callId);
        mapped = {
          type: 'approval.requested',
          index,
          turnId: turnId || call?.turnId || '',
          approvals: [
            {
              approvalId: text(data.interactionId, 200),
              callId,
              tool: call?.tool || text(request.kind, 200),
              input: call?.input ?? null,
              prompt: text(request.prompt, 1000),
            },
          ],
        };
        break;
      }
      case 'interaction.settled':
        mapped = {
          type: 'approval.resolved',
          index,
          turnId,
          resolutions: [{ approvalId: text(data.interactionId, 200), outcome: text(data.outcome, 40) }],
        };
        break;
      case 'turn.paused':
        mapped = { type: 'turn.waiting', index, turnId, on: 'input' };
        break;
      case 'usage.recorded': {
        const usage = record(data.usage);
        if (!turnId || typeof usage.inputTokens !== 'number' || typeof usage.outputTokens !== 'number') return null;
        const sum = this.usage.get(turnId) ?? { inputTokens: 0, outputTokens: 0 };
        this.usage.set(turnId, {
          inputTokens: sum.inputTokens + usage.inputTokens,
          outputTokens: sum.outputTokens + usage.outputTokens,
        });
        return null;
      }
      case 'turn.settled': {
        if (this.openTurn === turnId) this.openTurn = null;
        const outcome = data.outcome;
        if (outcome === 'cancelled') {
          mapped = { type: 'turn.cancelled', index, turnId };
        } else if (outcome === 'failed') {
          const error = record(data.error);
          mapped = {
            type: 'turn.failed',
            index,
            turnId,
            message: text(error.message, 2000) || 'The turn failed.',
          };
        } else {
          const usage = this.usage.get(turnId);
          mapped = { type: 'turn.completed', index, turnId, ...(usage ? { usage } : {}) };
        }
        this.usage.delete(turnId);
        break;
      }
      case 'context.started': {
        const changeId = text(data.changeId, 200);
        const kind = text(data.kind, 40);
        if (changeId && kind) this.contextKinds.set(changeId, kind);
        return null;
      }
      case 'context.settled': {
        // Compaction keeps a long task going past the model's limit; clear starts it fresh (#327)
        const changeId = text(data.changeId, 200);
        const kind = text(data.kind, 40) || this.contextKinds.get(changeId) || '';
        this.contextKinds.delete(changeId);
        if (kind !== 'compaction' && kind !== 'clear') return null;
        mapped = { type: 'context.changed', index, kind, outcome: text(data.outcome, 40) || 'completed' };
        break;
      }
      case 'delivery.settled':
        // A message or answer has been dealt with and no turn is running: the session waits for the next message
        // (once, though several deliveries can settle as one turn ends)
        if (data.outcome === 'awaiting-input' || this.openTurn || this.idleSent) return null;
        this.idleSent = true;
        mapped = { type: 'session.idle', index };
        break;
      case 'session.ended': {
        const error = record(data.error);
        mapped = {
          type: 'session.ended',
          index,
          reason: data.outcome === 'failed' ? text(error.code, 200) || 'failed' : 'completed',
        };
        break;
      }
      default:
        return null;
    }
    const checked = sessionEventSchema.safeParse(mapped);
    return checked.success ? checked.data : null;
  }
}

/** Splits an NDJSON byte stream into parsed lines. */
export async function* ndjson(body: AsyncIterable<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield JSON.parse(line);
    }
  }
  const rest = buffer.trim();
  if (rest) yield JSON.parse(rest);
}
