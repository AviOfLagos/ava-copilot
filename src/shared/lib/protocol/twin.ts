import { z } from 'zod';

/**
 * The twin between Ava Brain, the Ava window and the extension (docs/twin). The twin itself is the package in
 * `twin/`; these are the shapes its host (Ava Brain) answers with. The window's routes are 'desktop' routes, the
 * extension's are paired 'api' routes. Nothing here sends a message: the twin only ever returns words.
 */

// The Twin page in the Ava window
export const DESKTOP_TWIN_ROUTES = {
  overview: '/desktop/v1/twin/overview',
  settings: '/desktop/v1/twin/settings',
  addSource: '/desktop/v1/twin/sources/add',
  removeSource: '/desktop/v1/twin/sources/remove',
  cloudSource: '/desktop/v1/twin/sources/cloud',
  people: '/desktop/v1/twin/people',
  answer: '/desktop/v1/twin/people/answer',
  setPerson: '/desktop/v1/twin/people/set',
  forgetPerson: '/desktop/v1/twin/people/forget',
  voice: '/desktop/v1/twin/voice',
  addRule: '/desktop/v1/twin/voice/rules/add',
  removeRule: '/desktop/v1/twin/voice/rules/remove',
  rebuild: '/desktop/v1/twin/voice/rebuild',
  activate: '/desktop/v1/twin/voice/activate',
  waiting: '/desktop/v1/twin/waiting',
  draft: '/desktop/v1/twin/draft',
  feedback: '/desktop/v1/twin/feedback',
  quizNext: '/desktop/v1/twin/quiz/next',
  quizAnswer: '/desktop/v1/twin/quiz/answer',
  forgetAll: '/desktop/v1/twin/forget',
} as const;

// Calls that may take long (reading a large export, a model on this Mac writing a draft, or waiting their turn
// behind either): the window gives these minutes, not seconds, before it says Ava Brain did not answer
export const TWIN_SLOW_ROUTES: readonly string[] = [
  DESKTOP_TWIN_ROUTES.settings,
  DESKTOP_TWIN_ROUTES.addSource,
  DESKTOP_TWIN_ROUTES.rebuild,
  DESKTOP_TWIN_ROUTES.draft,
  DESKTOP_TWIN_ROUTES.quizNext,
  DESKTOP_TWIN_ROUTES.forgetAll,
];

// The extension: what it read in a chat, how to write to this person, and what became of a draft
export const TWIN_API_ROUTES = {
  status: '/v1/twin/status',
  observe: '/v1/twin/observe',
  guidance: '/v1/twin/guidance',
  feedback: '/v1/twin/feedback',
} as const;

export const TWIN_TEXT_MAX = 4000;
export const TWIN_OBSERVE_MAX = 300;
export const TWIN_GROUPS = ['family', 'friend', 'work', 'customer', 'other'] as const;
const twinGroup = z.enum(TWIN_GROUPS);
const twinScope = z.string().regex(/^(all|group:[a-z]+|person:\d+)$/);
const twinId = z.number().int().positive();
const text = z.string().max(TWIN_TEXT_MAX);
const chatName = z.string().trim().min(1).max(200);
const platform = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,30}$/)
  .default('whatsapp');

export const twinSettingsSchema = z.object({
  enabled: z.boolean(),
  myNames: z.array(z.string().max(120)).max(20),
  dialCode: z.string().nullable(),
  autoImport: z.boolean(),
  cloudDrafts: z.boolean(),
  // The people Ava already has are one of its sources (until he removes them)
  hostPeople: z.boolean(),
});
export type TwinSettingsView = z.infer<typeof twinSettingsSchema>;

export const twinSourceSchema = z.object({
  id: z.number().int(),
  kind: z.string(),
  label: z.string(),
  status: z.enum(['reading', 'ok', 'failed']),
  cloud: z.boolean(),
  addedAt: z.number(),
  readAt: z.number().nullable(),
  error: z.string().nullable(),
  conversations: z.number().int(),
  messages: z.number().int(),
  mine: z.number().int(),
});
export type TwinSourceView = z.infer<typeof twinSourceSchema>;

