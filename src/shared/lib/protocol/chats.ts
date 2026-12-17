import { z } from 'zod';

/**
 * The Ava window's chats (docs/desktop-chat-parity.md): the list, one chat's messages with their tool steps and
 * attachments, the turn as it streams, Stop, edit-and-resend, compaction and a model per chat. Routes are under
 * /desktop/v1/chats/ (the window's view door). Re-exported by companion.ts; kept apart so parallel work on the protocol
 * does not collide. Imports nothing from companion.ts (it re-exports this file).
 */

export const DESKTOP_CHATS_ROUTES = {
  list: '/desktop/v1/chats/list',
  get: '/desktop/v1/chats/get',
  send: '/desktop/v1/chats/send',
  live: '/desktop/v1/chats/live',
  stop: '/desktop/v1/chats/stop',
  rewind: '/desktop/v1/chats/rewind',
  rename: '/desktop/v1/chats/rename',
  pin: '/desktop/v1/chats/pin',
  remove: '/desktop/v1/chats/delete',
  compact: '/desktop/v1/chats/compact',
  model: '/desktop/v1/chats/model',
  branch: '/desktop/v1/chats/branch',
  auto: '/desktop/v1/chats/auto',
  // What was said in a hands-free conversation, kept in the chat as text (#434)
  voice: '/desktop/v1/chats/voice',
  // Which workspace a chat is filed in (#418); none is General
  workspace: '/desktop/v1/chats/workspace',
} as const;

const chatId = z.string().regex(/^dc_[a-z0-9]{8,40}$/);
const requestId = z.string().min(8).max(100);
// A workspace's id as the browser keeps it; null is General
const chatWorkspaceId = z.string().min(1).max(80).nullable();

export const CHAT_TEXT_MAX = 20_000;
export const ATTACHMENTS_MAX = 4;
// A text file's words; a picture after the window shrank it (base64). The view door takes 512 KB in all
export const ATTACHMENT_TEXT_MAX = 100_000;
export const ATTACHMENT_IMAGE_MAX = 400_000;
export const ATTACHMENTS_TOTAL_MAX = 450_000;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export const chatAttachmentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    name: z.string().trim().min(1).max(200),
    mime: z.string().max(100),
    size: z.number().int().nonnegative(),
    content: z.string().max(ATTACHMENT_TEXT_MAX),
  }),
  z.object({
    kind: z.literal('image'),
    name: z.string().trim().min(1).max(200),
    mime: z.enum(IMAGE_TYPES),
    size: z.number().int().nonnegative(),
    content: z
      .string()
      .max(ATTACHMENT_IMAGE_MAX)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'A picture is sent as base64.'),
  }),
]);
export type ChatAttachment = z.infer<typeof chatAttachmentSchema>;

export const chatsSendRequestSchema = z
  .object({
    requestId,
    chatId,
    text: z.string().trim().max(CHAT_TEXT_MAX),
    attachments: z.array(chatAttachmentSchema).max(ATTACHMENTS_MAX).default([]),
    // He said it aloud (talk or hands-free): kept with a voice mark
    voice: z.boolean().optional(),
    // Where a new chat is filed (the workspace on screen when he started it); ignored once the chat has messages
    workspaceId: chatWorkspaceId.optional(),
  })
  .refine(request => request.text.length > 0 || request.attachments.length > 0, 'Say something or attach a file.')
  .refine(
    request => request.attachments.reduce((sum, file) => sum + file.content.length, 0) <= ATTACHMENTS_TOTAL_MAX,
    'The attachments are too big together. Attach fewer, or smaller ones.',
  );

// `workspace` left out lists every chat; null lists General (chats in no workspace); an id, that workspace's
export const chatsListRequestSchema = z.object({
  query: z.string().max(200).default(''),
  workspace: chatWorkspaceId.optional(),
});
// His move of a chat to another workspace, or back to General (null)
export const chatsWorkspaceRequestSchema = z.object({ requestId, chatId, workspaceId: chatWorkspaceId });
/**
 * A hands-free conversation's words (#434): what he said and what Ava said aloud, written down, kept in the chat so it
 * is in his history and search. Kept as said: no turn runs for them.
 */
