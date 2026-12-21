import type { DatabaseSync } from 'node:sqlite';
import type { PermissionReason } from '@protocol';

/**
 * Ava's permissions in Ava Brain (docs/desktop-chat-parity.md, PR 2), as Claude Code's: a mode for the whole of Ava,
 * a rule per tool (Ask first, Always allow, Off), and a log of what ran and who allowed it. Kept in `ava.db`. A send to
 * another person always asks, whatever is set here: that rule is in code, not a setting.
 */

export type PermissionMode = 'ask' | 'auto' | 'read-only';
export type ToolPolicy = 'ask' | 'always' | 'off';
// read: looks only; change: changes her own notes and his tasks; send: reaches another person; act: hands work to the
// browser or a connected service, which have gates of their own
export type ToolKind = 'read' | 'change' | 'send' | 'act';

export interface ToolInfo {
  name: string;
  label: string;
  kind: ToolKind;
  description: string;
}

/** Ava's own tools, as he sees them. A tool not listed here is treated as `act`. */
export const AVA_TOOLS: ToolInfo[] = [
  { name: 'current_time', label: 'Check the time', kind: 'read', description: 'The date and time on this Mac.' },
  { name: 'recall', label: 'Look in her notes', kind: 'read', description: 'What she noted about you.' },
  {
    name: 'search_knowledge',
    label: 'Search your knowledge',
    kind: 'read',
    description: 'Saved pages, notes, meetings.',
  },
  {
    name: 'find_people',
    label: 'Look up people',
    kind: 'read',
    description: 'People you know and what is known about them.',
  },
  { name: 'list_tasks', label: 'Read your tasks', kind: 'read', description: 'Your task list in Ava.' },
  { name: 'read_inbox', label: 'Read your Inbox', kind: 'read', description: 'Messages, results and alerts.' },
  { name: 'read_web_page', label: 'Read a web page', kind: 'read', description: 'Opens a public page and reads it.' },
  {
    name: 'find_skills',
    label: 'Find skills online',
    kind: 'read',
    description: 'Searches trusted skill collections and GitHub. Adds nothing.',
  },
  { name: 'find_contact', label: 'Look up a WhatsApp contact', kind: 'read', description: 'Your WhatsApp phonebook.' },
  { name: 'remember', label: 'Keep a note', kind: 'change', description: 'Notes something about you for later.' },
  { name: 'forget', label: 'Remove a note', kind: 'change', description: 'Removes one of her notes.' },
  { name: 'add_task', label: 'Add a task', kind: 'change', description: 'Adds a task to your list in Ava.' },
  {
    name: 'need_from_avi',
    label: 'Tell you what she needs',
    kind: 'read',
    description: 'Puts a missing connection, key or permission in your Inbox, so you do not have to remember it.',
  },
  { name: 'set_task_status', label: 'Change a task', kind: 'change', description: 'Moves a task she added.' },
  {
    name: 'list_ava_tasks',
    label: 'Read her own jobs',
    kind: 'read',
    description: 'Work Ava does on her own, and when.',
  },
  {
    name: 'give_ava_task',
    label: 'Give herself a job',
    kind: 'change',
    description: 'Work for later or on a schedule. One planned after reading outside content waits for your Start.',
  },
  {
    name: 'ask_avi',
    label: 'Ask you a question',
    kind: 'read',
    description: 'A card with choices, when she is not sure what you mean.',
  },
  {
    name: 'start_helper',
    label: 'Start a helper',
    kind: 'change',
    description: 'Hands one piece of a chat’s work to a helper that can never do more than the chat.',
  },
  {
    name: 'message_helper',
    label: 'Write to a helper',
    kind: 'change',
    description: 'Gives a finished helper more to do.',
  },
  {
    name: 'tell_parent',
    label: 'A helper’s note to its chat',
    kind: 'read',
    description: 'What a helper tells the chat that started it.',
  },
  {
    name: 'switch_model',
    label: 'Switch a chat’s model',
    kind: 'change',
    description: 'Moves this chat to another model. It can cost more, so it always asks you first.',
  },
  {
    name: 'report_to_team',
    label: 'Report a problem to her team',
    kind: 'send',
    description:
      'Posts a problem or a wish about Ava publicly in her repo. Always asks you first, with the exact words.',
  },
  {
    name: 'send_whatsapp',
    label: 'Send a WhatsApp message',
    kind: 'send',
    description: 'To someone in your phonebook. Always asks you first, with the exact words.',
  },
  {
    name: 'use_browser',
    label: 'Use your browser',
    kind: 'act',
    description:
      'Hands a task to your browser. Anything that sends there waits for your click in its panel. Jobs use it only when this is set to Always.',
  },
  {
    name: 'install_skill',
    label: 'Add a skill',
    kind: 'act',
    description: 'Adds a skill to your browser. Always asks you first, with its whole text.',
  },
  {
    name: 'use_connector',
    label: 'Use a connected service',
    kind: 'act',
    description: 'Each service’s tools have their own rule in Connections.',
  },
  {
    name: 'hand_to_agent',
    label: 'Hand work to an agent',
    kind: 'act',
    description: 'Passes your request to the agent whose area it is. It answers in its DM in your Inbox.',
  },
  {
    name: 'email_do_not_write',
    label: 'Stop emailing someone',
    kind: 'act',
    description: 'Puts an address on the do-not-write list, so no agent emails it again. Only ever stops email.',
  },
];

