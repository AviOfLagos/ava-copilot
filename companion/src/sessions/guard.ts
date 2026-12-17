import { createHash } from 'node:crypto';
import type { AgentProfile } from '@protocol';

/**
 * What an agent session may do, checked by Ava Brain on every tool call (#437, #438).
 *
 * - Rights are frozen when the session starts: a later sync of the profile can narrow them, never widen them. A tool,
 *   an MCP tool or the sandbox's network that the session did not start with stays off for it.
 * - A held call (run_command with network, gh_write, mcp_call) runs only on an approval Ava Brain saw him give: his
 *   answer to that session's request, for that call, with exactly those inputs, used once. A process that knows the
 *   internal secret still cannot claim an approval nobody gave.
 */

export interface SessionRights {
  tools: string[];
  mcpTools: string[];
  network: 'none' | 'open';
}

export const rightsOf = (profile: Pick<AgentProfile, 'tools' | 'mcpTools' | 'sandbox'>): SessionRights => ({
  tools: [...profile.tools],
  mcpTools: [...profile.mcpTools],
  network: profile.sandbox.network,
});

/** What both allow: the session's frozen rights and the profile as it is now. */
export function narrowed(frozen: SessionRights, now: Pick<AgentProfile, 'tools' | 'mcpTools' | 'sandbox'>) {
  return {
    tools: now.tools.filter(tool => frozen.tools.includes(tool)),
    mcpTools: now.mcpTools.filter(tool => frozen.mcpTools.includes(tool)),
    sandbox: { ...now.sandbox, network: frozen.network === 'open' ? now.sandbox.network : ('none' as const) },
  };
}

// The same inputs always give the same text: keys in order, at every depth
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
export const inputHash = (input: unknown) => createHash('sha256').update(canonical(input)).digest('hex');

// An approval he gave is used within this time, or not at all
export const GRANT_TTL_MS = 30 * 60_000;
const REQUESTS_MAX = 2000;

interface Request {
  sessionId: string;
  callId: string;
  tool: string;
  input: unknown;
}

export class ApprovalLedger {
  // What eve asked him about, by session and approval id, as Ava Brain read it from the session's stream
  private readonly requests = new Map<string, Request>();
  // Requests already answered or settled: a replayed stream never opens them again
  private readonly settled = new Set<string>();
  // His yes, for one call of one session
  private readonly grants = new Map<string, { tool: string; hash: string; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** eve opened a request for his click (seen on the session's stream). One already settled stays settled. */
  requested(sessionId: string, approvalId: string, callId: string, tool: string, input: unknown): void {
    if (!approvalId || !callId) return;
    const key = `${sessionId}|${approvalId}`;
    if (this.settled.has(key)) return;
    this.requests.set(key, { sessionId, callId, tool, input });
    while (this.requests.size > REQUESTS_MAX) this.requests.delete(this.requests.keys().next().value as string);
  }

  /** eve settled a request (his answer, a timeout, a cancel): it can no longer be answered. */
  resolved(sessionId: string, approvalId: string): void {
    const key = `${sessionId}|${approvalId}`;
    this.requests.delete(key);
    this.settled.add(key);
    while (this.settled.size > REQUESTS_MAX) this.settled.delete(this.settled.values().next().value as string);
  }

  /**
   * His answer, before it goes to eve. A yes becomes a grant for exactly that call; `hash` turns the recorded inputs
   * into the form the tool checks. Returns null when Ava Brain never saw the request, or it is already settled (a yes
   * is then not passed on), else an undo for when eve refuses the answer: the grant must not outlive a refused yes.
   */
  answered(
    sessionId: string,
    approvalId: string,
    approved: boolean,
    hash: (tool: string, input: unknown) => string | null,
  ): (() => void) | null {
    const key = `${sessionId}|${approvalId}`;
    const request = this.requests.get(key);
    if (!request) return null;
    this.resolved(sessionId, approvalId);
    if (!approved) return () => {};
    const digest = hash(request.tool, request.input);
    if (!digest) return null;
    this.sweep();
    const grantKey = `${sessionId}|${request.callId}`;
    this.grants.set(grantKey, { tool: request.tool, hash: digest, until: this.now() + GRANT_TTL_MS });
    return () => this.grants.delete(grantKey);
  }

  /** Whether he approved this call with these inputs; a grant is used once. */
  consume(sessionId: string, callId: string, tool: string, hash: string): boolean {
    const key = `${sessionId}|${callId}`;
    const grant = this.grants.get(key);
    if (!grant) return false;
    this.grants.delete(key);
    return grant.tool === tool && grant.hash === hash && grant.until > this.now();
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, grant] of this.grants) if (grant.until <= now) this.grants.delete(key);
  }
}