export const VOICE_LINES_MAX = 20;
export const VOICE_LINE_MAX = 8000;
export const chatsVoiceRequestSchema = z.object({
  requestId,
  chatId,
  lines: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(VOICE_LINE_MAX) }))
    .min(1)
    .max(VOICE_LINES_MAX),
  // Where a new chat is filed, as with a first send; ignored once the chat has messages
  workspaceId: chatWorkspaceId.optional(),
});
export const chatsVoiceReplySchema = z.object({ ok: z.literal(true), kept: z.number().int() });

export const chatIdRequestSchema = z.object({ chatId });
export const chatsLiveRequestSchema = z.object({
  chatId,
  version: z.number().int().nonnegative().default(0),
  // What this window can draw beyond a permission card: Ava only asks a question where one is on screen
  cards: z.array(z.enum(['question'])).optional(),
});
// A new chat with this one's messages up to this one (Claude Code's fork)
export const chatsBranchRequestSchema = z.object({ requestId, chatId, messageId: z.number().int().positive() });
export const chatsBranchReplySchema = z.object({ ok: z.literal(true), chatId: z.string(), copied: z.number() });
export const chatsRewindRequestSchema = z.object({ requestId, chatId, messageId: z.number().int().positive() });
export const chatsRenameRequestSchema = z.object({ requestId, chatId, title: z.string().max(200) });
export const chatsPinRequestSchema = z.object({ requestId, chatId, pinned: z.boolean() });
export const chatsRemoveRequestSchema = z.object({ requestId, chatId });
export const chatsCompactRequestSchema = z.object({ requestId, chatId });
// null: the model set in Settings. Same provider and key as that one, so only the name is chosen
export const chatsModelRequestSchema = z.object({
  requestId,
  chatId,
  model: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[\w.:/@+-]+$/)
    .nullable(),
});

// Auto mode (#211): his switch, per chat
export const chatsAutoRequestSchema = z.object({ requestId, chatId, on: z.boolean() });

export const chatToolStepSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.string(),
  output: z.string(),
  ok: z.boolean(),
  // Went ahead without asking: the chat is in Auto mode
  auto: z.boolean().optional(),
});
export type ChatToolStep = z.infer<typeof chatToolStepSchema>;