export const toolInfo = (name: string): ToolInfo =>
  AVA_TOOLS.find(item => item.name === name) ?? { name, label: name.replace(/_/g, ' '), kind: 'act', description: '' };

/** What a tool does when nothing was set for it. */
export function defaultPolicy(kind: ToolKind): ToolPolicy {
  return kind === 'send' ? 'ask' : 'always';
}

export type Outcome =
  | 'ran'
  | 'allowed-once'
  | 'allowed-always'
  // His "Allow for this job": this call, and the like until Ava finishes the answer
  | 'allowed-job'
  // Went ahead without asking: the chat is in Auto mode (#211)
  | 'auto-approved'
  | 'denied'
  | 'off'
  | 'read-only'
  | 'could-not-ask'
  // A send or a service call that asked in its own way and did not go (he said no, or it failed)
  | 'not-done'
  // The tool threw: it was allowed, and did not finish
  | 'failed';

export interface LogEntry {
  id: number;
  at: number;
  conversation: string;
  tool: string;
  summary: string;
  outcome: Outcome;
  reason: PermissionReason | null;
}

export const LOG_MAX = 2000;
const MODE_KEY = 'permission-mode';
/** Modes that let steps go ahead without asking: set only with his yes on a confirm, and shown in a banner. */
export const DANGEROUS_MODES: ReadonlySet<PermissionMode> = new Set(['auto']);

/** Tools that ask every time, whatever is set: what they do can cost more (docs/agent-ui/spec.md §3.6). */
export const ASKS_EACH_TIME = new Set(['switch_model']);
/** How long a card's "Always allow" lasts before Ava asks again (#169). Settings lists each with its end. */
export const RULE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** What an "Always allow" covers when the tool has no smaller part: every use of the tool, until the rule ends. */
export const ANY_SCOPE = '*';

const neverAlways = (tool: string) => toolInfo(tool).kind === 'send' || ASKS_EACH_TIME.has(tool);

