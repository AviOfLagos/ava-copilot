import type { ToolSet } from 'ai';
import { AskFailed } from '../assistant/approvals';
import type { Approvals } from '../assistant/approvals';
import { shortJson } from '../chats/live';
import { costCard, denyAnswer, mayAlways, mayJob, SCOPED, scopeOf, toolCard, withNote } from './card';
import type { CostTarget } from './card';
import { ANY_SCOPE, toolInfo } from './store';
import type { PermissionReason } from '@protocol';
import type { Outcome, PermissionsStore } from './store';

/**
 * Every one of Ava's tools passes here before it runs (docs/desktop-chat-parity.md, PR 2): Off and Read-only refuse,
 * Ask first asks him (a card in the window, a code on WhatsApp), and each call is written to the log with who allowed
 * it. A tool's own checks (a send's ask, a connector's rule, the browser's panel) still run after this: the gate only
 * ever adds a refusal or an ask, never removes one.
 */

export interface GateTurn {
  conversation: string;
  // His Auto mode for this chat (permissions/auto.ts) and the calls it let through, by call id
  auto?: boolean;
  autoApproved?: Set<string>;
  signal: AbortSignal;
  deadline: number;
  // The turn's outside-content flags (TurnState): a tool that refuses on them is not asked about first
  tainted?: boolean;
  readWeb?: boolean;
}

/**
 * Whether the tool will refuse on its own, whatever he answers (the outside-content rules in assistant/tools.ts):
 * then he is not asked to allow something that will not happen.
 */
export function refusesAnyway(tool: string, kind: string, turn: Pick<GateTurn, 'tainted' | 'readWeb'>): boolean {
  // Outside content may not move a chat to another model, nor delete
  if (tool === 'forget' || tool === 'switch_model') return Boolean(turn.tainted);
  // Named, not by kind: a new acting tool that does not refuse on its own keeps its ask
  if (kind === 'act' && (tool === 'use_connector' || tool === 'use_browser')) return Boolean(turn.readWeb);
  // Outside content never picks which agent works next (#47)
  if (tool === 'hand_to_agent') return Boolean(turn.readWeb || turn.tainted);
  return false;
}

// Long digit runs (phone numbers, codes) never reach the log
const noNumbers = (text: string) => text.replace(/\+?\d[\d\s-]{5,}\d/g, '…');

/**
 * What the log keeps of a call: which inputs it had, never what they said. Free text (a message, a query, a note, a
 * browser task) may hold another person's words or a number, so only its length is kept; short flags and counts stay.
 */
export function logSummary(tool: string, input: unknown): string {
  const value = (input ?? {}) as Record<string, unknown>;
  if (tool === 'send_whatsapp') return 'to a contact';
  if (tool === 'find_contact') return 'a contact';
  if (tool === 'use_connector')
    return noNumbers(`${String(value.connector ?? '?')} / ${String(value.tool ?? '?')}`).slice(0, 120);
  const parts = Object.entries(value).map(([key, item]) => {
    if (typeof item === 'string') return `${key}: ${item.length} characters`;
    if (typeof item === 'boolean') return `${key}: ${item}`;
    if (Array.isArray(item)) return `${key}: ${item.length} items`;
    return key;
  });
  return noNumbers(parts.join(', ') || 'no inputs').slice(0, 200);
}

// The most of a call's inputs an ask's words show (a typed code, WhatsApp); the window's card shows them whole
const SHOWN_MAX = 1500;

// What a helper always has: its words to its chat, which act on nothing
const HELPER_OWN = new Set(['tell_parent']);