/** A helper of a chat as the window shows it (docs/agent-ui/spec.md §3.4). `can` and `cant` are Ava Brain's words. */
export const HELPER_STATUSES = ['queued', 'working', 'done', 'failed', 'stopped', 'expired', 'interrupted'] as const;
export const helperViewSchema = z.object({
  id: z.string(),
  // A model's words: shown in quotes, after fixed words
  title: z.string().max(40),
  status: z.enum(HELPER_STATUSES),
  can: z.string(),
  cant: z.string(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  // One of its requests waits for his click
  needsYou: z.boolean(),
  // When that request was asked, for the one reminder
  askedAt: z.number().nullable().default(null),
});
export type HelperView = z.infer<typeof helperViewSchema>;
const helperId = z.string().regex(/^hp_[a-f0-9]{8,40}$/);
export const DESKTOP_HELPERS_ROUTES = {
  get: '/desktop/v1/helpers/get',
  stop: '/desktop/v1/helpers/stop',
  message: '/desktop/v1/helpers/message',
} as const;
export const helpersGetRequestSchema = z.object({ chatId, id: helperId });
export const helpersGetReplySchema = z.object({
  ok: z.literal(true),
  helper: helperViewSchema,
  job: z.string(),
  report: z.string().nullable(),
  messages: z.array(z.object({ role: z.enum(['chat', 'helper']), text: z.string(), at: z.number() })),
});
export type HelperDetail = z.infer<typeof helpersGetReplySchema>;
// No id: every helper of the chat
export const helpersStopRequestSchema = z.object({ requestId, chatId, id: helperId.optional() });
export const helpersStopReplySchema = z.object({ ok: z.literal(true), stopped: z.number() });
export const helpersMessageRequestSchema = z.object({
  requestId,
  chatId,
  id: helperId,
  text: z.string().trim().min(1).max(4000),
});
// `note`: why it was not sent, in plain words
export const helpersMessageReplySchema = z.object({
  ok: z.literal(true),
  sent: z.boolean(),
  note: z.string().nullable(),
});

export const chatListItemSchema = z.object({
  id: chatId,
  title: z.string(),
  pinned: z.boolean(),
  updatedAt: z.number(),
  messages: z.number(),
  model: z.string().nullable(),
  // The sites the chat is about, newest first (#213); an older Ava Brain sends none
  sites: z.array(z.string()).default([]),
  // Its helpers at work or ended in the last day, for the rows under it; an older Ava Brain sends none
  helpers: z.array(helperViewSchema).optional(),
  // Some of it was said aloud (#434)
  voice: z.boolean().optional(),
  // The workspace it is filed in; null is General. An older Ava Brain sends none: General
  workspaceId: z.string().nullable().default(null),
});
export type ChatListItem = z.infer<typeof chatListItemSchema>;
export const chatsListReplySchema = z.object({ ok: z.literal(true), chats: z.array(chatListItemSchema) });

export const chatMessageSchema = z.object({
  id: z.number().int().positive(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  at: z.number(),
  tools: z.array(chatToolStepSchema),
  attachments: z.array(
    z.object({ name: z.string(), kind: z.enum(['text', 'image']), mime: z.string(), size: z.number() }),
  ),
  // Not his words: what one of the chat's helpers said (docs/agent-ui/spec.md §3.4). Shown as a quote, never as him
  from: z.object({ kind: z.literal('helper'), id: z.string(), title: z.string() }).optional(),
  // Said aloud, written down (#434)
  via: z.literal('voice').optional(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const chatLivePartSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  chatToolStepSchema.extend({ kind: z.literal('tool'), running: z.boolean() }),
]);
export type ChatLivePart = z.infer<typeof chatLivePartSchema>;
export const chatLiveSchema = z.object({
  version: z.number(),
  startedAt: z.number(),
  phase: z.enum(['thinking', 'compacting', 'answering']),
  parts: z.array(chatLivePartSchema),
  // Waiting to try the model again (#212); an older Ava Brain sends none
  retry: z
    .object({
      attempt: z.number(),
      of: z.number(),
      until: z.number(),
      why: z.enum(['rate-limit', 'busy', 'unreachable']),
    })
    .nullable()
    .default(null),
});
export type ChatLive = z.infer<typeof chatLiveSchema>;

export const chatsGetReplySchema = z.object({
  ok: z.literal(true),
  chat: z.object({
    id: chatId,
    title: z.string(),
    pinned: z.boolean(),
    model: z.string().nullable(),
    // Auto mode (#211); an older Ava Brain sends none
    auto: z.boolean().default(false),
    // The workspace it is filed in; null is General
    workspaceId: z.string().nullable().default(null),
    messages: z.array(chatMessageSchema),
    // Older messages the model reads as this summary (all still shown)
    summary: z.object({ upTo: z.number(), at: z.number() }).nullable(),
    busy: z.boolean(),
  }),
});
export type ChatView = z.infer<typeof chatsGetReplySchema>['chat'];

// Everything that waits for his click in a chat, and what became of it (docs/agent-ui/spec.md §3.1)
export const INTERACTION_STATUSES = ['open', 'answered', 'denied', 'skipped', 'expired', 'withdrawn'] as const;
// A permission card's words (docs/agent-ui/spec.md §3.2): made by Ava Brain's code, never by a model
export const askCardSchema = z.object({
  // The question as a plain sentence
  ask: z.string(),
  // What happens, in one line
  effect: z.string(),
  // It cannot be undone
  final: z.boolean(),
  where: z.string().nullable(),
  // Exactly what would be sent, whole (payloadCut: it was too long to show whole)
  payload: z.string(),
  payloadCut: z.boolean(),
  // Why Ava asks: one of a fixed list
  why: z.string(),
  // Allow once must be held, not clicked: a delete that cannot be undone
  hold: z.boolean().optional(),
  // A cost card (§3.6): something that costs more or repeats, on a named target. Allow once only
  cost: z.boolean().optional(),
  // More lines of the card, in order ("Change": "a → b", "Cost": "…")
  facts: z
    .array(z.object({ label: z.string(), value: z.string() }))
    .max(6)
    .optional(),
});
export type AskCardView = z.infer<typeof askCardSchema>;
/** Questions Ava puts to him (docs/agent-ui/spec.md §3.3): the words are a model's, shown as plain text. */
export const questionSchema = z.object({
  questions: z
    .array(
      z.object({
        header: z.string(),
        question: z.string(),
        multiSelect: z.boolean(),
        // The first option is the one Ava would pick
        recommended: z.boolean(),
        options: z
          .array(z.object({ label: z.string(), description: z.string() }))
          .min(2)
          .max(4),
      }),
    )
    .min(1)
    .max(4),
  // The chat had read outside content when Ava asked: the card says so
  fromOutside: z.boolean().optional(),
  // What he answered, once he has
  answers: z
    .array(z.object({ question: z.string(), picked: z.array(z.string()), other: z.string().optional() }))
    .optional(),
});
export type QuestionView = z.infer<typeof questionSchema>;
// One question's answer from the window: the options he picked, by place, and his own words for "Other"
export const questionAnswerSchema = z.object({
  picked: z.array(z.number().int().min(0).max(3)).max(4),
  other: z.string().trim().max(500).optional(),
});
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

export const interactionSchema = z.object({
  id: z.string(),
  kind: z.enum(['approval', 'question', 'handover']),
  // Who asked: the chat itself, or (later) one of its helpers or a job
  origin: z.object({
    kind: z.enum(['chat', 'helper', 'job']),
    id: z.string().optional(),
    title: z.string().optional(),
  }),
  status: z.enum(INTERACTION_STATUSES),
  createdAt: z.number(),
  expiresAt: z.number(),
  settledAt: z.number().nullable(),
  approval: z
    .object({
      // What Ava would do, with its inputs: the first line names it
      action: z.string(),
      // For typing "YES 1234"; null once the request is closed
      code: z.string().nullable(),
      canAlways: z.boolean(),
      // "Allow for this job": until Ava finishes this answer (an older Ava Brain offers none)
      canJob: z.boolean().optional(),
      // What "Always" would cover when it is less than the whole tool ("example.com")
      alwaysScope: z.string().optional(),
      // The card's words; an older Ava Brain sends none and the card shows `action`
      card: askCardSchema.optional(),
    })
    .optional(),
  question: questionSchema.optional(),
  // A browser step's request (§3.5): the extension owns it. `canAnswer` false: only its panel in Brave can answer
  browser: z.object({ handover: z.boolean(), canAnswer: z.boolean() }).optional(),
  // His answer: only ever his click in the window or his typed code
  answer: z
    .object({
      // 'panel': answered in the extension's own panel in Brave (a browser step only)
      via: z.enum(['window', 'typed-code', 'panel']),
      choice: z.string(),
      at: z.number(),
      // His note with the answer, kept on the card
      note: z.string().optional(),
    })
    .nullable(),
});
export type InteractionView = z.infer<typeof interactionSchema>;

export const DESKTOP_INTERACTIONS_ROUTES = {
  answer: '/desktop/v1/interactions/answer',
  answerQuestion: '/desktop/v1/interactions/answer-question',
  // What waits for his click in any chat, for Home (#418): read-only, nothing is answered there
  waiting: '/desktop/v1/interactions/waiting',
} as const;
export const INTERACTIONS_WAITING_SHOWN = 20;
export const interactionsWaitingReplySchema = z.object({
  ok: z.literal(true),
  total: z.number().int().nonnegative(),
  items: z
    .array(
      z.object({
        id: z.string(),
        chatId: z.string(),
        // The chat's own name, when it has one
        chatTitle: z.string().nullable(),
        kind: z.enum(['approval', 'question', 'handover']),
        // The ask in one line: the card's question, else the action
        title: z.string().max(200),
        createdAt: z.number(),
        expiresAt: z.number(),
      }),
    )
    .max(INTERACTIONS_WAITING_SHOWN),
});
export type InteractionsWaitingReply = z.infer<typeof interactionsWaitingReplySchema>;
export const interactionsAnswerQuestionRequestSchema = z.object({
  requestId,
  chatId,
  id: z.string().regex(/^int_[a-z0-9]{8,40}$/),
  // Skip, or an answer for every question in order
  skip: z.boolean(),
  answers: z.array(questionAnswerSchema).max(4).default([]),
});
export const interactionsAnswerRequestSchema = z.object({
  requestId,
  chatId,
  id: z.string().regex(/^int_[a-z0-9]{8,40}$/),
  choice: z.enum(['once', 'job', 'always', 'deny']),
  // His own words with his answer ("Add note"), passed to Ava as part of the step's result
  note: z.string().trim().max(200).optional(),
});
export const interactionsAnswerReplySchema = z.object({ ok: z.literal(true), settled: z.boolean() });

export const chatsLiveReplySchema = z.object({
  ok: z.literal(true),
  busy: z.boolean(),
  live: chatLiveSchema.nullable(),
  // Asks waiting for his click (PR 2); an older Ava Brain sends none
  asks: z
    .array(z.object({ code: z.string(), action: z.string(), until: z.number(), canAlways: z.boolean() }))
    .default([]),
  // The same asks as kept records, with the closed ones of the last day; an older Ava Brain sends none (then the
  // window shows the ask as a plain note, and "YES <code>" answers it)
  interactions: z.array(interactionSchema).optional(),
  // The chat's helpers at work or ended in the last day; an older Ava Brain sends none
  helpers: z.array(helperViewSchema).optional(),
});
export const chatsSendReplySchema = z.object({ ok: z.literal(true), browserOpen: z.boolean() });
export const chatsOkReplySchema = z.object({ ok: z.literal(true) });
// Rewind gives back the removed message's attachments (an older Ava Brain sends none)
export const chatsRewindReplySchema = z.object({
  ok: z.literal(true),
  attachments: z.array(chatAttachmentSchema).default([]),
});

// Permissions (docs/desktop-chat-parity.md, PR 2): the mode, a rule per tool, the cards' clicks and the log

export const DESKTOP_PERMISSIONS_ROUTES = {
  read: '/desktop/v1/permissions/read',
  mode: '/desktop/v1/permissions/mode',
  tool: '/desktop/v1/permissions/tool',
  reset: '/desktop/v1/permissions/reset',
  log: '/desktop/v1/permissions/log',
  clearLog: '/desktop/v1/permissions/clear-log',
  decide: '/desktop/v1/permissions/decide',
  ruleRemove: '/desktop/v1/permissions/rule-remove',
  // His click: for a few minutes a browser may pair without a code, replacing the one paired
  pairAgain: '/desktop/v1/permissions/pair-again',
} as const;

export const PERMISSION_MODES = ['ask', 'auto', 'read-only'] as const;
export const TOOL_POLICIES = ['ask', 'always', 'off'] as const;
export const permissionModeSchema = z.enum(PERMISSION_MODES);
export const toolPolicyChoiceSchema = z.enum(TOOL_POLICIES);

export const permissionsModeRequestSchema = z.object({
  requestId,
  mode: permissionModeSchema,
  // His yes on the window's "are you sure" for a mode that skips asks (Auto-accept); Ava Brain refuses it without
  confirmed: z.boolean().optional(),
});
export const permissionsToolRequestSchema = z.object({
  requestId,
  tool: z.string().regex(/^[a-z_]{2,40}$/),
  // null: back to how Ava came
  policy: toolPolicyChoiceSchema.nullable(),
});
export const permissionsResetRequestSchema = z.object({ requestId });
export const permissionsLogRequestSchema = z.object({
  limit: z.number().int().min(1).max(500).default(200),
  tool: z.string().max(40).optional(),
});
export const permissionsDecideRequestSchema = z.object({
  requestId,
  chatId,
  code: z.string().regex(/^\d{4}$/),
  decision: z.enum(['once', 'always', 'deny']),
});

export const permissionToolSchema = z.object({
  name: z.string(),
  label: z.string(),
  kind: z.enum(['read', 'change', 'send', 'act']),
  description: z.string(),
  policy: toolPolicyChoiceSchema,
  set: z.boolean(),
  at: z.number().nullable(),
  locked: z.boolean(),
});
export type PermissionTool = z.infer<typeof permissionToolSchema>;
export const permissionRuleSchema = z.object({
  tool: z.string(),
  label: z.string(),
  // What it covers, as he reads it ("example.com")
  scope: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  uses: z.number().int(),
  // When it ends and Ava asks again (#169); an older Ava Brain sends none
  expiresAt: z.number().nullable().default(null),
});
export type PermissionRule = z.infer<typeof permissionRuleSchema>;
export const permissionsRuleRemoveRequestSchema = z.object({
  requestId,
  tool: z.string().regex(/^[a-z_]{2,40}$/),
  scope: z.string().min(1).max(260),
});
export const permissionsPairAgainReplySchema = z.object({ ok: z.literal(true), until: z.number() });
export const permissionsReadReplySchema = z.object({
  ok: z.literal(true),
  mode: permissionModeSchema,
  tools: z.array(permissionToolSchema),
  // His "Always allow" for one site (docs/agent-ui/spec.md §3.2); an older Ava Brain sends none
  rules: z.array(permissionRuleSchema).default([]),
});
export type PermissionsView = z.infer<typeof permissionsReadReplySchema>;

/**
 * Why a tool call went ahead, was asked about, or was refused (#176): a code, never content. Counted in Settings ›
 * Permissions, so a rule that never answers, or too many asks, shows.
 * - rule: his "Always allow" answered; default: Ava's own default let it run (no rule of his);
 * - asked: no rule, so he was asked; send-asks: a message to someone always asks, whatever is set;
 * - job: his "Allow for this job" earlier in the same answer let it go ahead;
 * - helper: refused, a helper was not given this tool;
 * - cost: asked because it costs more or would repeat (no rule or mode skips that);
 * - auto: Auto mode let it go ahead; too-long: asked, and "Always" was not offered (inputs too long to show whole);
 * - tainted: refused, the turn read outside content; unattended: refused, the run could not ask him;
 * - off / read-only: refused by his setting.
 */
export const PERMISSION_REASONS = [
  'rule',
  'default',
  'asked',
  'send-asks',
  'auto',
  'too-long',
  'job',
  'cost',
  'helper',
  'tainted',
  'unattended',
  'off',
  'read-only',
  // A file or folder Ava may not touch (security/paths.ts)
  'protected',
  // A setting change that skips asks, without his yes on the confirm
  'unconfirmed',
] as const;
export type PermissionReason = (typeof PERMISSION_REASONS)[number];
export const permissionLogEntrySchema = z.object({
  id: z.number(),
  at: z.number(),
  conversation: z.string(),
  tool: z.string(),
  summary: z.string(),
  outcome: z.string(),
  // Absent in entries from before #176
  reason: z.string().nullable().default(null),
});
export type PermissionLogEntry = z.infer<typeof permissionLogEntrySchema>;
export const permissionsLogReplySchema = z.object({
  ok: z.literal(true),
  entries: z.array(permissionLogEntrySchema),
  // Over the whole log kept, not only the entries shown
  reasons: z.record(z.string(), z.number().int()).default({}),
});

export const pendingAskSchema = z.object({
  code: z.string(),
  action: z.string(),
  until: z.number(),
  canAlways: z.boolean(),
});
export type PendingAskView = z.infer<typeof pendingAskSchema>;
export const permissionsDecideReplySchema = z.object({ ok: z.literal(true), settled: z.boolean() });
