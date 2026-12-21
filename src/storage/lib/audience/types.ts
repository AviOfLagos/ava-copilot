/**
 * The audience builder's records (docs/audience-builder.md): one per workspace, kept in `storage.local` under
 * `audience`. Plain data; the rules that read and change it are in `src/background/audience`.
 */

export const AUDIENCE_PLATFORMS = ['x', 'linkedin'] as const;
export type AudiencePlatform = (typeof AUDIENCE_PLATFORMS)[number];

/** Who to reach, as Ava understood his words. Every list is short, lower-case words or phrases. */
export interface TargetProfile {
  // Job titles and roles: "founder", "product manager", "recruiter"
  roles: string[];
  // Organisations and communities: "y combinator", "yc", "wellfound"
  orgs: string[];
  // Words that make someone more likely a fit: "hiring", "b2b", "saas"
  signals: string[];
  // Words that rule someone out: "crypto", "giveaway"
  exclude: string[];
  // What to search for on a platform that allows search: "yc founder", "technical recruiter startup"
  searches: string[];
}

export interface AudienceCaps {
  followsPerHour: number;
  followsPerDay: number;
  likesPerDay: number;
  repliesPerDay: number;
  // Pages read (search, profiles, following lists): reading is paced too
  readsPerDay: number;
}

export interface ActiveHours {
  // Local hours, 0–23; `end` is exclusive (9–18 means 09:00 to 17:59)
  start: number;
  end: number;
  // 0 Sunday … 6 Saturday
  days: number[];
}

/** What his approved replies teach (audience/style.ts). Shown in the app and reset by his click. */
export interface ReplyStyle {
  approved: number;
  edited: number;
  rejected: number;
  minChars: number;
  maxChars: number;
  // Share of approved replies that ask a question, 0–1
  questionShare: number;
  emoji: boolean;
  // A few approved replies, newest first, as the model's examples
  samples: string[];
  resetAt: number;
}

export type DoNotEngageReason = 'avi' | 'blocked' | 'muted';
export interface DoNotEngage {
  platform: AudiencePlatform;
  handle: string;
  reason: DoNotEngageReason;
  at: number;
}

export type AccountSource = 'search' | 'graph' | 'avi';
export type AccountStatus = 'queued' | 'planned' | 'engaged' | 'skipped' | 'dne';

export interface AudienceAccount {
  // `${platform}:${handle}`, the handle lower-case without @
  key: string;
  platform: AudiencePlatform;
  handle: string;
  name: string;
  bio: string;
  url: string;
  score: number;
  reasons: string[];
  source: AccountSource;
  // The account it was found through (graph), or the search
  via: string;
  status: AccountStatus;
  firstSeen: number;
  engagedAt: number | null;
  // Read from their profile after engaging; null not read yet
  followsBack: boolean | null;
  checkedAt: number | null;
  // Whether their following list was read (graph expansion), so it is read once
  expanded: boolean;
  // Words from their recent posts, for the topics (insight.ts)
  topics: string[];
}

export type ActionKind = 'follow' | 'like' | 'reply' | 'open';
export type ActionStatus = 'waiting' | 'approved' | 'running' | 'done' | 'failed' | 'skipped';

export interface PlannedAction {
  id: string;
  accountKey: string;
  platform: AudiencePlatform;
  kind: ActionKind;
  // The profile (follow, open) or the post (like, reply)
  url: string;
  // The post replied to or liked, as read from the page: outside content, shown and given to the model as data
  postText: string;
  // A reply's words (the draft, then what he approved)
  text: string;
  status: ActionStatus;
  // Ticked in the plan before he looked (a reply that fits his learned style)
  preTicked: boolean;
  approvedBy: 'avi' | 'free' | null;
  edited: boolean;
  createdAt: number;
  doneAt: number | null;
  runId: string | null;
  error: string | null;
}

export type LogKind =
  'follow' | 'like' | 'reply' | 'open' | 'read' | 'discover' | 'stop' | 'start' | 'skip' | 'dne' | 'approve';

export interface AudienceLogEntry {
  at: number;
  kind: LogKind;
  platform: AudiencePlatform | null;
  handle: string | null;
  url: string | null;
  ok: boolean;
  detail: string;
}

export interface AudienceStop {
  at: number;
  // 'challenge': the platform showed a check, warning or limit; 'avi': his click; 'error': too many failures
  reason: 'challenge' | 'avi' | 'error';
  detail: string;
}

/** One browser step (src/background/audience/steps.ts), kept with the run so a restart knows what it was. */
export type AudienceStep =
  | { kind: 'search'; platform: AudiencePlatform; query: string }
  | { kind: 'following'; platform: AudiencePlatform; handle: string }
  | { kind: 'profile'; platform: AudiencePlatform; handle: string }
  | { kind: 'follow'; platform: AudiencePlatform; handle: string }
  | { kind: 'like'; platform: AudiencePlatform; url: string }
  | { kind: 'reply'; platform: AudiencePlatform; url: string; text: string };

export interface WorkspaceAudience {
  workspaceId: string;
  enabled: boolean;
  // The workspace's "Audience builder" agent, made when it is switched on
  agentId: string | null;
  description: string;
  profile: TargetProfile;
  platforms: AudiencePlatform[];
  // 'free' only where the platform's rules allow unattended actions (audience/policy.ts)
  freeFire: boolean;
  caps: AudienceCaps;
  hours: ActiveHours;
  stopped: AudienceStop | null;
  style: ReplyStyle;
  doNotEngage: DoNotEngage[];
  accounts: AudienceAccount[];
  plan: PlannedAction[];
  log: AudienceLogEntry[];
  // Which search runs next, so searches take turns
  searchIndex: number;
  // The browser step running now, so a tick never starts a second one
  running: { kind: 'act' | 'read'; id: string; runId: string; startedAt: number; step: AudienceStep } | null;
  // Failures in a row; three stop the run
  failures: number;
  updatedAt: number;
}

export interface AudienceState {
  workspaces: Record<string, WorkspaceAudience>;
}

// Kept small enough for storage.local and for the app's picture
export const AUDIENCE_ACCOUNTS_MAX = 1500;
export const AUDIENCE_LOG_MAX = 1000;
export const AUDIENCE_DNE_MAX = 2000;
export const AUDIENCE_PLAN_KEPT = 200;

/**
 * What one audience-builder run may do (src/background/gate/engage.ts): read only, or one follow, one like, or one
 * reply with exactly these words, on this host. Written on the run's chat by background code only; nothing a page,
 * a model or a command from a page writes can set it.
 */
// `refused`: the gate turned one action down, so the step is over and every later action is refused too.
// `handle` is the one person a follow may follow; `url` the one post a like or reply may touch.
export type EngageGrant =
  | { allow: 'read'; host: string; used?: boolean; refused?: boolean }
  | { allow: 'follow'; host: string; handle: string; used?: boolean; refused?: boolean }
  | { allow: 'like'; host: string; url: string; used?: boolean; refused?: boolean }
  | { allow: 'reply'; host: string; url: string; text: string; used?: boolean; refused?: boolean };