export class PermissionsStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tool_permissions (
        tool TEXT PRIMARY KEY,
        policy TEXT NOT NULL CHECK (policy IN ('ask', 'always', 'off')),
        at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS permission_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        conversation TEXT NOT NULL,
        tool TEXT NOT NULL,
        summary TEXT NOT NULL,
        outcome TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tool_rules (
        tool TEXT NOT NULL,
        scope TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        uses INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tool, scope)
      );
    `);
    // A rule from a card ends on its own (#169): a database from before has no end, so its rules get one from now
    const ruleColumns = db.prepare('PRAGMA table_info(tool_rules)').all() as { name: string }[];
    if (!ruleColumns.some(column => column.name === 'expires_at')) {
      try {
        db.exec('ALTER TABLE tool_rules ADD COLUMN expires_at INTEGER');
      } catch (error) {
        if (!/duplicate column/i.test(String(error))) throw error;
      }
      db.prepare('UPDATE tool_rules SET expires_at = ? WHERE expires_at IS NULL').run(this.now() + RULE_TTL_MS);
    }
    // Why each call went as it did (#176); a log from before has none
    const columns = db.prepare('PRAGMA table_info(permission_log)').all() as { name: string }[];
    if (!columns.some(column => column.name === 'reason')) {
      try {
        db.exec('ALTER TABLE permission_log ADD COLUMN reason TEXT');
      } catch (error) {
        // Another Ava Brain on the same database (one closing as this one starts) added it first
        if (!/duplicate column/i.test(String(error))) throw error;
      }
    }
  }

  mode(): PermissionMode {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(MODE_KEY) as
      { value: string } | undefined;
    return row?.value === 'auto' || row?.value === 'read-only' ? row.value : 'ask';
  }

  setMode(mode: PermissionMode): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(MODE_KEY, mode);
  }

  /** The rule he set for a tool, or null when he set none. */
  setRule(tool: string): { policy: ToolPolicy; at: number } | null {
    const row = this.db.prepare('SELECT policy, at FROM tool_permissions WHERE tool = ?').get(tool) as
      { policy: ToolPolicy; at: number } | undefined;
    return row ?? null;
  }

  policy(tool: string): ToolPolicy {
    const info = toolInfo(tool);
    // A send always asks: no rule can make it run unasked, though one can turn it off
    const set = this.setRule(tool)?.policy ?? defaultPolicy(info.kind);
    if (ASKS_EACH_TIME.has(tool)) return set === 'off' ? 'off' : 'ask';
    return info.kind === 'send' && set === 'always' ? 'ask' : set;
  }

  setPolicy(tool: string, policy: ToolPolicy | null): void {
    if (policy === null) {
      this.db.prepare('DELETE FROM tool_permissions WHERE tool = ?').run(tool);
      return;
    }
    if (neverAlways(tool) && policy === 'always') return;
    this.db
      .prepare(
        'INSERT INTO tool_permissions (tool, policy, at) VALUES (?, ?, ?) ON CONFLICT(tool) DO UPDATE SET policy = excluded.policy, at = excluded.at',
      )
      .run(tool, policy, this.now());
  }

  /**
   * His "Always allow" for one part of a tool (docs/agent-ui/spec.md §3.2): a site, not the whole tool. The tool's own
   * rule stays "Ask first"; a call inside the scope goes ahead.
   */
  addRule(tool: string, scope: string): void {
    // Never for what reaches a person or costs more, whoever calls
    if (neverAlways(tool)) return;
    const at = this.now();
    // A second Always for the same thing starts its time again
    this.db
      .prepare(
        'INSERT INTO tool_rules (tool, scope, created_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(tool, scope) DO UPDATE SET expires_at = excluded.expires_at',
      )
      .run(tool, scope, at, at + RULE_TTL_MS);
  }

  /** Whether a rule of his covers the call: for exactly this part of the tool, and not yet ended. */
  allows(tool: string, scope: string): boolean {
    if (neverAlways(tool)) return false;
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM tool_rules WHERE tool = ? AND scope = ? AND (expires_at IS NULL OR expires_at > ?)')
        .get(tool, scope, this.now()),
    );
  }

  /** A call went ahead on a scoped rule and ran: counted, so Settings shows which rules are in use. */
  used(tool: string, scope: string): void {
    this.db
      .prepare('UPDATE tool_rules SET uses = uses + 1, last_used_at = ? WHERE tool = ? AND scope = ?')
      .run(this.now(), tool, scope);
  }

  removeRule(tool: string, scope: string): void {
    this.db.prepare('DELETE FROM tool_rules WHERE tool = ? AND scope = ?').run(tool, scope);
  }

  rules(): {
    tool: string;
    label: string;
    scope: string;
    createdAt: number;
    lastUsedAt: number | null;
    uses: number;
    expiresAt: number | null;
  }[] {
    // Ended rules are dropped when the list is read: Settings shows only what still allows something
    this.db.prepare('DELETE FROM tool_rules WHERE expires_at IS NOT NULL AND expires_at <= ?').run(this.now());
    const rows = this.db
      .prepare(
        'SELECT tool, scope, created_at, last_used_at, uses, expires_at FROM tool_rules ORDER BY created_at DESC',
      )
      .all() as unknown as {
      tool: string;
      scope: string;
      created_at: number;
      last_used_at: number | null;
      uses: number;
      expires_at: number | null;
    }[];
    return rows.map(row => ({
      tool: row.tool,
      label: toolInfo(row.tool).label,
      scope: row.scope,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      uses: row.uses,
      expiresAt: row.expires_at,
    }));
  }

  /** Every rule back to how Ava came. */
  reset(): void {
    this.db.exec('DELETE FROM tool_permissions');
    this.db.exec('DELETE FROM tool_rules');
    this.setMode('ask');
  }

  /** Each tool with its rule, whether he set it, and when. */
  list(): (ToolInfo & { policy: ToolPolicy; set: boolean; at: number | null; locked: boolean })[] {
    return AVA_TOOLS.map(info => {
      const rule = this.setRule(info.name);
      return {
        ...info,
        policy: this.policy(info.name),
        set: Boolean(rule),
        at: rule?.at ?? null,
        locked: neverAlways(info.name),
      };
    });
  }

  log(entry: Omit<LogEntry, 'id' | 'at' | 'reason'> & { reason?: PermissionReason | null }): void {
    this.db
      .prepare(
        'INSERT INTO permission_log (at, conversation, tool, summary, outcome, reason) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        this.now(),
        entry.conversation,
        entry.tool,
        entry.summary.slice(0, 300),
        entry.outcome,
        entry.reason ?? null,
      );
    this.db
      .prepare('DELETE FROM permission_log WHERE id NOT IN (SELECT id FROM permission_log ORDER BY id DESC LIMIT ?)')
      .run(LOG_MAX);
  }

  recent(limit = 200, tool?: string): LogEntry[] {
    const rows = (tool
      ? this.db.prepare('SELECT * FROM permission_log WHERE tool = ? ORDER BY id DESC LIMIT ?').all(tool, limit)
      : this.db.prepare('SELECT * FROM permission_log ORDER BY id DESC LIMIT ?').all(limit)) as unknown as LogEntry[];
    return rows;
  }

  /** How many calls in the log went each way, by reason (#176). */
  reasonCounts(tool?: string): Record<string, number> {
    const rows = (
      tool
        ? this.db
            .prepare(
              'SELECT reason, COUNT(*) AS n FROM permission_log WHERE reason IS NOT NULL AND tool = ? GROUP BY reason',
            )
            .all(tool)
        : this.db
            .prepare('SELECT reason, COUNT(*) AS n FROM permission_log WHERE reason IS NOT NULL GROUP BY reason')
            .all()
    ) as { reason: string; n: number }[];
    return Object.fromEntries(rows.map(row => [row.reason, Number(row.n)]));
  }

  clearLog(): void {
    this.db.exec('DELETE FROM permission_log');
  }
}
