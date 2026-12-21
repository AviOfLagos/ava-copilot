import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';
import type { BaseStorage } from '../base/types';
import type { CommitKind } from './gateSettings';
import type { TeamAction } from '../growth-team/types';

/**
 * "Allow every time": the user approved a kind of action in a place once and said not to ask again. A rule
 * names the kind (send, publish, submit, or a connector tool) and the place (a site and its first path segment,
 * or a connector tool), never the exact content, so the same kind of step tomorrow runs without a card.
 * A rule lasts as long as the user chose on the card (this task, 7 days, or until removed: RuleDuration), and
 * Settings › Permissions shows when each ends and when it was last used, with a Reset all.
 *
 * A `send` rule is narrower than a place (#462): it names who receives it (sendScope), one Meet call
 * (meetSpeakScope) or one WhatsApp number. A broad send rule saved before that answers nothing any more.
 */

// Kinds that are always asked, whatever the user allowed before: money, deleting, and handing out access
export const ALWAYS_ASK_KINDS: readonly CommitKind[] = ['purchase', 'delete', 'permission'];

// 'team': a kind of work a growth agent does for a product (../growth-team), e.g. filing an issue from feedback
// 'workflow': a step of a saved routine that starts an agent, asked in the Inbox (see workflowScope)
export type RuleKind = CommitKind | 'tool' | 'team' | 'workflow';

/**
 * The growth team's kinds of work that may get a rule: only these two, and each still runs inside a hard limit
 * that code keeps (docs/growth-team.md, Part 9). Everything else a growth agent does is asked: spending, a new
 * channel, a new account and a plan change outside the beta rule one by one, always; posts, replies, outreach
 * and listings as a batch. Nothing here is the agent's to change.
 */
export const TEAM_RULE_ACTIONS: readonly TeamAction[] = ['customer_issue', 'beta_grant'];

/** The place a growth agent's rule covers: one product's workspace, one agent, one kind of work. */
export const teamScope = (workspaceId: string, agentId: string | null, action: TeamAction): string =>
  `team:${workspaceId}/${agentId ?? 'ava'}/${action}`;

/** The kind of work a team rule's scope names, or null when it is not a team scope. */
export function teamActionOf(scope: string): string | null {
  const match = /^team:[^/]+\/[^/]+\/([a-z_]+)$/.exec(scope);
  return match ? match[1]! : null;
}

/**
 * A routine step the user may allow every time: only one that starts an agent. The agent's own chat still asks
 * before it commits anything (a chat a routine started always asks), so the rule lets the run begin and nothing
 * else. Steps that call a connector tool, run code or join a meeting are asked each time: what they do is not
 * known here, and a tool may delete or pay.
 */
export const WORKFLOW_RULE_NODE_TYPES: readonly string[] = ['step.agent'];

/** The place a routine rule covers: that routine, that step, and the step as it is now (a hash of its settings). */
export const workflowScope = (workflowId: string, nodeId: string, hash: string): string =>
  `workflow:${workflowId}/${nodeId}@${hash.slice(0, 16)}`;

/** How long an "Allow every time" lasts: this task only, 7 days, or until the user removes it. */
export type RuleDuration = 'task' | 'week' | 'always';
export const RULE_DURATIONS: readonly RuleDuration[] = ['task', 'week', 'always'];

const DAY_MS = 24 * 60 * 60 * 1000;
// A task rule also ends after a day, so a chat left open for weeks does not keep it
const TASK_RULE_MS = DAY_MS;
const WEEK_RULE_MS = 7 * DAY_MS;

/** A duration from an untrusted message: an unknown value is no rule at all, never "always". */
export function ruleDurationOf(value: unknown): RuleDuration | null {
  if (value === true) return 'always';
  return typeof value === 'string' && (RULE_DURATIONS as readonly string[]).includes(value)
    ? (value as RuleDuration)
    : null;
}

export interface PermissionRule {
  id: string;
  kind: RuleKind;
  // "docs.google.com/spreadsheets", "mail.google.com/mail", or "tool:<connectorId>/<tool>@<hash>"
  scope: string;
  // What the user saw when they allowed it, e.g. "Send on mail.google.com"
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  uses: number;
  // When it stops answering; null or missing: until the user removes it (rules saved before #462 have none)
  expiresAt?: number | null;
  // Set for "this task": the one chat it answers for
  taskId?: string | null;
}