export function gateTools(
  tools: ToolSet,
  deps: {
    permissions: PermissionsStore;
    approvals?: Pick<Approvals, 'ask'>;
    turn: GateTurn;
    unattended?: boolean;
    // A helper's run (docs/agent-ui/spec.md §3.4): only the tools it was given, checked on every call
    helper?: { envelope: readonly string[] };
    // The chat a cost card would name (its title and model now)
    chat?: () => CostTarget | undefined;
  },
): ToolSet {
  const { permissions, turn } = deps;
  const gated: ToolSet = {};
  // His "Allow for this job" answers, kept for this turn only and never written down: `tool` or `tool|scope`
  const forJob = new Set<string>();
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
        let reason: PermissionReason | null = null;
        const log = (outcome: Outcome, why: PermissionReason | null = reason) =>
          permissions.log({ conversation: turn.conversation, tool: name, summary, outcome, reason: why });
        // A helper never runs a tool outside what it was given, whatever its tool list says
        if (deps.helper && !deps.helper.envelope.includes(name) && !HELPER_OWN.has(name)) {
          log('not-done', 'helper');
          return { ok: false, answer: `This helper was not given "${info.label}". Tell its chat what you need.` };
        }
        const policy = permissions.policy(name);
        const mode = permissions.mode();
        if (policy === 'off') {
          log('off', 'off');
          return { ok: false, answer: `He turned "${info.label}" off in Settings › Permissions. Nothing was done.` };
        }
        if (mode === 'read-only' && info.kind !== 'read') {
          log('read-only', 'read-only');
          return {
            ok: false,
            answer: `Ava is in Read-only mode (Settings › Permissions): "${info.label}" was not done. Say what you would do instead.`,
          };
        }
        // A run nobody watches (a job, an agent) does not take over his browser on its own: it works in his own tabs,
        // where he sees it and hears it. Only his own "Always" for the tool in Settings › Permissions lets it
        if (deps.unattended && name === 'use_browser' && permissions.setRule(name)?.policy !== 'always') {
          log('could-not-ask', 'unattended');
          return {
            ok: false,
            answer: `A task running on its own does not use his browser unless he sets "${info.label}" to Always in Settings › Permissions. Nothing was done in the browser: do what you can without it, and say what you would have done there.`,
          };
        }
        // A step the outside-content rules forbid is refused here, before any ask and without running the tool: no card
        // asks him to allow what will not happen, and the gate fails closed even if the tool's own check changes
        if (refusesAnyway(name, info.kind, turn)) {
          log('not-done', 'tainted');
          return {
            ok: false,
            answer: `This turn read outside content, so "${info.label}" is not done in it. Tell him what you found and let him ask again in a new message.`,
          };
        }
        // A send asks in its own code, with the exact words; a change in Auto-accept mode goes ahead
        // What costs more or repeats asks whatever is set, in any mode (docs/agent-ui/spec.md §3.6)
        const cost = costCard(name, input, deps.chat?.());
        // Outside content may not set anything that costs more or repeats
        const costRefused = () => Boolean(cost) && Boolean(turn.tainted);
        if (costRefused()) {
          log('not-done', 'tainted');
          return {
            ok: false,
            answer: `This turn read outside content, so "${info.label}" is not done in it. Tell him what you found and let him ask again in a new message.`,
          };
        }
        // A whole-tool Always he set (or an older card's) does not carry a turn that read outside content
        const wideRuleTainted =
          Boolean(turn.tainted) && info.kind === 'change' && permissions.setRule(name)?.policy === 'always';
        const asks =
          Boolean(cost) ||
          wideRuleTainted || // A helper borrows no mode of his that skips an ask
          (policy === 'ask' &&
            info.kind !== 'send' &&
            // Auto-accept is not for a turn that read outside content: its words may not skip an ask
            !(mode === 'auto' && info.kind === 'change' && !deps.helper && !turn.tainted));
        let outcome: Outcome = 'ran';
        // His words with a yes ("Add note"), given to Ava with the step's result
        let allowNote = '';
        // Why it goes ahead, or is asked about (#176): a rule of his, Ava's default, or a send's own ask
        // A change set to ask that goes ahead because the mode is Auto-accept counts as Auto
        reason =
          info.kind === 'send'
            ? 'send-asks'
            : asks
              ? 'asked'
              : policy === 'ask'
                ? 'auto'
                : policy === 'always' && permissions.setRule(name)?.policy === 'always'
                  ? 'rule'
                  : 'default';
        // Auto mode: what would ask goes ahead in a chat he watches, logged and marked in the chat (sends never get here)
        // Not in a turn that read outside content: its words may not widen what goes ahead
        // Only her own notes, tasks and look-ups: handing work to the browser or a service keeps its ask
        const autoKind = info.kind === 'read' || info.kind === 'change';
        // What part of the tool this call is in (a page's site), for a rule or an answer that covers only that
        const scope = scopeOf(name, input);
        const jobKey = scope ? `${name}|${scope}` : name;
        let onRule = false;
        if (cost) {
          // No rule, no answer for the job and no mode goes ahead for it
          reason = 'cost';
        }
        const ruleScope = scope ?? (SCOPED.has(name) ? null : ANY_SCOPE);
        // A rule for every use of a tool does not carry a turn that read outside content: its words may not ride it
        if (
          !cost &&
          asks &&
          ruleScope &&
          !(ruleScope === ANY_SCOPE && turn.tainted) &&
          permissions.allows(name, ruleScope)
        ) {
          // His "Always allow" for this site
          reason = 'rule';
          onRule = true;
        } else if (!cost && asks && forJob.has(jobKey) && !turn.tainted) {
          // He allowed the like of this until the answer ends; not once the turn has read outside content
          reason = 'job';
        } else if (
          !cost &&
          asks &&
          autoKind &&
          turn.auto === true &&
          !turn.tainted &&
          !deps.unattended &&
          deps.approvals
        ) {
          outcome = 'auto-approved';
          reason = 'auto';
          const callId = (options as { toolCallId?: string } | undefined)?.toolCallId;
          if (callId) turn.autoApproved?.add(callId);
        } else if (asks) {
          if (!deps.approvals || deps.unattended) {
            log('could-not-ask', 'unattended');
            return {
              ok: false,
              answer: `"${info.label}" asks him first, and this run cannot ask him. Nothing was done.`,
            };
          }
          const whole = JSON.stringify(input ?? {});
          const cut = whole.length > SHOWN_MAX;
          const shown = cut ? `${shortJson(input ?? {}, SHOWN_MAX)}\n(shortened: too long to show whole)` : whole;
          const card = cost ?? toolCard(name, input, { tainted: turn.tainted, auto: turn.auto });
          // Always only for what he could read whole, for a step that can be undone, in a turn that read nothing outside
          // A tool whose Always is for one site offers none when the site cannot be told
          const offersAlways =
            !cost && !card.payloadCut && mayAlways(name) && !turn.tainted && (scope !== null || !SCOPED.has(name));
          if (card.payloadCut) reason = 'too-long';
          let always = false;
          let forThisJob = false;
          const job =
            mayJob(name) && !turn.tainted && !cost
              ? {
                  job: () => {
                    if (turn.tainted) return;
                    forThisJob = true;
                    forJob.add(jobKey);
                  },
                }
              : {};
          let denyNote = '';
          const denied = (note: string) => void (denyNote = note);
          const noted = (note: string) => void (allowNote = note);
          let allowed: boolean;
          try {
            allowed = await deps.approvals.ask(
              turn.conversation,
              `${info.label}, with:\n${shown}`,
              turn.signal,
              turn.deadline,
              offersAlways
                ? {
                    ...job,
                    denied,
                    noted,
                    card,
                    wordsCut: cut,
                    alwaysScope: scope,
                    always: () => {
                      // The turn may have read outside content while he decided: then his click allows this once only
                      if (turn.tainted) return;
                      always = true;
                      // A rule for exactly this tool and part (a site), or every use of the tool, that ends on its own and
                      // is listed in Settings › Permissions & safety. A card never changes the tool's own rule there:
                      // that is his click in Settings only (#169)
                      permissions.addRule(name, scope ?? ANY_SCOPE);
                    },
                  }
                : { ...job, denied, noted, card },
            );
          } catch (error) {
            if (error instanceof AskFailed) {
              // He may never have seen the card: not counted as asked
              log('could-not-ask', 'unattended');
              return { ok: false, answer: `Could not ask him: ${error.message}` };
            }
            throw error;
          }
          if (!allowed) {
            log('denied');
            return { ok: false, answer: denyAnswer(denyNote) };
          }
          // The turn read outside content while his card waited (another step of the same answer): his yes was for
          // the turn as it was
          if (costRefused() || refusesAnyway(name, info.kind, turn)) {
            log('not-done', 'tainted');
            return {
              ok: false,
              answer: `This turn read outside content while he was asked, so "${info.label}" was not done. Tell him what you found and let him ask again in a new message.`,
            };
          }
          outcome = always ? 'allowed-always' : forThisJob ? 'allowed-job' : 'allowed-once';
        }
        // Logged once it has run: a send and a connected service ask in their own way, so theirs says whether it went
        let result: unknown;
        try {
          result = withNote(await run(input as never, options), allowNote);
        } catch (error) {
          log('failed');
          throw error;
        }
        if (info.kind === 'send' || name === 'use_connector') {
          const done = result as { sent?: boolean; ok?: boolean } | undefined;
          log(done?.sent === true || done?.ok === true ? 'ran' : 'not-done');
        } else log(outcome);
        // Counted only when the page was really read (the tool refuses some calls itself)
        if (onRule && ruleScope && (result as { ok?: boolean; error?: unknown } | undefined)?.error === undefined)
          permissions.used(name, ruleScope);
        return result;
      },
    } as typeof original;
  }
  return gated;
}
