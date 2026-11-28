/**
 * The Keys MCP process's line to Ava Brain (#61): when the app's window is open, ask_human shows there and runs show
 * as live; when Ava Brain or the window is not there, everything works as before (the dialog). The keys token is
 * Ava Brain's file, readable by this user only; it opens the keys routes and nothing else.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KEYS_ROUTES, KEYS_TOKEN_FILE, keysAskReplySchema, keysWaitReplySchema, okReplySchema } from '@protocol';
import type { KeysAskRequest, KeysEventRequest } from '@protocol';
import type { z } from 'zod';
import type { AskRequest, AskResult } from './ask';

export interface KeysBridgeDeps {
  base: string;
  dataDir: string;
  fetch?: typeof fetch;
  readToken?: (path: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const WAIT_EVERY_MS = 2000;

export class KeysBridge {
  private token: string | null = null;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly readToken: (path: string) => Promise<string>;

  constructor(private readonly deps: KeysBridgeDeps) {
    this.readToken = deps.readToken ?? (path => readFile(path, 'utf8'));
    this.fetch = deps.fetch ?? fetch;
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
  }

  private async post<S extends z.ZodType>(path: string, body: unknown, schema: S, again = true): Promise<z.infer<S>> {
    this.token ??= (await this.readToken(join(this.deps.dataDir, KEYS_TOKEN_FILE))).trim();
    const response = await this.fetch(`${this.deps.base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401 && again) {
      // Ava Brain started again: its token is new
      this.token = null;
      return this.post(path, body, schema, false);
    }
    if (!response.ok) throw new Error(`Ava Brain said ${response.status}`);
    return schema.parse(await response.json());
  }

  /**
   * ask_human in the app's Keys view. Null when it cannot be shown there (Ava Brain off, the window closed, an older
   * Ava Brain): the caller shows its own dialog. Once shown, the answer is waited for here until it comes or times out.
   */
  async ask(request: AskRequest & { timeoutSeconds: number }): Promise<AskResult | null> {
    const started = this.now();
    let id: string;
    try {
      const body: KeysAskRequest = {
        requestId: randomUUID(),
        agent: request.agent,
        purpose: request.purpose,
        steps: request.steps.map(step => ({ text: step.text })),
        timeoutSeconds: request.timeoutSeconds,
      };
      const reply = await this.post(KEYS_ROUTES.ask, body, keysAskReplySchema);
      if (!reply.shown) return null;
      id = reply.id;
    } catch {
      return null;
    }
    const seconds = () => Math.round((this.now() - started) / 1000);
    const deadline = started + (request.timeoutSeconds + 30) * 1000;
    let misses = 0;
    while (this.now() < deadline) {
      await this.sleep(WAIT_EVERY_MS);
      let answer: z.infer<typeof keysWaitReplySchema>['answer'];
      try {
        answer = (await this.post(KEYS_ROUTES.wait, { id }, keysWaitReplySchema)).answer;
        misses = 0;
      } catch {
        // Ava Brain gone for good: say so rather than wait out the whole time
        if (++misses >= 5) return { answer: 'timeout', seconds: seconds(), message: 'Ava Brain stopped while waiting' };
        continue;
      }
      if (answer === 'done') return { answer: 'done', seconds: seconds(), message: 'Avi pressed Done in Ava' };
      if (answer === 'cant') return { answer: 'cant', seconds: seconds(), message: "Avi pressed I can't in Ava" };
      if (answer === 'timeout') {
        return { answer: 'timeout', seconds: seconds(), message: `no answer in ${request.timeoutSeconds} seconds` };
      }
      if (answer === 'gone') return { answer: 'timeout', seconds: seconds(), message: 'Ava Brain restarted' };
    }
    return { answer: 'timeout', seconds: seconds(), message: `no answer in ${request.timeoutSeconds} seconds` };
  }

  /** A run's progress for the Keys view. Best effort: a closed Ava Brain changes nothing. */
  async event(event: Omit<KeysEventRequest, 'requestId'>): Promise<void> {
    try {
      await this.post(KEYS_ROUTES.event, { requestId: randomUUID(), ...event }, okReplySchema);
    } catch {
      // Nothing to show it to
    }
  }
}