export const twinQuizStatsSchema = z.object({
  asked: z.number().int(),
  fooled: z.number().int(),
  rate: z.number().nullable(),
  low: z.number().nullable(),
  high: z.number().nullable(),
});
export type TwinQuizStats = z.infer<typeof twinQuizStatsSchema>;

export const twinOverviewReplySchema = z.object({
  ok: z.literal(true),
  settings: twinSettingsSchema,
  counts: z.object({
    messages: z.number().int(),
    mine: z.number().int(),
    people: z.number().int(),
    questions: z.number().int(),
    pairs: z.number().int(),
  }),
  // The style it writes from now; null until it has learned from his own messages
  model: z.object({ version: z.number().int(), builtAt: z.number(), messages: z.number().int() }).nullable(),
  quiz: twinQuizStatsSchema,
  sources: z.array(twinSourceSchema),
  kinds: z.array(z.object({ kind: z.string(), label: z.string() })),
  // Ava's model, as the twin may use it: none set, on this Mac, or a cloud one (asked for only where he allowed)
  writer: z.enum(['none', 'local', 'cloud']),
});
export type TwinOverview = z.infer<typeof twinOverviewReplySchema>;

export const twinSettingsRequestSchema = z.object({
  enabled: z.boolean().optional(),
  autoImport: z.boolean().optional(),
  cloudDrafts: z.boolean().optional(),
  hostPeople: z.boolean().optional(),
  // His own name as an app shows it in exports, added to the ones known
  addName: z.string().trim().min(1).max(120).optional(),
  dialCode: z
    .string()
    .regex(/^\d{1,4}$/)
    .nullable()
    .optional(),
});

export const twinAddSourceRequestSchema = z.object({
  path: z.string().min(1).max(4000),
  kind: z.string().max(60).optional(),
});
export const twinAddSourceReplySchema = z.object({
  ok: z.literal(true),
  // It could not tell which side of the chats is him: the page asks his name as that app shows it, then adds again
  needsName: z.boolean(),
  imported: z.array(
    z.object({
      label: z.string(),
      kind: z.string(),
      conversations: z.number().int(),
      messages: z.number().int(),
      mine: z.number().int(),
      people: z.number().int(),
    }),
  ),
  failed: z.array(z.object({ name: z.string(), message: z.string() })),
  questions: z.number().int(),
});
export type TwinAddSourceReply = z.infer<typeof twinAddSourceReplySchema>;

export const twinSourceRequestSchema = z.object({ id: twinId });
export const twinCloudSourceRequestSchema = z.object({ id: twinId, allowed: z.boolean() });
export const twinOkReplySchema = z.object({ ok: z.literal(true) });

export const twinPersonSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  group: twinGroup,
  groupBy: z.enum(['twin', 'user']),
  never: z.boolean(),
  // `never` only because someone with the same name on the same app is, until he says whether they are one person
  covered: z.boolean(),
  // Where the twin knows them: "WhatsApp · +234 801…", "Instagram · @name"
  handles: z.array(z.object({ platform: z.string(), kind: z.string(), display: z.string() })),
  mine: z.number().int(),
  theirs: z.number().int(),
  lastAt: z.number().nullable(),
});
export type TwinPersonView = z.infer<typeof twinPersonSchema>;

export const twinQuestionSchema = z.object({
  id: z.number().int(),
  // Why it asks, in plain words ("the same first name")
  why: z.array(z.string()),
  a: twinPersonSchema,
  b: twinPersonSchema,
});
export type TwinQuestionView = z.infer<typeof twinQuestionSchema>;

export const TWIN_PEOPLE_SHOWN = 200;
export const twinPeopleRequestSchema = z.object({ query: z.string().max(200).default('') });
export const twinPeopleReplySchema = z.object({
  ok: z.literal(true),
  people: z.array(twinPersonSchema).max(TWIN_PEOPLE_SHOWN),
  total: z.number().int(),
  questions: z.array(twinQuestionSchema),
});
export type TwinPeopleReply = z.infer<typeof twinPeopleReplySchema>;