// What the gate proposes on a card: the rule that "Allow every time" would save
export interface RuleCandidate {
  kind: RuleKind;
  scope: string;
  label: string;
}

interface PermissionRulesState {
  rules: PermissionRule[];
}

const MAX_RULES = 200;

// Which chat asks, and when: a task rule answers only its own chat, and no rule answers after it ends
export interface RuleLookup {
  taskId?: string | null;
  now?: number;
}

export interface RuleOptions {
  duration?: RuleDuration;
  // Required for 'task': without it no rule is saved
  taskId?: string | null;
  now?: number;
}

export type PermissionRulesStorage = BaseStorage<PermissionRulesState> & {
  list: () => Promise<PermissionRule[]>;
  find: (kind: RuleKind, scope: string, lookup?: RuleLookup) => Promise<PermissionRule | null>;
  allow: (candidate: RuleCandidate, options?: RuleOptions) => Promise<PermissionRule | null>;
  used: (id: string, now?: number) => Promise<void>;
  remove: (id: string) => Promise<void>;
  // Settings › Permissions › Reset all
  clear: () => Promise<void>;
};

/**
 * Whether a rule still answers: not past its end, still a kind and place that may have a rule (a broad send rule
 * saved before #462 does not), and for a task rule, only in its own chat.
 */
export function ruleAnswers(rule: PermissionRule, lookup: RuleLookup = {}): boolean {
  const now = lookup.now ?? Date.now();
  if (rule.expiresAt != null && rule.expiresAt <= now) return false;
  if (!canAllowAlways(rule.kind, rule.scope)) return false;
  if (rule.taskId != null && rule.taskId !== lookup.taskId) return false;
  return true;
}

/** What Settings › Permissions says about a rule: still on, ended, or no longer used (too broad, see #462). */
export function ruleState(rule: PermissionRule, now = Date.now()): 'active' | 'expired' | 'retired' {
  if (!canAllowAlways(rule.kind, rule.scope)) return 'retired';
  if (rule.expiresAt != null && rule.expiresAt <= now) return 'expired';
  return 'active';
}

/**
 * Whether a kind may get an "Allow every time" rule at all. A team rule also depends on what it is for: only the
 * kinds of work in TEAM_RULE_ACTIONS, so spending, a new channel, a new account and a plan change can never be
 * remembered, whoever asks.
 */
export const canAllowAlways = (kind: string, scope = ''): kind is RuleKind =>
  kind === 'team'
    ? (TEAM_RULE_ACTIONS as readonly string[]).includes(teamActionOf(scope) ?? '')
    : kind === 'workflow'
      ? scope.startsWith('workflow:')
      : kind === 'send'
        ? isNarrowSendScope(scope)
        : kind === 'tool' || (['publish', 'submit'] as string[]).includes(kind);

// What a send rule may name: who receives it (and where, in which workspace), one Meet call, or one WhatsApp number
const SEND_SCOPE = /^[^|\s]+\|to:[^|\s]+\|ws:[^|\s]+$/;
const MEET_SPEAK_SCOPE = /^meet:speak\/[a-z0-9-]+$/;
const WHATSAPP_SCOPE = /^whatsapp:\+\d{6,16}$/;

/** A send scope that names its recipients, one meeting or one number. Never a whole site or every call. */
export const isNarrowSendScope = (scope: string): boolean =>
  SEND_SCOPE.test(scope) || MEET_SPEAK_SCOPE.test(scope) || WHATSAPP_SCOPE.test(scope);

/**
 * The place a page `send` covers: the place (pageScope), who it goes to, and the chat's workspace. Empty, so no
 * rule, when the place or the recipients cannot be read: a message to someone new always asks.
 */
export function sendScope(
  place: string,
  recipients: readonly string[],
  workspaceId: string | null | undefined,
): string {
  const cleaned = recipients.map(recipient => recipient.trim().toLowerCase());
  // One recipient that cannot be named safely and the whole send gets no rule
  if (!place || /[|\s]/.test(place) || !cleaned.length || cleaned.some(r => !r || /[|,\s]/.test(r))) return '';
  const to = [...new Set(cleaned)].sort();
  const ws = (workspaceId ?? '-').replace(/[|\s]/g, '') || '-';
  return `${place}|to:${to.join(',')}|ws:${ws}`;
}

