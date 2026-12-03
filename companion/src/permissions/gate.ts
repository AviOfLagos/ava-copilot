import type { ToolSet } from 'ai';
import { AskFailed } from '../assistant/approvals';
import type { Approvals } from '../assistant/approvals';
import { shortJson } from '../chats/live';
import { toolInfo } from './store';
import type { Outcome, PermissionsStore } from './store';

/**
 * Every one of Ava's tools passes here before it runs (docs/desktop-chat-parity.md, PR 2): Off and Read-only refuse,
 * Ask first asks him (a card in the window, a code on WhatsApp), and each call is written to the log with who allowed
 * it. A tool's own checks (a send's ask, a connector's rule, the browser's panel) still run after this: the gate only
 * ever adds a refusal or an ask, never removes one.
 */

export interface GateTurn {
  conversation: string;
  signal: AbortSignal;
  deadline: number;
}

/** What the log keeps of a call: the tool's inputs, short, and never a message's words or a number. */
export function logSummary(tool: string, input: unknown): string {
  const value = (input ?? {}) as Record<string, unknown>;
  if (tool === 'send_whatsapp') return `to ${String(value.name ?? 'someone').slice(0, 60)}`;
  if (tool === 'find_contact') return 'a contact';
  if (tool === 'use_connector') return `${String(value.connector ?? '?')} / ${String(value.tool ?? '?')}`;
  if (tool === 'use_browser') return shortJson(value.task ?? '', 160);
  return shortJson(value, 160);
}

export function gateTools(
  tools: ToolSet,
  deps: { permissions: PermissionsStore; approvals?: Approvals; turn: GateTurn; unattended?: boolean },
): ToolSet {
  const { permissions, turn } = deps;
  const gated: ToolSet = {};
  for (const [name, original] of Object.entries(tools)) {
    const run = original.execute;
    if (!run) {
      gated[name] = original;
      continue;
    }
    const info = toolInfo(name);
    gated[name] = {
      ...original,
      execute: async (input: unknown, options: Parameters<typeof run>[1]) => {
        const summary = logSummary(name, input);
        const log = (outcome: Outcome) =>
          permissions.log({ conversation: turn.conversation, tool: name, summary, outcome });
        const policy = permissions.policy(name);
        const mode = permissions.mode();
        if (policy === 'off') {
          log('off');
          return { ok: false, answer: `He turned "${info.label}" off in Settings › Permissions. Nothing was done.` };
        }
        if (mode === 'read-only' && info.kind !== 'read') {
          log('read-only');
          return {
            ok: false,
            answer: `Ava is in Read-only mode (Settings › Permissions): "${info.label}" was not done. Say what you would do instead.`,
          };
        }
        // A send asks in its own code, with the exact words; a change in Auto-accept mode goes ahead
        const asks = policy === 'ask' && info.kind !== 'send' && !(mode === 'auto' && info.kind === 'change');
        let outcome: Outcome = 'ran';
        if (asks) {
          if (!deps.approvals || deps.unattended) {
            log('could-not-ask');
            return {
              ok: false,
              answer: `"${info.label}" asks him first, and this run cannot ask him. Nothing was done.`,
            };
          }
          const shown = shortJson(input ?? {}, 1500);
          let always = false;
          let allowed: boolean;
          try {
            allowed = await deps.approvals.ask(
              turn.conversation,
              `${info.label}, with:\n${shown}`,
              turn.signal,
              turn.deadline,
              {
                always: () => {
                  always = true;
                  permissions.setPolicy(name, 'always');
                },
              },
            );
          } catch (error) {
            if (error instanceof AskFailed) {
              log('could-not-ask');
              return { ok: false, answer: `Could not ask him: ${error.message}` };
            }
            throw error;
          }
          if (!allowed) {
            log('denied');
            return { ok: false, answer: 'He did not allow it. Nothing was done.' };
          }
          outcome = always ? 'allowed-always' : 'allowed-once';
        }
        // A send and a connected service ask in their own way: the log says whether it was done
        if (info.kind === 'send' || name === 'use_connector') {
          const result = (await run(input as never, options)) as { sent?: boolean; ok?: boolean } | undefined;
          log(result?.sent === true || result?.ok === true ? 'ran' : 'not-done');
          return result;
        }
        log(outcome);
        return run(input as never, options);
      },
    } as typeof original;
  }
  return gated;
}