export const twinAnswerRequestSchema = z.object({ id: twinId, answer: z.enum(['same', 'different']) });
export const twinSetPersonRequestSchema = z.object({
  id: twinId,
  group: twinGroup.optional(),
  never: z.boolean().optional(),
});
export const twinPersonReplySchema = z.object({ ok: z.literal(true), person: twinPersonSchema });

export const twinVoiceRequestSchema = z.object({ scope: twinScope.default('all') });
export const twinVoiceReplySchema = z.object({
  ok: z.literal(true),
  scope: z.string(),
  // How he writes there, a sentence a habit; null until something is learned
  card: z
    .object({
      sentences: z.array(z.string()),
      messages: z.number().int(),
      // The wider scope the numbers lean on when this one has few messages ('all', 'group:work')
      basis: z.string(),
    })
    .nullable(),
  rules: z.array(z.object({ id: z.number().int(), scope: z.string(), text: z.string() })),
  versions: z.array(
    z.object({
      version: z.number().int(),
      builtAt: z.number(),
      active: z.boolean(),
      messages: z.number().int(),
      note: z.string(),
    }),
  ),
  // What became of drafts, by the style version that wrote them
  stats: z.array(
    z.object({
      version: z.number().int().nullable(),
      drafts: z.number().int(),
      used: z.number().int(),
      edited: z.number().int(),
      rejected: z.number().int(),
      notMe: z.number().int(),
      // Of those answers, the ones read off the chat (what he really sent) instead of pressed
      seen: z.number().int().default(0),
    }),
  ),
});
export type TwinVoiceReply = z.infer<typeof twinVoiceReplySchema>;

export const twinAddRuleRequestSchema = z.object({
  scope: twinScope.default('all'),
  text: z.string().trim().min(1).max(300),
});
export const twinRemoveRuleRequestSchema = z.object({ id: twinId });
export const twinActivateRequestSchema = z.object({ version: twinId });

// Who is waiting on him: a message of theirs with no answer, or a promise of his not kept, best case first
export const TWIN_NEXT_KINDS = ['reply', 'follow_up', 'move_app'] as const;
export const twinWaitingSchema = z.object({
  person: z.object({ id: twinId, name: z.string(), group: twinGroup }),
  kind: z.enum(TWIN_NEXT_KINDS),
  // The app the chat is in, and for move_app the one they answer faster in
  platform: z.string(),
  to: z.string().nullable(),
  // What they said last, for a reply: what a draft would answer. Empty otherwise
  incoming: z.string(),
  // When the chat last moved, and when the twin last read it (null: it cannot say)
  at: z.number(),
  readAt: z.number().nullable(),
  // Why, in a sentence: how long ago, and how soon he usually answers
  why: z.string(),
});
export type TwinWaitingView = z.infer<typeof twinWaitingSchema>;
export const TWIN_WAITING_SHOWN = 12;
export const twinWaitingReplySchema = z.object({
  ok: z.literal(true),
  waiting: z.array(twinWaitingSchema).max(TWIN_WAITING_SHOWN),
});
export type TwinWaitingReply = z.infer<typeof twinWaitingReplySchema>;

export const twinDraftRequestSchema = z.object({
  person: twinId.optional(),
  incoming: text.default(''),
  // What he wants said, when he gave it ("tell her I'll be late")
  ask: text.default(''),
});
export const twinDraftReplySchema = z.object({
  ok: z.literal(true),
  id: z.number().int().nullable(),
  candidates: z.array(z.object({ text: z.string(), predictor: z.string(), score: z.number() })),
  // His own past answers the draft leaned on
  examples: z.array(z.object({ incoming: z.string().nullable(), reply: z.string() })),
  sensitive: z.enum(['money', 'legal', 'medical']).nullable(),
  generator: z.enum(['none', 'local', 'cloud']),
  version: z.number().int().nullable(),
  reason: z.enum(['never_twin', 'nothing_learned', 'nothing_similar']).nullable(),
});
export type TwinDraftReply = z.infer<typeof twinDraftReplySchema>;