/** Speaking in one Google Meet call, by its code ("abc-defg-hij"); empty when the code cannot be read. */
export const meetSpeakScope = (meetingCode: string | null | undefined): string => {
  const code = (meetingCode ?? '').trim().toLowerCase();
  return /^[a-z0-9-]{3,40}$/.test(code) ? `meet:speak/${code}` : '';
};

// Hosts that serve other people's documents under one name: a rule there covers one document or account
// ("docs.google.com/forms/d/<id>", "mail.google.com/mail/u/0"), never every form anyone made
const DEEP_SCOPE_HOSTS: Record<string, number> = {
  'docs.google.com': 3,
  'mail.google.com': 3,
  'drive.google.com': 3,
  'forms.office.com': 3,
};

/**
 * The place a page action belongs to: its host and first path segment ("example.com/app"), or deeper on hosts
 * of shared documents. Only https pages get rules: the address must say where it really is. Empty when the
 * address cannot be read.
 */
export function pageScope(url: string): string {
  try {
    const { protocol, host, pathname } = new URL(url);
    if (protocol !== 'https:') return '';
    const name = host.toLowerCase();
    const segments = pathname
      .split('/')
      .filter(Boolean)
      .slice(0, DEEP_SCOPE_HOSTS[name] ?? 1);
    return [name, ...segments].join('/');
  } catch {
    return '';
  }
}

export const toolScope = (connectorId: string, tool: string, hash: string): string =>
  `tool:${connectorId}/${tool}@${hash.slice(0, 16)}`;

const storage = createStorage<PermissionRulesState>(
  'permission-rules',
  { rules: [] },
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

// Use counts live apart from the rules: the background counts while Settings may remove a rule, and a count
// written back with the whole list could bring a removed rule back
type UseCounts = Record<string, { uses: number; lastUsedAt: number }>;
const useStorage = createStorage<UseCounts>(
  'permission-rule-uses',
  {},
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

export const permissionRulesStore: PermissionRulesStorage = {
  ...storage,
  async list() {
    const rules = (await storage.get())?.rules ?? [];
    const counts = (await useStorage.get()) ?? {};
    return rules.map(rule => (counts[rule.id] ? { ...rule, ...counts[rule.id] } : rule));
  },
  async find(kind, scope, lookup = {}) {
    if (!scope || !canAllowAlways(kind, scope)) return null;
    return (
      (await permissionRulesStore.list()).find(
        rule => rule.kind === kind && rule.scope === scope && ruleAnswers(rule, lookup),
      ) ?? null
    );
  },
  async allow(candidate, options = {}) {
    const now = options.now ?? Date.now();
    const duration = options.duration ?? 'always';
    // A kind that is always asked never gets a rule, whatever a caller sends
    if (!candidate.scope || !canAllowAlways(candidate.kind, candidate.scope)) return null;
    if (duration === 'task' && !options.taskId) return null;
    const rules = (await storage.get())?.rules ?? [];
    // The newest answer for a kind and place wins: a task rule becomes 7 days, an ended rule starts again
    const rule: PermissionRule = {
      id: crypto.randomUUID(),
      kind: candidate.kind,
      scope: candidate.scope,
      label: candidate.label.slice(0, 120),
      createdAt: now,
      lastUsedAt: null,
      uses: 0,
      expiresAt: duration === 'always' ? null : now + (duration === 'week' ? WEEK_RULE_MS : TASK_RULE_MS),
      taskId: duration === 'task' ? options.taskId : null,
    };
    const kept = rules.filter(
      old =>
        !(old.kind === candidate.kind && old.scope === candidate.scope) &&
        // Ended rules are dropped on the next save, so the list does not fill up with them
        !(old.expiresAt != null && old.expiresAt <= now),
    );
    await storage.set({ rules: [...kept, rule].slice(-MAX_RULES) });
    return rule;
  },
  async used(id, now = Date.now()) {
    const counts = (await useStorage.get()) ?? {};
    await useStorage.set({ ...counts, [id]: { uses: (counts[id]?.uses ?? 0) + 1, lastUsedAt: now } });
  },
  async remove(id) {
    const rules = (await storage.get())?.rules ?? [];
    await storage.set({ rules: rules.filter(rule => rule.id !== id) });
    const counts = { ...((await useStorage.get()) ?? {}) };
    delete counts[id];
    await useStorage.set(counts);
  },
  async clear() {
    await storage.set({ rules: [] });
    await useStorage.set({});
  },
};
