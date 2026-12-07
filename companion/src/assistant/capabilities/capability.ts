import type { z } from 'zod';

/**
 * Something outside Ava Brain an agent may use for a task (docs/desktop-app.md §7.3): the browser now, computer use
 * later. The loop only knows this shape, so a new capability is a new file registered in one place.
 */
export interface CapabilityStatus {
  connected: boolean;
  // When not connected: how to connect it, in his words ("open Chrome with Ava Copilot")
  detail: string;
}

export interface CapabilityResult {
  ok: boolean;
  // What the page or the screen said. Untrusted: a turn that reads it asks before anything that sends
  answer: string;
}

export interface Capability<I extends z.ZodType = z.ZodType> {
  id: string;
  label: string;
  // How its own actions are approved; a capability without one is refused by the registry
  gate: string;
  maxConcurrent: number;
  timeoutMs: number;
  status(): CapabilityStatus;
  tool: { name: string; description: string; input: I };
  run(input: z.infer<I>, context: { signal: AbortSignal; conversation: string }): Promise<CapabilityResult>;
  // Asked for while not connected: the app can offer to connect it (the browser's "Open Brave")
  refused?(conversation: string): void;
}

/** The capabilities Ava Brain has, each with how many of its tasks run now. */
export class Capabilities {
  private readonly items = new Map<string, Capability>();
  private readonly running = new Map<string, number>();

  register(capability: Capability): void {
    if (!capability.gate.trim()) throw new Error(`The ${capability.id} capability says nothing about its gate.`);
    this.items.set(capability.id, capability);
  }

  list(): Capability[] {
    return [...this.items.values()];
  }

  get(id: string): Capability | undefined {
    return this.items.get(id);
  }

  /**
   * Runs one task: at once "not connected" when it is not, "busy" past its limit, and "did not answer" past its time.
   * Never waits silently.
   */
  async run(
    id: string,
    input: unknown,
    context: { signal: AbortSignal; conversation: string },
  ): Promise<CapabilityResult> {
    const capability = this.items.get(id);
    if (!capability) return { ok: false, answer: `There is no ${id} capability.` };
    const status = capability.status();
    if (!status.connected) {
      capability.refused?.(context.conversation);
      return { ok: false, answer: `${capitalise(capability.label)} is not connected: ${status.detail}` };
    }
    const parsed = capability.tool.input.safeParse(input);
    if (!parsed.success) return { ok: false, answer: 'That task was not given in a form I can pass on.' };
    const now = this.running.get(id) ?? 0;
    if (now >= capability.maxConcurrent) {
      return {
        ok: false,
        answer: `${capitalise(capability.label)} is busy with another task; try again when it is done.`,
      };
    }
    this.running.set(id, now + 1);
    const timeout = AbortSignal.timeout(capability.timeoutMs);
    try {
      return await Promise.race([
        capability.run(parsed.data, { ...context, signal: AbortSignal.any([context.signal, timeout]) }),
        new Promise<CapabilityResult>(resolve =>
          timeout.addEventListener('abort', () =>
            resolve({ ok: false, answer: `${capitalise(capability.label)} did not answer in time.` }),
          ),
        ),
      ]);
    } catch (error) {
      return { ok: false, answer: `${capitalise(capability.label)} could not do it: ${(error as Error).message}` };
    } finally {
      this.running.set(id, (this.running.get(id) ?? 1) - 1);
    }
  }
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