export const TWIN_FEEDBACK_KINDS = ['used', 'edited', 'rejected', 'not_me'] as const;
export const twinFeedbackRequestSchema = z.object({
  draftId: twinId,
  kind: z.enum(TWIN_FEEDBACK_KINDS),
  // The words he went with, or would have used
  final: text.optional(),
});
export const twinFeedbackReplySchema = z.object({ ok: z.literal(true), learned: z.boolean() });

export const twinQuizRoundSchema = z.object({
  id: z.number().int(),
  incoming: z.string(),
  first: z.string(),
  second: z.string(),
});
// `skip`: the round on the page that he would rather not judge; it is not counted and not shown again
export const twinQuizNextRequestSchema = z.object({ skip: twinId.optional() });
export const twinQuizNextReplySchema = z.object({
  ok: z.literal(true),
  // null: not enough of his own replies yet to ask
  round: twinQuizRoundSchema.nullable(),
  stats: twinQuizStatsSchema,
});
export type TwinQuizNextReply = z.infer<typeof twinQuizNextReplySchema>;
export const twinQuizAnswerRequestSchema = z.object({ id: twinId, pick: z.enum(['first', 'second']) });
export const twinQuizAnswerReplySchema = z.object({
  ok: z.literal(true),
  correct: z.boolean(),
  real: z.string(),
  draft: z.string(),
  stats: twinQuizStatsSchema,
});
export type TwinQuizAnswerReply = z.infer<typeof twinQuizAnswerReplySchema>;

export const twinForgetAllRequestSchema = z.object({ confirm: z.literal(true) });

// ── The extension ────────────────────────────────────────────────────────────────────────────────────────────────
// Whether he has the twin on: asked first, so that nothing of a chat is sent while it is off
export const twinStatusReplySchema = z.object({ ok: z.literal(true), on: z.boolean() });

// A chat it read on a page he has open. Kept only while the twin is on; `on: false` says it was not.
export const twinObserveRequestSchema = z.object({
  platform,
  chat: chatName,
  group: z.boolean().default(false),
  messages: z
    .array(
      z.object({
        mine: z.boolean(),
        text: z.string().max(20_000),
        at: z.number().nullable().optional(),
        sender: z.string().max(200).optional(),
        // Something that is not handed over (a photo, a voice note) stood in the chat before this message
        gap: z.boolean().optional(),
      }),
    )
    .max(TWIN_OBSERVE_MAX),
});
export type TwinObserveRequest = z.input<typeof twinObserveRequestSchema>;
export const twinObserveReplySchema = z.object({ ok: z.literal(true), on: z.boolean(), added: z.number().int() });

// How he writes to the person in this chat, as a block for the caller's own prompt. `cloud` is true unless the
// caller's model runs on this computer: his past messages are then given only where he allowed it.
export const twinGuidanceRequestSchema = z.object({
  platform,
  chat: chatName,
  incoming: text.default(''),
  cloud: z.boolean().default(true),
});
export type TwinGuidanceRequest = z.input<typeof twinGuidanceRequestSchema>;
export const twinGuidanceReplySchema = z.object({
  ok: z.literal(true),
  on: z.boolean(),
  // null: nothing learned yet, or he said never to write as him to this person
  text: z.string().nullable(),
  version: z.number().int().nullable(),
  sensitive: z.enum(['money', 'legal', 'medical']).nullable(),
});
export type TwinGuidanceReply = z.infer<typeof twinGuidanceReplySchema>;

// What became of a draft the caller's model wrote with that guidance. 'offered': the draft was put before him and
// nothing is known yet; the twin keeps it and learns from what the chat later shows he sent.
export const TWIN_RECORD_KINDS = [...TWIN_FEEDBACK_KINDS, 'offered'] as const;
export const twinRecordRequestSchema = z.object({
  platform,
  chat: chatName,
  incoming: text.default(''),
  offered: text,
  kind: z.enum(TWIN_RECORD_KINDS),
  final: text.optional(),
});
export type TwinRecordRequest = z.input<typeof twinRecordRequestSchema>;
export const twinRecordReplySchema = z.object({ ok: z.literal(true), on: z.boolean(), learned: z.boolean() });
