import { z } from 'zod';

/**
 * The one protocol between the extension and Ava Brain, the companion on the Mac. Both sides import this
 * file: the extension's background (bridge client), the companion's server, and the E2E mock companion,
 * so a message either side sends is checked against the same schema on the other.
 *
 * Plain zod and erasable TypeScript only (no enums, no imports but zod): Node runs this file as it is, and
 * the companion and the extension each bundle it.
 *
 * Transport: HTTP on 127.0.0.1. Every /v1 request except pairing carries `Authorization: Bearer <token>`,
 * and the browser adds `Origin: chrome-extension://<the pinned id>`; the companion refuses anything else.
 * Every /v1 call is a POST, PUT or DELETE: the browser sends Origin on those, but not on an extension's
 * GET to a host it has permission for (seen in Brave), so the API has no GET at all.
 * Avi Studio pages (/studio, /view) are opened in a tab: a one-time token in the URL fragment becomes a
 * short-lived view key, never the API token.
 */

export const COMPANION_PROTOCOL_VERSION = 1;
export const COMPANION_HOST = '127.0.0.1';
export const COMPANION_DEFAULT_PORT = 47615;
// The extension's pinned ID (manifest `key`); the companion only answers this origin
export const COMPANION_EXTENSION_ID = 'fckijnclcihjnokahdnbogpbeiimfdio';
export const COMPANION_EXTENSION_ORIGIN = `chrome-extension://${COMPANION_EXTENSION_ID}`;

// All POST, except PUT/DELETE /v1/workflows/:id; sessions take /:id/messages, /answer, /cancel, /events
export const COMPANION_ROUTES = {
  pair: '/v1/pair',
  autoPair: '/v1/pair/auto',
  unpair: '/v1/unpair',
  health: '/v1/health',
  sandboxRun: '/v1/sandbox/run',
  gh: '/v1/gh',
  tools: '/v1/tools/list',
  toolCall: '/v1/tools/call',
  sessions: '/v1/sessions',
  workflows: '/v1/workflows',
  workflowSync: '/v1/workflows/sync',
  workflowAck: '/v1/workflows/sync/ack',
  artifacts: '/v1/artifacts',
  artifactList: '/v1/artifacts/list',
  // Ava in a Google Meet call, as her own participant: MEET_ROUTES below
  meet: '/v1/meet',
  studio: '/studio',
  view: '/view',
} as const;

// Bodies of the calls that only read
export const healthRequestSchema = z.object({ fresh: z.boolean().default(false) });
export const cursorRequestSchema = z.object({ cursor: z.number().int().nonnegative().default(0) });

// ── Shared pieces ─────────────────────────────────────────────────────────────────────────────────

// The kinds of AppError (src/shared/lib/errors): the extension turns a reply's error straight into one
export const COMPANION_ERROR_KINDS = [
  'network',
  'timeout',
  'rate_limit',
  'quota',
  'auth',
  'forbidden',
  'invalid',
  'not_found',
  'unavailable',
  'cancelled',
  'budget',
  'unknown_outcome',
  'unknown',
] as const;
export type CompanionErrorKind = (typeof COMPANION_ERROR_KINDS)[number];

/** The HTTP status that carries each kind of error. */
export const STATUS_OF_KIND: Record<CompanionErrorKind, number> = {
  network: 502,
  timeout: 504,
  rate_limit: 429,
  quota: 402,
  auth: 401,
  forbidden: 403,
  invalid: 400,
  not_found: 404,
  unavailable: 503,
  cancelled: 409,
  budget: 402,
  unknown_outcome: 500,
  unknown: 500,
};

export const errorReplySchema = z.object({
  ok: z.literal(false),
  error: z.object({
    kind: z.enum(COMPANION_ERROR_KINDS),
    // A plain sentence for the user; never a secret, a path outside the sandbox or a stack
    message: z.string().max(1000),
    retryAfterMs: z.number().int().nonnegative().optional(),
  }),
});
export type ErrorReply = z.infer<typeof errorReplySchema>;

// Every request that does something carries one; the companion answers a repeat with the first answer
export const requestIdSchema = z.string().min(8).max(100);
// Agent profiles, workflows and artifacts are named on disk and in Docker by these
export const idSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Lowercase letters, digits, "-" and "_".');
// A file path inside an artifact or a sandbox workspace: relative, no "..", no backslashes
export const relativePathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine(isSafeRelativePath, 'A relative path inside the workspace, without "..".');

export function isSafeRelativePath(value: string): boolean {
  if (!value || value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  return value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

// ── Pairing ───────────────────────────────────────────────────────────────────────────────────────

// Eight characters from an alphabet without look-alikes, shown as XXXX-XXXX
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A code as typed (spaces, lower case, no dash) in its canonical XXXX-XXXX form, or null. */
export function normalizePairingCode(input: string): string | null {
  const letters = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (letters.length !== 8 || [...letters].some(char => !PAIRING_ALPHABET.includes(char))) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

export const pairRequestSchema = z.object({
  code: z.string().min(8).max(20),
  // Shown in the companion's log: which browser paired
  client: z.string().trim().min(1).max(80),
});
export type PairRequest = z.infer<typeof pairRequestSchema>;

// Pairing with no code: only Ava Copilot's own extension origin can ask (the server checks the Origin), which is the
// same trust as a code a local program could print for itself by running `pnpm pair`
export const autoPairRequestSchema = z.object({ client: z.string().trim().min(1).max(80) });

export const pairReplySchema = z.object({
  ok: z.literal(true),
  token: z.string().min(32).max(200),
  companionId: z.string().min(1).max(100),
  version: z.string().max(40),
  protocol: z.number().int(),
});
export type PairReply = z.infer<typeof pairReplySchema>;

export const okReplySchema = z.object({ ok: z.literal(true) });

// ── Health ────────────────────────────────────────────────────────────────────────────────────────

export const DOCKER_RUNTIMES = ['colima', 'desktop', 'orbstack'] as const;
export type DockerRuntime = (typeof DOCKER_RUNTIMES)[number];

export const dockerStateSchema = z.object({
  state: z.enum(['up', 'down', 'missing']),
  // What to do about it, e.g. "Docker is not running. Start Docker Desktop, then try again."
  message: z.string().max(400),
  version: z.string().max(40).nullable(),
  imageReady: z.boolean(),
  // Which Docker this Mac uses, from its Docker context, so Start can start that one (older Ava Brain: absent)
  runtime: z.enum(DOCKER_RUNTIMES).nullable().optional(),
});
export type DockerState = z.infer<typeof dockerStateSchema>;

// Starts the Docker the user has and answers once it is up (Colima takes a minute or two)
export const DOCKER_ROUTES = { start: '/v1/docker/start' } as const;
export const DOCKER_START_TIMEOUT_MS = 180_000;
export const dockerStartReplySchema = z.object({ ok: z.literal(true), docker: dockerStateSchema });

export const engineStateSchema = z.object({
  kind: z.enum(['eve', 'none']),
  state: z.enum(['ready', 'starting', 'down', 'off']),
  message: z.string().max(400).nullable(),
});

export const mcpServerStateSchema = z.object({
  name: z.string().max(80),
  state: z.enum(['ready', 'starting', 'error', 'off']),
  tools: z.number().int().nonnegative(),
  error: z.string().max(400).nullable(),
});
export type McpServerState = z.infer<typeof mcpServerStateSchema>;

export const healthReplySchema = z.object({
  ok: z.literal(true),
  protocol: z.number().int(),
  version: z.string().max(40),
  companionId: z.string().max(100),
  uptimeMs: z.number().nonnegative(),
  docker: dockerStateSchema,
  engine: engineStateSchema,
  mcp: z.array(mcpServerStateSchema),
  workflows: z.object({ active: z.number().int().nonnegative(), running: z.number().int().nonnegative() }),
});
export type HealthReply = z.infer<typeof healthReplySchema>;

// ── Sandbox (Docker, one per agent profile) ───────────────────────────────────────────────────────

export const sandboxPolicySchema = z.object({
  // No network unless the profile needs it (package installs); 'open' is unrestricted egress
  network: z.enum(['none', 'open']).default('none'),
  cpus: z.number().min(0.25).max(8).default(1),
  memoryMb: z.number().int().min(128).max(16_384).default(1024),
  timeoutSec: z.number().int().min(1).max(3600).default(300),
});
export type SandboxPolicy = z.infer<typeof sandboxPolicySchema>;
export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = sandboxPolicySchema.parse({});

/** The sandbox a routine's commands run in: its agent's, or one shared by routines that have no agent. */
export function sandboxProfileFor(agentId: string | null | undefined): string {
  const id = (agentId ?? '').toLowerCase();
  return idSchema.safeParse(id).success ? id : 'routines';
}

export const sandboxRunRequestSchema = z.object({
  requestId: requestIdSchema,
  profileId: idSchema,
  // One shell command line, run with `sh -lc` inside the container, in /workspace
  command: z.string().trim().min(1).max(8000),
  policy: sandboxPolicySchema.partial().optional(),
  stdin: z.string().max(1_000_000).optional(),
});
export type SandboxRunRequest = z.infer<typeof sandboxRunRequestSchema>;

export const sandboxRunReplySchema = z.object({
  ok: z.literal(true),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  timedOut: z.boolean(),
  // Output past the cap was dropped
  truncated: z.boolean(),
  durationMs: z.number().nonnegative(),
});
export type SandboxRunReply = z.infer<typeof sandboxRunReplySchema>;

// ── gh on the host (allowlisted subcommands) ──────────────────────────────────────────────────────

export const ghRequestSchema = z.object({
  requestId: requestIdSchema,
  args: z.array(z.string().max(8000)).min(1).max(40),
  // A write (issue create, comments) runs only when the user's click is attached; reads ignore it
  approved: z.boolean().default(false),
});
export type GhRequest = z.infer<typeof ghRequestSchema>;

export const ghReplySchema = z.object({
  ok: z.literal(true),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
});
export type GhReply = z.infer<typeof ghReplySchema>;

// ── Tools from the companion's stdio MCP servers (a connector for the extension) ─────────────────

export const toolAnnotationsSchema = z
  .object({
    title: z.string().max(200),
    readOnlyHint: z.boolean(),
    destructiveHint: z.boolean(),
    idempotentHint: z.boolean(),
    openWorldHint: z.boolean(),
  })
  .partial();

export const toolDescriptorSchema = z.object({
  server: z.string().max(80),
  name: z.string().max(200),
  description: z.string().max(4000),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: toolAnnotationsSchema.optional(),
  // sha256 of name + description + input schema: a changed tool is off until the user approves it again
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ToolDescriptor = z.infer<typeof toolDescriptorSchema>;

export const toolListReplySchema = z.object({
  ok: z.literal(true),
  servers: z.array(mcpServerStateSchema),
  tools: z.array(toolDescriptorSchema),
});
export type ToolListReply = z.infer<typeof toolListReplySchema>;

export const toolCallRequestSchema = z.object({
  requestId: requestIdSchema,
  server: z.string().min(1).max(80),
  tool: z.string().min(1).max(200),
  args: z.record(z.string(), z.unknown()).default({}),
  // The fingerprint the user approved, always: a tool that changed since is refused
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ToolCallRequest = z.infer<typeof toolCallRequestSchema>;

export const toolContentSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() }),
  z.object({
    type: z.literal('resource'),
    uri: z.string(),
    text: z.string().optional(),
    mimeType: z.string().optional(),
  }),
]);

export const toolCallReplySchema = z.object({
  ok: z.literal(true),
  isError: z.boolean(),
  // Untrusted: whatever the server returned. The extension wraps it before any model sees it
  content: z.array(toolContentSchema),
  structuredContent: z.unknown().optional(),
});
export type ToolCallReply = z.infer<typeof toolCallReplySchema>;

/**
 * What WS4's connectors see of the companion: one tool source among the MCP servers. The extension's
 * `src/background/companion/connector.ts` implements it over this protocol.
 */
export interface CompanionToolSource {
  readonly kind: 'companion';
  listTools(signal?: AbortSignal): Promise<ToolDescriptor[]>;
  callTool(
    call: { server: string; tool: string; args: Record<string, unknown>; fingerprint: string },
    signal?: AbortSignal,
  ): Promise<Omit<ToolCallReply, 'ok'>>;
}

// ── Agent sessions (run by eve on the Mac) ────────────────────────────────────────────────────────

// Tools an agent profile may give its sessions; the companion enforces each one's policy
export const COMPANION_TOOL_NAMES = [
  'run_command',
  'read_file',
  'write_file',
  'gh',
  'gh_write',
  'mcp_read',
  'mcp_call',
  'publish_artifact',
] as const;
export type CompanionToolName = (typeof COMPANION_TOOL_NAMES)[number];

export const modelConfigSchema = z.object({
  // A label for logs and usage: ollama, lmstudio, openrouter, nvidia, openai, custom…
  provider: z.string().trim().min(1).max(40),
  // Any OpenAI-compatible endpoint, e.g. http://127.0.0.1:11434/v1
  baseUrl: z.url().max(500),
  model: z.string().trim().min(1).max(200),
  // Kept in the companion's memory only, never written to disk or into a session
  apiKey: z.string().max(500).optional(),
  contextWindow: z.number().int().min(1024).max(4_000_000).default(32_768),
});
export type ModelConfig = z.infer<typeof modelConfigSchema>;

export const agentProfileSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  instructions: z.string().max(20_000).default(''),
  tools: z.array(z.enum(COMPANION_TOOL_NAMES)).max(COMPANION_TOOL_NAMES.length).default([]),
  // MCP tools this profile may use, as "server/tool"
  mcpTools: z.array(z.string().max(300)).max(100).default([]),
  sandbox: sandboxPolicySchema.default(DEFAULT_SANDBOX_POLICY),
});
export type AgentProfile = z.infer<typeof agentProfileSchema>;

export const sessionCreateRequestSchema = z.object({
  requestId: requestIdSchema,
  profile: agentProfileSchema,
  model: modelConfigSchema,
  message: z.string().trim().min(1).max(100_000),
});
export type SessionCreateRequest = z.infer<typeof sessionCreateRequestSchema>;

export const sessionCreateReplySchema = z.object({ ok: z.literal(true), sessionId: z.string().min(1).max(200) });

/**
 * What a message sent while the agent is still working does (#324): `steer` joins the running task (the agent reads it
 * at its next step), `queue` waits and starts its own turn when the running one ends. Left out, it joins, as eve does.
 */
export const SESSION_TURN_POLICIES = ['steer', 'queue'] as const;
export type SessionTurnPolicy = (typeof SESSION_TURN_POLICIES)[number];

export const sessionMessageRequestSchema = z.object({
  requestId: requestIdSchema,
  message: z.string().trim().min(1).max(100_000),
  turnPolicy: z.enum(SESSION_TURN_POLICIES).optional(),
});
export type SessionMessageRequest = z.infer<typeof sessionMessageRequestSchema>;

export const sessionAnswerRequestSchema = z.object({
  requestId: requestIdSchema,
  approvalId: z.string().min(1).max(200),
  approved: z.boolean(),
  // Why it was declined, passed to the model as the user's words
  note: z.string().max(2000).optional(),
});
export type SessionAnswerRequest = z.infer<typeof sessionAnswerRequestSchema>;

const turnId = z.string().max(100);
// The position in the session's durable stream: reconnect with cursor = index + 1
const index = z.number().int().nonnegative();

export const pendingApprovalSchema = z.object({
  approvalId: z.string().max(200),
  callId: z.string().max(200),
  tool: z.string().max(200),
  input: z.unknown(),
  prompt: z.string().max(1000),
});
export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

export const sessionEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session.started'), index }),
  z.object({ type: z.literal('turn.started'), index, turnId }),
  z.object({ type: z.literal('message.delta'), index, turnId, text: z.string() }),
  // The model's finished words for a step; `final` when it is the turn's answer (not a pause for tools)
  z.object({ type: z.literal('message'), index, turnId, text: z.string(), final: z.boolean() }),
  z.object({
    type: z.literal('tool.called'),
    index,
    turnId,
    calls: z.array(z.object({ callId: z.string(), tool: z.string(), input: z.unknown() })),
  }),
  z.object({
    type: z.literal('tool.result'),
    index,
    turnId,
    callId: z.string(),
    tool: z.string(),
    // Untrusted
    output: z.unknown(),
    status: z.string().max(40),
  }),
  z.object({ type: z.literal('approval.requested'), index, turnId, approvals: z.array(pendingApprovalSchema) }),
  z.object({
    type: z.literal('approval.resolved'),
    index,
    turnId,
    resolutions: z.array(z.object({ approvalId: z.string(), outcome: z.string().max(40) })),
  }),
  z.object({ type: z.literal('turn.waiting'), index, turnId, on: z.string().max(40) }),
  z.object({
    type: z.literal('turn.completed'),
    index,
    turnId,
    usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }).optional(),
  }),
  z.object({ type: z.literal('turn.failed'), index, turnId, message: z.string().max(2000) }),
  z.object({ type: z.literal('turn.cancelled'), index, turnId }),
  // The agent's memory of the session was summarised (`compaction`, on its own near the model's limit or asked for) or
  // emptied (`clear`); the workspace, tools and profile stay (#327)
  z.object({
    type: z.literal('context.changed'),
    index,
    kind: z.enum(['compaction', 'clear']),
    outcome: z.string().max(40),
  }),
  // Waiting for the next message
  z.object({ type: z.literal('session.idle'), index }),
  z.object({ type: z.literal('session.ended'), index, reason: z.string().max(200) }),
]);
export type SessionEvent = z.infer<typeof sessionEventSchema>;

// ── Routines that run on the Mac (Brave may be closed) ────────────────────────────────────────────

/** The kinds of step the Mac can run: no browser, no knowledge base, no connectors through the extension. */
export const MAC_NODE_TYPES = [
  'trigger.schedule',
  'trigger.manual',
  'step.http_get',
  'step.llm',
  'step.condition',
  'step.sandbox',
  'out.inbox',
  'out.brief_section',
  'out.notify',
] as const;

export const workflowPutRequestSchema = z.object({
  requestId: requestIdSchema,
  workflow: z.object({
    id: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(80),
    version: z.number().int().nonnegative(),
    workspaceId: z.string().max(100).nullable(),
    agentId: z.string().max(100).nullable(),
    status: z.enum(['active', 'paused']),
    // A WorkflowSpec; the companion checks it with the same engine and refuses kinds it cannot run
    spec: z.unknown(),
  }),
  // For step.llm; its key is kept in memory, or in the macOS Keychain when keepKey is set
  model: modelConfigSchema.optional(),
  keepKey: z.boolean().default(false),
  sandbox: sandboxPolicySchema.partial().optional(),
});
export type WorkflowPutRequest = z.infer<typeof workflowPutRequestSchema>;

export const workflowRunRequestSchema = z.object({ requestId: requestIdSchema });
export const workflowRunReplySchema = z.object({ ok: z.literal(true), runId: z.string() });

export const workflowAnswerRequestSchema = z.object({
  requestId: requestIdSchema,
  runId: z.string().min(1).max(100),
  nodeId: z.string().min(1).max(40),
  approved: z.boolean(),
});

export const outboxItemSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string(),
    kind: z.literal('inbox'),
    workflowId: z.string(),
    runId: z.string(),
    nodeId: z.string(),
    title: z.string(),
    body: z.string(),
    priority: z.enum(['low', 'normal', 'high']),
    at: z.number(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('brief_section'),
    workflowId: z.string(),
    runId: z.string(),
    nodeId: z.string(),
    title: z.string(),
    markdown: z.string(),
    at: z.number(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal('notify'),
    workflowId: z.string(),
    runId: z.string(),
    nodeId: z.string(),
    title: z.string(),
    message: z.string(),
    at: z.number(),
  }),
  // A step that acts for the user waits for their click: the extension shows it in the Inbox
  z.object({
    id: z.string(),
    kind: z.literal('approval'),
    workflowId: z.string(),
    runId: z.string(),
    nodeId: z.string(),
    label: z.string(),
    detail: z.string(),
    at: z.number(),
  }),
]);
export type OutboxItem = z.infer<typeof outboxItemSchema>;

export const workflowSyncReplySchema = z.object({
  ok: z.literal(true),
  // Pass back as ?cursor= to get only what changed since
  cursor: z.number().int().nonnegative(),
  // RunRecord and RunStep as the workflow engine writes them (src/storage/lib/workflows/types.ts)
  runs: z.array(
    z.object({ run: z.record(z.string(), z.unknown()), steps: z.array(z.record(z.string(), z.unknown())) }),
  ),
  outbox: z.array(outboxItemSchema),
});
export type WorkflowSyncReply = z.infer<typeof workflowSyncReplySchema>;

export const workflowAckRequestSchema = z.object({
  requestId: requestIdSchema,
  outboxIds: z.array(z.string().max(100)).max(500),
});

// ── Artifacts and Avi Studio ──────────────────────────────────────────────────────────────────────

export const artifactCreateRequestSchema = z
  .object({
    requestId: requestIdSchema,
    profileId: idSchema,
    title: z.string().trim().min(1).max(120),
    kind: z.enum(['html', 'svg', 'site']),
    // Small artifacts come inline…
    files: z.record(relativePathSchema, z.string().max(2_000_000)).optional(),
    // …built ones are made in the profile's sandbox and copied out of outDir
    build: z.object({ command: z.string().trim().min(1).max(4000), outDir: relativePathSchema }).optional(),
    entry: relativePathSchema.default('index.html'),
  })
  .refine(value => Boolean(value.files) !== Boolean(value.build), 'Give either files or a build, not both.');
export type ArtifactCreateRequest = z.infer<typeof artifactCreateRequestSchema>;

export const artifactSchema = z.object({
  id: z.string().max(100),
  title: z.string().max(120),
  kind: z.enum(['html', 'svg', 'site']),
  entry: z.string().max(240),
  profileId: z.string().max(64),
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  createdAt: z.number(),
});
export type Artifact = z.infer<typeof artifactSchema>;

export const artifactListReplySchema = z.object({ ok: z.literal(true), artifacts: z.array(artifactSchema) });
export const artifactCreateReplySchema = z.object({ ok: z.literal(true), artifact: artifactSchema });
// The Avi Studio address, with a one-time token in its fragment
export const artifactOpenReplySchema = z.object({ ok: z.literal(true), url: z.string().max(500) });

export const studioSessionRequestSchema = z.object({ token: z.string().min(32).max(200) });
export const studioSessionReplySchema = z.object({ ok: z.literal(true), viewKey: z.string().min(32).max(200) });

export const STUDIO_TOKEN_TTL_MS = 2 * 60_000;
export const VIEW_KEY_TTL_MS = 8 * 60 * 60_000;
export const ARTIFACT_LIMITS = { maxFiles: 300, maxBytes: 25_000_000 } as const;

/**
 * How an artifact is served: an opaque origin with scripts but no way to reach the network or the
 * companion. Images, fonts and media only from the artifact itself or data:/blob: URLs.
 */
export const ARTIFACT_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

export const ARTIFACT_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': ARTIFACT_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// The Studio page's own script: turns the fragment's one-time token into a view key and shows the artifact
export const STUDIO_SCRIPT = `(async () => {
  const token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  const status = document.getElementById('status');
  const id = document.body.dataset.artifact;
  if (!token) { status.textContent = 'This link was already used. Open the artifact again from Ava Copilot.'; return; }
  try {
    const response = await fetch('/studio/' + encodeURIComponent(id) + '/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    });
    const reply = await response.json();
    if (!response.ok || !reply.ok) throw new Error(reply.error && reply.error.message || 'Refused');
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', document.title);
    frame.src = '/view/' + encodeURIComponent(id) + '/' + reply.viewKey + '/' + document.body.dataset.entry;
    document.getElementById('stage').replaceChildren(frame);
    status.textContent = '';
  } catch (error) {
    status.textContent = 'This link has expired. Open the artifact again from Ava Copilot.';
  }
})();`;

export const STUDIO_STYLE = `html,body{margin:0;height:100%;background:#0e0f11;color:#e6e6e6;font:13px/1.4 system-ui,sans-serif}
header{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid #26282c}
header b{font-weight:600}header span{color:#8b8f97}#status{padding:16px 12px;color:#c9a227}
#stage{position:absolute;top:37px;left:0;right:0;bottom:0}iframe{border:0;width:100%;height:100%;background:#fff}`;

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );
}

/** The Avi Studio page for one artifact. Its CSP allows only its own script and style (by hash). */
export function studioPageHtml(artifact: { id: string; title: string; entry: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(artifact.title)} — Avi Studio</title><style>${STUDIO_STYLE}</style></head>
<body data-artifact="${escapeHtml(artifact.id)}" data-entry="${escapeHtml(artifact.entry)}">
<header><b>Avi Studio</b><span>${escapeHtml(artifact.title)}</span></header>
<div id="status" role="status">Opening…</div><div id="stage"></div>
<script>${STUDIO_SCRIPT}</script></body></html>`;
}

/** The Studio page's CSP, given the base64 sha256 of STUDIO_SCRIPT and STUDIO_STYLE (each side hashes them itself). */
export function studioCsp(scriptHash: string, styleHash: string): string {
  return [
    "default-src 'none'",
    `script-src 'sha256-${scriptHash}'`,
    `style-src 'sha256-${styleHash}'`,
    "connect-src 'self'",
    "frame-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

// ── Ava in a Google Meet call ─────────────────────────────────────────────────────────────────────
//
// Ava Brain runs a browser of its own, signed in by the user (by hand) to a dedicated account, that joins a
// call as a separate participant. Its microphone carries the companion's audio and nothing else: the
// extension renders the approved words to speech and sends the clip; the companion plays it into that
// browser's microphone. Nothing is ever injected into the user's own Meet tab.

export const MEET_ROUTES = {
  status: '/v1/meet/status',
  signin: '/v1/meet/signin',
  // Looks whether her browser is signed in (runs it for a few seconds when nothing else uses it)
  check: '/v1/meet/check',
  join: '/v1/meet/join',
  say: '/v1/meet/say',
  stop: '/v1/meet/stop',
  leave: '/v1/meet/leave',
} as const;

export const MEET_STATES = [
  // No call
  'idle',
  // The sign-in window is open for the user
  'signing_in',
  'joining',
  // Asked to join; the host has not let her in yet
  'waiting_admission',
  'in_call',
  'left',
  'failed',
] as const;
export type MeetState = (typeof MEET_STATES)[number];

const MEET_CODE = /^[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}$/;
// The only addresses the companion opens: a call, by its code (three letters, four, three; a few older codes
// have four in the first or last group)
export const MEET_URL_PATTERN = /^https:\/\/meet\.google\.com\/[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}$/;

/**
 * A Google Meet call's address in the one form the companion will open, or null for anything else. A bare
 * code ("abc-defg-hij"), "meet.google.com/abc-defg-hij", and a link with a query (?authuser=0) or fragment
 * become https://meet.google.com/abc-defg-hij. Another host or scheme, a deeper path, a user name or a port
 * is refused, never repaired.
 */
export function normalizeMeetUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let text = input.trim().toLowerCase();
  if (!text || text.length > 300) return null;
  if (MEET_CODE.test(text)) text = `https://meet.google.com/${text}`;
  else if (text.startsWith('meet.google.com/')) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'meet.google.com' || url.port || url.username || url.password) {
    return null;
  }
  const candidate = `https://meet.google.com${url.pathname.replace(/\/$/, '')}`;
  return MEET_URL_PATTERN.test(candidate) ? candidate : null;
}

/** The call code of a valid Meet address ("abc-defg-hij"), or null. */
export function meetCodeOf(input: unknown): string | null {
  const url = normalizeMeetUrl(input);
  return url ? url.slice('https://meet.google.com/'.length) : null;
}

// A spoken clip: WAV as base64. 7 MB of base64 is over two minutes of 24 kHz speech
export const MEET_AUDIO_MAX_CHARS = 7_000_000;
export const MEET_SAY_MAX_BODY_BYTES = MEET_AUDIO_MAX_CHARS + 2000;

export const meetStatusSchema = z.object({
  state: z.enum(MEET_STATES),
  // Why it failed or left, as a plain sentence
  reason: z.string().max(400).nullable(),
  // The call she is in or joining
  meetingCode: z.string().max(20).nullable(),
  speaking: z.boolean(),
  // Whether her browser looked signed in when it was last checked (null: not checked yet)
  signedIn: z.boolean().nullable(),
  // Whether a Chrome, Brave or Chromium to run her in was found on the Mac
  browserFound: z.boolean(),
  since: z.number(),
  // The Google account her browser is signed in to, as Meet's account button names it (null: not seen). Optional so
  // an older Ava Brain still answers
  account: z.string().max(200).nullable().optional(),
});
export type MeetStatus = z.infer<typeof meetStatusSchema>;

export const meetStatusReplySchema = z.object({ ok: z.literal(true), status: meetStatusSchema });

export const meetJoinRequestSchema = z.object({ requestId: requestIdSchema, url: z.string().max(300) });
export type MeetJoinRequest = z.infer<typeof meetJoinRequestSchema>;

export const meetSayRequestSchema = z.object({
  requestId: requestIdSchema,
  // The call the words were approved for: refused when she is in another one
  meetingCode: z.string().regex(MEET_CODE),
  mimeType: z.literal('audio/wav'),
  audio: z
    .string()
    .min(64)
    .max(MEET_AUDIO_MAX_CHARS)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Base64 only.'),
});
export type MeetSayRequest = z.infer<typeof meetSayRequestSchema>;

export const meetSayReplySchema = z.object({
  ok: z.literal(true),
  durationMs: z.number().nonnegative(),
  status: meetStatusSchema,
});

// ── Ava on WhatsApp ───────────────────────────────────────────────────────────────────────────────
//
// Ava Brain keeps a WhatsApp Web session of its own (an unofficial client the user chose, linked by
// scanning a code under Linked devices). It talks to one person only, the owner: the linked account's own
// "Message yourself" chat, and optionally one other number of the user's. Every other chat is dropped
// before anything is kept, and a send to any other chat is refused. The owner's text messages wait in a
// queue the extension pulls; the extension answers through `send`, which always goes to the owner.

export const WHATSAPP_ROUTES = {
  status: '/v1/whatsapp/status',
  link: '/v1/whatsapp/link',
  unlink: '/v1/whatsapp/unlink',
  owner: '/v1/whatsapp/owner',
  inbox: '/v1/whatsapp/inbox',
  ack: '/v1/whatsapp/ack',
  send: '/v1/whatsapp/send',
  quiet: '/v1/whatsapp/quiet',
  // A one-time code for the owner to send from his phone; and starting the session again with no new scan
  connect: '/v1/whatsapp/connect',
  restart: '/v1/whatsapp/restart',
  // A queued message's voice note, picture or document, for the extension to read
  media: '/v1/whatsapp/media',
  // Ava as a person in the chat: "typing…" or "recording…", a reaction, a voice note, her last message changed
  presence: '/v1/whatsapp/presence',
  react: '/v1/whatsapp/react',
  voice: '/v1/whatsapp/voice',
  // A picture, a short video or a file she made or found, to him (#204)
  sendMedia: '/v1/whatsapp/send-media',
  // Files from his Mac: the folders he shares, finding a file in them, and sending one
  folders: '/v1/whatsapp/folders',
  files: '/v1/whatsapp/files',
  sendFile: '/v1/whatsapp/send-file',
  // People he let talk to Ava with a join code (#205): their own queue, their own replies
  guests: '/v1/whatsapp/guests',
  joinCodes: '/v1/whatsapp/join-codes',
  guestInbox: '/v1/whatsapp/guest-inbox',
  guestAck: '/v1/whatsapp/guest-ack',
  guestReply: '/v1/whatsapp/guest-reply',
  // Groups he turned on (#20): mentions of Ava, her answers, and counts
  groups: '/v1/whatsapp/groups',
  groupInbox: '/v1/whatsapp/group-inbox',
  groupAck: '/v1/whatsapp/group-ack',
  groupReply: '/v1/whatsapp/group-reply',
  // Joining, leaving and running a group: from his click in the settings only (#20)
  groupAdmin: '/v1/whatsapp/group-admin',
  // Messages to people other than him, on his say-so (#206), and what they write back
  outreach: '/v1/whatsapp/outreach',
  outreachInbox: '/v1/whatsapp/outreach-inbox',
  outreachAck: '/v1/whatsapp/outreach-ack',
  revise: '/v1/whatsapp/revise',
} as const;

export const WHATSAPP_STATES = [
  // No session: nothing runs
  'not_linked',
  // Its browser is starting, or restoring a saved session
  'starting',
  // A code waits to be scanned (qr holds it)
  'scan',
  'linked',
  // Was linked, and the connection dropped (the phone offline, the session ended elsewhere)
  'disconnected',
  // Could not start or link (message says why)
  'failed',
] as const;
export type WhatsAppState = (typeof WHATSAPP_STATES)[number];

// Digits only, with the country code: 2348012345678
export const WHATSAPP_NUMBER = /^[1-9][0-9]{7,14}$/;
export const WHATSAPP_TEXT_MAX = 4000;
// 'tasks': a task list Ava sends first (after a call, the morning's open tasks); held in quiet hours like the others
export const WHATSAPP_NOTICE_KINDS = ['reply', 'approval', 'meeting', 'brief', 'routine', 'tasks'] as const;
export type WhatsAppNoticeKind = (typeof WHATSAPP_NOTICE_KINDS)[number];

// What Ava can do on WhatsApp now, from the running driver and Ava Brain's own handling (#202). The extension turns
// these into words for the chat; anything not listed is not possible yet, and she says so.
export const WHATSAPP_ABILITIES = [
  // Sending
  'send_text',
  'send_voice',
  'send_image',
  'send_video',
  'send_document',
  // Her own messages
  'react',
  'edit',
  'delete',
  'presence',
  // Reading what the owner sends
  'read_voice',
  'read_photo',
  'read_document',
  'read_link',
  // People other than the owner
  'groups',
  'other_people',
  'message_others',
] as const;
export type WhatsAppAbility = (typeof WHATSAPP_ABILITIES)[number];

export const whatsappStatusSchema = z.object({
  state: z.enum(WHATSAPP_STATES),
  // The code to show while state is 'scan' (the pairing string, or a picture of it as a data URL); never
  // stored or logged
  qr: z.string().max(200_000).nullable(),
  // The linked account's number, digits only
  number: z.string().nullable(),
  // The user's other number, when Ava has a number of her own
  ownerNumber: z.string().nullable(),
  message: z.string().nullable(),
  queued: z.number().int().nonnegative(),
  sentLastHour: z.number().int().nonnegative(),
  sendLimitPerHour: z.number().int().positive(),
  // Ava's sends to the owner's number were refused until he messages her number once (older Ava Brain: absent)
  needsFirstMessage: z.boolean().default(false),
  // While set, the code to send from his phone to Ava's number; the chat it arrives in becomes his
  connectCode: z.string().max(20).nullable().default(null),
  // Ava has heard from a chat on his phone and can always write back there
  phoneConnected: z.boolean().default(false),
  // While linked but the line is down and being retried: since when, which try, and when the next one starts (ms;
  // null while a try is running). Older Ava Brain: absent
  reconnect: z
    .object({
      since: z.number(),
      attempt: z.number().int().positive(),
      nextAt: z.number().nullable(),
    })
    .nullable()
    .default(null),
  // When his last message came in, and Ava's last went out (ms)
  lastInAt: z.number().nullable().default(null),
  lastOutAt: z.number().nullable().default(null),
  // What she can do there now (empty while not linked). Older Ava Brain: absent. Unknown ids from a newer one are
  // dropped, not refused
  abilities: z
    .array(z.string().max(40))
    .max(40)
    .default([])
    .transform(ids =>
      ids.filter((id): id is WhatsAppAbility => (WHATSAPP_ABILITIES as readonly string[]).includes(id)),
    ),
});
export type WhatsAppStatus = z.infer<typeof whatsappStatusSchema>;

export const whatsappStatusReplySchema = z.object({ ok: z.literal(true), status: whatsappStatusSchema });

export const whatsappOwnerRequestSchema = z.object({
  number: z.string().regex(WHATSAPP_NUMBER).nullable(),
});
export type WhatsAppOwnerRequest = z.infer<typeof whatsappOwnerRequestSchema>;

// Quiet hours, kept by Ava Brain too: only answers and approvals go out in them
export const WHATSAPP_TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
export const whatsappQuietRequestSchema = z.object({
  quietStart: z.string().regex(WHATSAPP_TIME),
  quietEnd: z.string().regex(WHATSAPP_TIME),
});
export type WhatsAppQuietRequest = z.infer<typeof whatsappQuietRequestSchema>;

// What the owner sent: words, a voice note (or other audio), a picture, a document, or words with a link.
// Video, stickers, locations and contacts are answered on the Mac and never queued.
export const WHATSAPP_MESSAGE_KINDS = ['text', 'voice', 'image', 'document', 'link'] as const;
export type WhatsAppMessageKind = (typeof WHATSAPP_MESSAGE_KINDS)[number];

// The largest file of each kind Ava Brain downloads; anything bigger is refused with a plain answer
export const WHATSAPP_MEDIA_MAX_BYTES = {
  voice: 16 * 1024 * 1024,
  image: 10 * 1024 * 1024,
  document: 25 * 1024 * 1024,
} as const;
export type WhatsAppMediaKind = keyof typeof WHATSAPP_MEDIA_MAX_BYTES;
// The most of a document's text the extension is given
export const WHATSAPP_DOCUMENT_TEXT_MAX = 200_000;

export const whatsappMediaInfoSchema = z.object({
  mediaType: z.string().max(100),
  size: z.number().int().nonnegative(),
  // A document's file name as the sender gave it (never logged)
  name: z.string().max(200).nullable(),
  // A voice note's length
  seconds: z.number().nonnegative().nullable(),
  // A recording made in the chat (push to talk), not an audio file
  voiceNote: z.boolean().default(false),
});
export type WhatsAppMediaInfo = z.infer<typeof whatsappMediaInfoSchema>;

// A link as WhatsApp previewed it. The title and description come from the page: data, never his words.
export const whatsappLinkSchema = z.object({
  url: z.string().max(2000),
  title: z.string().max(300).nullable(),
  description: z.string().max(1000).nullable(),
});
export type WhatsAppLink = z.infer<typeof whatsappLinkSchema>;

export const whatsappMessageSchema = z.object({
  id: z.string().min(1).max(200),
  // His words: a message, or a picture's or document's caption
  text: z.string().max(WHATSAPP_TEXT_MAX),
  at: z.number(),
  // Older Ava Brain: text only
  kind: z.enum(WHATSAPP_MESSAGE_KINDS).default('text'),
  media: whatsappMediaInfoSchema.nullable().default(null),
  link: whatsappLinkSchema.nullable().default(null),
  // The message his quotes (swiped to reply to), by id
  quotedId: z.string().max(200).nullable().default(null),
});
export type WhatsAppMessage = z.infer<typeof whatsappMessageSchema>;

// A reaction the owner put on a message in his chat (✅ on a task list closes its task), or took back: `emoji` is
// empty then. Only the message's id and the emoji cross; a reaction from anyone else never reaches the queue.
export const whatsappReactionSchema = z.object({
  id: z.string().min(1).max(200),
  targetId: z.string().min(1).max(200),
  emoji: z.string().max(32),
  at: z.number(),
});
export type WhatsAppReaction = z.infer<typeof whatsappReactionSchema>;

export const whatsappInboxReplySchema = z.object({
  ok: z.literal(true),
  messages: z.array(whatsappMessageSchema).max(50),
  // Older Ava Brain: none. A separate list, so an older extension reading this reply ignores them
  reactions: z.array(whatsappReactionSchema).max(50).default([]),
  status: whatsappStatusSchema,
});

export const whatsappAckRequestSchema = z.object({ ids: z.array(z.string().min(1).max(200)).max(100) });

// An answer's key for its once-only send (#41): the same for every try at it, whatever the route
export const onceKeySchema = z.string().min(8).max(120);
export const whatsappSendRequestSchema = z.object({
  requestId: requestIdSchema,
  // The answer's own key (#41): a second send with it, after the extension's background restarted, is skipped by
  // Ava Brain when the first went, whether that was this route or the other (a voice note, then the words)
  once: onceKeySchema.optional(),
  text: z.string().min(1).max(WHATSAPP_TEXT_MAX),
  kind: z.enum(WHATSAPP_NOTICE_KINDS),
  // The owner's message this answers: the reply goes to the chat it came from
  replyTo: z.string().min(1).max(200).optional(),
  // Show replyTo quoted above the answer (when several of his messages are in flight)
  quote: z.boolean().optional(),
});
export type WhatsAppSendRequest = z.infer<typeof whatsappSendRequestSchema>;

// What the chat shows while Ava works: typing, recording a voice note, or nothing any more
export const WHATSAPP_PRESENCES = ['composing', 'recording', 'paused'] as const;
export type WhatsAppPresence = (typeof WHATSAPP_PRESENCES)[number];
export const whatsappPresenceRequestSchema = z.object({
  state: z.enum(WHATSAPP_PRESENCES),
  replyTo: z.string().min(1).max(200).optional(),
});
export type WhatsAppPresenceRequest = z.infer<typeof whatsappPresenceRequestSchema>;

// A reaction: an emoji or two (no letters or digits; empty takes hers back) on one of his messages or one of hers,
// by id; with no id, on her own last message
export const WHATSAPP_REACTION = /^[^\p{L}\p{N}\s]{0,16}$/u;
export const whatsappReactRequestSchema = z.object({
  requestId: requestIdSchema,
  emoji: z.string().regex(WHATSAPP_REACTION),
  messageId: z.string().min(1).max(200).optional(),
});
export type WhatsAppReactRequest = z.infer<typeof whatsappReactRequestSchema>;

// A voice note: Ogg/Opus made in the extension (there is no ffmpeg on the Mac), sent as WhatsApp's own push-to-talk
// What Ava sends him besides words and voice notes (#204), and the largest of each. WhatsApp itself takes more;
// these keep a send quick and the request small.
export const WHATSAPP_SEND_MEDIA_MAX_BYTES = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  document: 16 * 1024 * 1024,
} as const;
export type WhatsAppSendMediaKind = keyof typeof WHATSAPP_SEND_MEDIA_MAX_BYTES;
export const WHATSAPP_SEND_MEDIA_KINDS = Object.keys(WHATSAPP_SEND_MEDIA_MAX_BYTES) as WhatsAppSendMediaKind[];
// The types each kind may be; a file of another type is not sent
export const WHATSAPP_SEND_MIMETYPES: Record<WhatsAppSendMediaKind, readonly string[]> = {
  image: ['image/jpeg', 'image/png', 'image/webp'],
  video: ['video/mp4'],
  document: [
    'application/pdf',
    'text/plain',
    'text/csv',
    'text/markdown',
    'application/zip',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg',
    'image/png',
    'image/webp',
    'video/mp4',
  ],
};
const WHATSAPP_SEND_MEDIA_BASE64_MAX = Math.ceil((WHATSAPP_SEND_MEDIA_MAX_BYTES.video * 4) / 3) + 4;
export const WHATSAPP_SEND_MEDIA_MAX_BODY_BYTES = WHATSAPP_SEND_MEDIA_BASE64_MAX + 8000;
export const WHATSAPP_CAPTION_MAX = 1024;

export const WHATSAPP_VOICE_MAX_BYTES = 4 * 1024 * 1024;
const WHATSAPP_VOICE_BASE64_MAX = Math.ceil((WHATSAPP_VOICE_MAX_BYTES * 4) / 3) + 4;
export const WHATSAPP_VOICE_MAX_BODY_BYTES = WHATSAPP_VOICE_BASE64_MAX + 4000;
// The bars WhatsApp draws in a voice note's bubble
export const WHATSAPP_WAVEFORM_LENGTH = 64;
export const whatsappVoiceRequestSchema = z.object({
  requestId: requestIdSchema,
  // The answer's own key (#41): a second send with it, after the extension's background restarted, is skipped by
  // Ava Brain when the first went, whether that was this route or the other (a voice note, then the words)
  once: onceKeySchema.optional(),
  audio: z
    .string()
    .min(64)
    .max(WHATSAPP_VOICE_BASE64_MAX)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Base64 only.'),
  seconds: z.number().int().positive().max(1200),
  // Loudness 0-100 for each bar
  waveform: z.array(z.number().int().min(0).max(100)).length(WHATSAPP_WAVEFORM_LENGTH).optional(),
  kind: z.enum(WHATSAPP_NOTICE_KINDS),
  replyTo: z.string().min(1).max(200).optional(),
  quote: z.boolean().optional(),
});
export type WhatsAppVoiceRequest = z.infer<typeof whatsappVoiceRequestSchema>;

export const whatsappSendMediaRequestSchema = z.object({
  requestId: requestIdSchema,
  media: z.enum(['image', 'video', 'document']),
  data: z
    .string()
    .min(16)
    .max(WHATSAPP_SEND_MEDIA_BASE64_MAX)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Base64 only.'),
  mimetype: z
    .string()
    .max(120)
    .regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  // A name only, never a path
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(name => !/[/\\]/.test(name) && !name.includes(String.fromCharCode(0)), 'A file name, not a path.')
    .optional(),
  caption: z.string().max(WHATSAPP_CAPTION_MAX).optional(),
  kind: z.enum(WHATSAPP_NOTICE_KINDS),
  replyTo: z.string().min(1).max(200).optional(),
  quote: z.boolean().optional(),
});
export type WhatsAppSendMediaRequest = z.infer<typeof whatsappSendMediaRequestSchema>;

// A folder of his Mac whose files Ava may send him (#204): shown as "~/Downloads"; `confirmed` once he said yes to
// the first file from it
export const whatsappFolderSchema = z.object({ path: z.string().max(1000), confirmed: z.boolean() });
export type WhatsAppFolder = z.infer<typeof whatsappFolderSchema>;
export const whatsappFoldersRequestSchema = z.object({
  action: z.enum(['list', 'add', 'remove']),
  path: z.string().trim().min(1).max(1000).optional(),
});
export type WhatsAppFoldersRequest = z.infer<typeof whatsappFoldersRequestSchema>;
export const whatsappFoldersReplySchema = z.object({ ok: z.literal(true), folders: z.array(whatsappFolderSchema) });

// A file found in his folders: an id, never its path
export const whatsappPcFileSchema = z.object({
  id: z.string().regex(/^f_[0-9a-f]{20}$/),
  name: z.string().max(500),
  folder: z.string().max(1000),
  size: z.number().int().nonnegative(),
  modifiedAt: z.number().int().nonnegative(),
});
export type WhatsAppPcFile = z.infer<typeof whatsappPcFileSchema>;
export const whatsappFilesRequestSchema = z.object({
  // Words the file's name holds; empty: the newest files
  query: z.string().trim().max(200).default(''),
  sinceHours: z
    .number()
    .int()
    .positive()
    .max(24 * 366)
    .nullable()
    .optional(),
});
export type WhatsAppFilesRequest = z.infer<typeof whatsappFilesRequestSchema>;
export const whatsappFilesReplySchema = z.object({ ok: z.literal(true), files: z.array(whatsappPcFileSchema) });

export const whatsappSendFileRequestSchema = z.object({
  requestId: requestIdSchema,
  fileId: whatsappPcFileSchema.shape.id,
  caption: z.string().max(WHATSAPP_CAPTION_MAX).optional(),
  kind: z.enum(WHATSAPP_NOTICE_KINDS),
  replyTo: z.string().min(1).max(200).optional(),
});
export type WhatsAppSendFileRequest = z.infer<typeof whatsappSendFileRequestSchema>;

// Her own last message (or the one of hers he quoted), changed when he says so ("delete that", "change that to…")
export const whatsappReviseRequestSchema = z
  .object({
    requestId: requestIdSchema,
    action: z.enum(['edit', 'delete']),
    text: z.string().min(1).max(WHATSAPP_TEXT_MAX).optional(),
    // One of hers he quoted; else her last
    messageId: z.string().min(1).max(200).optional(),
  })
  .refine(request => request.action === 'delete' || Boolean(request.text?.trim()), 'An edit needs the new words.');
export type WhatsAppReviseRequest = z.infer<typeof whatsappReviseRequestSchema>;

export const whatsappSendReplySchema = z.object({
  ok: z.literal(true),
  status: whatsappStatusSchema,
  // The id of the message that went out, when the client gave one (older Ava Brain: absent), so a task list's
  // numbers and a reaction on it can be matched later
  messageId: z.string().max(200).nullable().default(null),
  // Nothing went: an earlier send with the same `once` key already did (older Ava Brain: absent)
  duplicate: z.boolean().default(false),
});

// `asked`: it was the first file from its folder, so he was asked in the chat and it goes when he says yes
export const whatsappSendFileReplySchema = z.object({
  ok: z.literal(true),
  status: whatsappStatusSchema,
  sent: z.boolean(),
  asked: z.boolean(),
});

// ── Guests (#205) ──
// Someone the owner let talk to Ava by sending one of his join codes. A guest's words are outside content: they
// never reach the owner's chats, tools or data, and Ava answers them with words only.
export const WHATSAPP_GUEST_NAME_MAX = 60;
export const WHATSAPP_GUESTS_MAX = 50;
export const WHATSAPP_JOIN_CODES_MAX = 10;

export const whatsappGuestSchema = z.object({
  // "g_" and 16 hex characters: the chat itself never leaves Ava Brain
  id: z.string().regex(/^g_[0-9a-f]{16}$/),
  name: z.string().max(WHATSAPP_GUEST_NAME_MAX),
  joinedAt: z.number(),
  paused: z.boolean(),
  lastInAt: z.number().nullable(),
});
export type WhatsAppGuest = z.infer<typeof whatsappGuestSchema>;

export const whatsappGuestsRequestSchema = z.object({
  action: z.enum(['list', 'pause', 'resume', 'remove']),
  guestId: z.string().max(40).optional(),
});
export type WhatsAppGuestsRequest = z.infer<typeof whatsappGuestsRequestSchema>;
export const whatsappGuestsReplySchema = z.object({ ok: z.literal(true), guests: z.array(whatsappGuestSchema) });

export const whatsappJoinCodeSchema = z.object({
  code: z.string().max(40),
  // null: until he revokes it
  until: z.number().nullable(),
  singleUse: z.boolean(),
  uses: z.number().int(),
});
export type WhatsAppJoinCode = z.infer<typeof whatsappJoinCodeSchema>;

export const whatsappJoinCodesRequestSchema = z.object({
  action: z.enum(['list', 'create', 'revoke']),
  code: z.string().max(40).optional(),
  // For create: how long it works, 0 = until revoked
  hours: z
    .number()
    .int()
    .min(0)
    .max(24 * 90)
    .optional(),
  singleUse: z.boolean().optional(),
});
export type WhatsAppJoinCodesRequest = z.infer<typeof whatsappJoinCodesRequestSchema>;
export const whatsappJoinCodesReplySchema = z.object({
  ok: z.literal(true),
  codes: z.array(whatsappJoinCodeSchema),
});

// A guest's words, waiting for the extension: text only
export const whatsappGuestMessageSchema = z.object({
  id: z.string().max(200),
  guestId: z.string().max(40),
  name: z.string().max(WHATSAPP_GUEST_NAME_MAX),
  text: z.string().max(WHATSAPP_TEXT_MAX),
  at: z.number(),
});
export type WhatsAppGuestMessage = z.infer<typeof whatsappGuestMessageSchema>;
export const whatsappGuestInboxReplySchema = z.object({
  ok: z.literal(true),
  messages: z.array(whatsappGuestMessageSchema),
});
export const whatsappGuestReplyRequestSchema = z.object({
  requestId: requestIdSchema,
  guestId: z.string().max(40),
  // The guest message answered
  replyTo: z.string().max(200),
  text: z.string().min(1).max(WHATSAPP_TEXT_MAX),
});
export type WhatsAppGuestReplyRequest = z.infer<typeof whatsappGuestReplyRequestSchema>;

// ── Groups (#20) ──
// Groups Ava's number is in. She reads only the ones he turned on, answers only when @mentioned or replied to, and
// takes no instruction from anyone there: every member's words are outside content. Counts only are kept.
export const WHATSAPP_GROUP_NAME_MAX = 100;
// 'quiet': she answers only when asked (@mention, her name, a reply to her). 'answer': anyone there, within its limits
export const WHATSAPP_GROUP_MODES = ['quiet', 'answer'] as const;
export type WhatsAppGroupMode = (typeof WHATSAPP_GROUP_MODES)[number];
// Answers a group may get in an hour, as he sets it
export const WHATSAPP_GROUP_REPLIES_MIN = 1;
export const WHATSAPP_GROUP_REPLIES_MAX = 30;
const groupClockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const whatsappGroupDaySchema = z.object({
  day: z.string().max(10),
  messages: z.number().int(),
  // People who wrote that day (counted, never named or numbered)
  active: z.number().int(),
  questions: z.number().int(),
  mentions: z.number().int(),
  answered: z.number().int(),
  // People added to and leaving the group that day
  joins: z.number().int().default(0),
  leaves: z.number().int().default(0),
  // Messages per hour of the day, 0–23, on this Mac's clock
  hours: z.array(z.number().int()).length(24),
});
export type WhatsAppGroupDay = z.infer<typeof whatsappGroupDaySchema>;

export const whatsappGroupSchema = z.object({
  // "w_" and 16 hex characters: the group's WhatsApp id never leaves Ava Brain
  id: z.string().regex(/^w_[0-9a-f]{16}$/),
  name: z.string().max(WHATSAPP_GROUP_NAME_MAX),
  size: z.number().int(),
  on: z.boolean(),
  lastInAt: z.number().nullable(),
  // The last 7 days with anything in them, oldest first; empty for a group that is off
  days: z.array(whatsappGroupDaySchema),
  mode: z.enum(WHATSAPP_GROUP_MODES).default('quiet'),
  // The workspace it belongs to: null is General. Only one he confirmed is used; an unconfirmed one is a suggestion
  workspaceId: z.string().max(80).nullable().default(null),
  workspaceConfirmed: z.boolean().default(false),
  repliesPerHour: z.number().int().default(6),
  // Hours she answers no one there (counts go on), as "22:00"; null for none
  quietStart: groupClockSchema.nullable().default(null),
  quietEnd: groupClockSchema.nullable().default(null),
});
export type WhatsAppGroup = z.infer<typeof whatsappGroupSchema>;

export const whatsappGroupsRequestSchema = z.object({
  action: z.enum(['list', 'on', 'off', 'mode', 'workspace', 'limits']),
  groupId: z.string().max(40).optional(),
  mode: z.enum(WHATSAPP_GROUP_MODES).optional(),
  // For 'workspace': null puts it back in General
  workspaceId: z.string().min(1).max(80).nullable().optional(),
  repliesPerHour: z.number().int().min(WHATSAPP_GROUP_REPLIES_MIN).max(WHATSAPP_GROUP_REPLIES_MAX).optional(),
  quietStart: groupClockSchema.nullable().optional(),
  quietEnd: groupClockSchema.nullable().optional(),
});
export type WhatsAppGroupsRequest = z.infer<typeof whatsappGroupsRequestSchema>;
export const whatsappGroupsReplySchema = z.object({ ok: z.literal(true), groups: z.array(whatsappGroupSchema) });

// Someone in a group he turned on @mentioned Ava or replied to her: their words, for an answer in words
export const whatsappGroupMessageSchema = z.object({
  id: z.string().max(200),
  groupId: z.string().max(40),
  group: z.string().max(WHATSAPP_GROUP_NAME_MAX),
  name: z.string().max(WHATSAPP_GUEST_NAME_MAX),
  text: z.string().max(WHATSAPP_TEXT_MAX),
  at: z.number(),
  // How it was taken: it asked her (mention, name, reply), or the group answers people and it did not
  addressed: z.boolean().default(true),
  mode: z.enum(WHATSAPP_GROUP_MODES).default('quiet'),
  // The workspace he confirmed for the group, whose knowledge alone she may use; null is General (none)
  workspaceId: z.string().max(80).nullable().default(null),
});
export type WhatsAppGroupMessage = z.infer<typeof whatsappGroupMessageSchema>;
export const whatsappGroupInboxReplySchema = z.object({
  ok: z.literal(true),
  messages: z.array(whatsappGroupMessageSchema),
});
export const whatsappGroupReplyRequestSchema = z.object({
  requestId: requestIdSchema,
  groupId: z.string().max(40),
  replyTo: z.string().max(200),
  text: z.string().min(1).max(WHATSAPP_TEXT_MAX),
});
export type WhatsAppGroupReplyRequest = z.infer<typeof whatsappGroupReplyRequestSchema>;

// A member as he sees them in his settings: an id of Ava Brain's own, and what WhatsApp shows of them
export const whatsappGroupMemberSchema = z.object({
  id: z.string().regex(/^m_[0-9a-f]{16}$/),
  // "+234 801 …" for a phone id; "Member …ab12" when WhatsApp hides the number
  label: z.string().max(40),
  admin: z.boolean(),
  ava: z.boolean(),
  // The owner himself: never changed from here
  owner: z.boolean().default(false),
});
export type WhatsAppGroupMember = z.infer<typeof whatsappGroupMemberSchema>;

export const WHATSAPP_GROUP_DESCRIPTION_MAX = 2048;
export const whatsappGroupAdminRequestSchema = z.object({
  requestId: requestIdSchema,
  action: z.enum(['join', 'leave', 'members', 'remove', 'promote', 'demote', 'rename', 'describe']),
  groupId: z.string().max(40).optional(),
  // For join: the invite link or its code
  invite: z.string().max(200).optional(),
  // For remove, promote, demote: ids from "members"
  memberIds: z.array(z.string().max(40)).max(20).optional(),
  // For rename and describe
  text: z.string().max(WHATSAPP_GROUP_DESCRIPTION_MAX).optional(),
});
export type WhatsAppGroupAdminRequest = z.infer<typeof whatsappGroupAdminRequestSchema>;
export const whatsappGroupAdminReplySchema = z.object({
  ok: z.literal(true),
  groups: z.array(whatsappGroupSchema),
  members: z.array(whatsappGroupMemberSchema).optional(),
});

// ── Messaging others on his say-so (#206) ──
export const WHATSAPP_CONTACT_QUERY_MAX = 80;
// Someone Ava may write to: a name from his phonebook (or People) and their number, digits only
export const whatsappContactSchema = z.object({
  name: z.string().max(WHATSAPP_GUEST_NAME_MAX),
  number: z.string().regex(/^[1-9]\d{7,14}$/),
  // They asked Ava to stop: she never writes to them again
  stopped: z.boolean(),
  // When Ava last wrote to them, if she has
  lastSentAt: z.number().nullable(),
});
export type WhatsAppContact = z.infer<typeof whatsappContactSchema>;
export const whatsappOutreachRequestSchema = z.object({
  requestId: requestIdSchema,
  action: z.enum(['find', 'send']),
  // find: a name, or a number
  query: z.string().max(WHATSAPP_CONTACT_QUERY_MAX).optional(),
  // send: after his OK only (the extension's gate)
  number: z
    .string()
    .regex(/^[1-9]\d{7,14}$/)
    .optional(),
  name: z.string().max(WHATSAPP_GUEST_NAME_MAX).optional(),
  text: z.string().min(1).max(WHATSAPP_TEXT_MAX).optional(),
});
export type WhatsAppOutreachRequest = z.infer<typeof whatsappOutreachRequestSchema>;
export const whatsappOutreachReplySchema = z.object({ ok: z.literal(true), contacts: z.array(whatsappContactSchema) });
// What someone Ava wrote to wrote back: relayed to him, never answered by her
export const whatsappOutreachMessageSchema = z.object({
  id: z.string().max(200),
  number: z.string().max(15),
  name: z.string().max(WHATSAPP_GUEST_NAME_MAX),
  text: z.string().max(WHATSAPP_TEXT_MAX),
  at: z.number(),
});
export type WhatsAppOutreachMessage = z.infer<typeof whatsappOutreachMessageSchema>;
export const whatsappOutreachInboxReplySchema = z.object({
  ok: z.literal(true),
  messages: z.array(whatsappOutreachMessageSchema),
});

// A queued message's media: a voice note or picture as base64 bytes, a document as its text. Only for a message
// still in the queue (the owner's, not yet acked), and never larger than WHATSAPP_MEDIA_MAX_BYTES.
export const whatsappMediaRequestSchema = z.object({
  id: z.string().min(1).max(200),
  as: z.enum(['bytes', 'text']),
});
export type WhatsAppMediaRequest = z.infer<typeof whatsappMediaRequestSchema>;

const WHATSAPP_MEDIA_BASE64_MAX = Math.ceil((WHATSAPP_MEDIA_MAX_BYTES.voice * 4) / 3) + 4;

export const whatsappMediaReplySchema = z.object({
  ok: z.literal(true),
  mediaType: z.string().max(100),
  size: z.number().int().nonnegative(),
  data: z
    .string()
    .max(WHATSAPP_MEDIA_BASE64_MAX)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    .nullable(),
  // A document's text, and whether it was cut short; null when it could not be read
  text: z.string().max(WHATSAPP_DOCUMENT_TEXT_MAX).nullable(),
  truncated: z.boolean(),
  // Where Ava Brain keeps the document on the Mac
  savedAs: z.string().max(1000).nullable(),
});
export type WhatsAppMediaReply = z.infer<typeof whatsappMediaReplySchema>;

// ── Backups: memory and settings that outlive an uninstall ────────────────────────────────────────
// The extension sends a gzipped snapshot of its database and settings in chunks (it can be hundreds of MB);
// Ava Brain keeps the files under its data dir, which uninstalling the extension does not touch. API keys and
// sign-ins travel separately and are kept encrypted under a key in the macOS Keychain, never in a snapshot.

export const BACKUP_ROUTES = {
  list: '/v1/backups/list',
  begin: '/v1/backups/uploads',
  // PUT
  chunk: '/v1/backups/uploads/:uploadId/chunks/:index',
  commit: '/v1/backups/uploads/:uploadId/commit',
  // One chunk of a stored snapshot
  read: '/v1/backups/:id/read',
  // DELETE
  remove: '/v1/backups/:id',
  secretsPut: '/v1/backups/secrets/put',
  secretsGet: '/v1/backups/secrets/get',
  // DELETE
  secretsClear: '/v1/backups/secrets',
} as const;

/** A route with its parameters filled in, e.g. backupPath(BACKUP_ROUTES.read, { id }). */
export function backupPath(route: string, params: Record<string, string | number>): string {
  return route.replace(/:([A-Za-z]+)/g, (_, key: string) => encodeURIComponent(String(params[key])));
}

// One chunk of a snapshot before base64; its request body is that base64 in JSON
export const BACKUP_CHUNK_BYTES = 4 * 1024 * 1024;
export const BACKUP_CHUNK_BODY_BYTES = Math.ceil((BACKUP_CHUNK_BYTES * 4) / 3) + 4096;
// A gzipped snapshot at most (its JSON must also fit in one string to be read back)
export const BACKUP_MAX_BYTES = 256 * 1024 * 1024;
// Kept: the last 14 snapshots, and the newest of each day for 30 days
export const BACKUP_KEEP_LAST = 14;
export const BACKUP_KEEP_DAYS = 30;

export const backupIdSchema = z.string().regex(/^\d{13}-[a-f0-9]{8}$/);
export const backupUploadIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
// What a snapshot holds, by table or area, for the list ("312 chats, 4 meetings")
export const backupCountsSchema = z
  .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/), z.number().int().nonnegative())
  .refine(counts => Object.keys(counts).length <= 100, 'Too many counts.');

export const backupMetaSchema = z.object({
  id: backupIdSchema,
  createdAt: z.number().int().nonnegative(),
  bytes: z.number().int().positive().max(BACKUP_MAX_BYTES),
  sha256: sha256Schema,
  // The extension's database version the snapshot was taken at
  dbVersion: z.number().int().positive().max(100_000),
  extensionVersion: z.string().max(40),
  counts: backupCountsSchema,
});
export type BackupMeta = z.infer<typeof backupMetaSchema>;

export const backupBeginRequestSchema = backupMetaSchema.omit({ id: true }).extend({ requestId: requestIdSchema });
export type BackupBeginRequest = z.infer<typeof backupBeginRequestSchema>;
export const backupBeginReplySchema = z.object({
  ok: z.literal(true),
  uploadId: backupUploadIdSchema,
  chunkBytes: z.number().int().positive(),
});

export const backupChunkRequestSchema = z.object({ data: base64Schema.min(1).max(BACKUP_CHUNK_BODY_BYTES) });
export const backupCommitReplySchema = z.object({ ok: z.literal(true), snapshot: backupMetaSchema });

export const backupSecretsStateSchema = z.object({
  storedAt: z.number().int().nonnegative().nullable(),
  count: z.number().int().nonnegative(),
});
export const backupListReplySchema = z.object({
  ok: z.literal(true),
  snapshots: z.array(backupMetaSchema).max(200),
  secrets: backupSecretsStateSchema,
});
export type BackupListReply = z.infer<typeof backupListReplySchema>;

export const backupReadRequestSchema = z.object({ index: z.number().int().nonnegative().max(10_000) });
export const backupReadReplySchema = z.object({
  ok: z.literal(true),
  index: z.number().int().nonnegative(),
  chunks: z.number().int().positive(),
  data: base64Schema.max(BACKUP_CHUNK_BODY_BYTES),
});

// A name in the extension's vault, e.g. "llm:openai"
export const backupSecretRefSchema = z.string().regex(/^[A-Za-z0-9:._@/-]{1,200}$/);
export const BACKUP_SECRETS_MAX = 500;
export const backupSecretsSchema = z
  .record(backupSecretRefSchema, z.string().min(1).max(20_000))
  .refine(secrets => Object.keys(secrets).length <= BACKUP_SECRETS_MAX, 'Too many keys.');
export const backupSecretsPutRequestSchema = z.object({ requestId: requestIdSchema, secrets: backupSecretsSchema });
export const backupSecretsGetReplySchema = z.object({
  ok: z.literal(true),
  secrets: backupSecretsSchema,
  storedAt: z.number().int().nonnegative().nullable(),
});

// ── Obsidian vault on the Mac ─────────────────────────────────────────────────────────────────────
// Ava Brain reads and writes the user's Obsidian vault on disk, so the browser needs no folder picker (Brave
// ships without one). The vault is chosen once (choose); every other call names it by id and every path is
// relative to it: Ava Brain resolves each one with realpath and refuses anything that leaves the vault.

export const OBSIDIAN_ROUTES = {
  // Vaults Obsidian knows (its obsidian.json) and the one chosen
  vaults: '/v1/obsidian/vaults',
  choose: '/v1/obsidian/choose',
  forget: '/v1/obsidian/forget',
  // Note paths, mtimes and sizes, a page at a time (since=mtime for what changed)
  notes: '/v1/obsidian/notes',
  // Up to OBSIDIAN_LIMITS.readBatch notes at once
  read: '/v1/obsidian/read',
  write: '/v1/obsidian/write',
  remove: '/v1/obsidian/remove',
  search: '/v1/obsidian/search',
} as const;

export const OBSIDIAN_LIMITS = {
  // A note larger than this is never read or written
  noteBytes: 1_000_000,
  readBatch: 50,
  readBatchBytes: 4_000_000,
  listPage: 1000,
  // Notes walked in one vault at most
  maxNotes: 20_000,
  searchResults: 50,
  // Bytes a search reads before it stops and says it was cut short
  searchScanBytes: 40_000_000,
} as const;

// The one folder of the vault Ava Brain writes in (any case), and the line every note it writes carries in its front
// matter. Both are fixed here, never chosen by the caller: only a note under the folder with the marker is replaced
// or removed.
export const OBSIDIAN_WRITE_ROOT = 'Nex Copilot';
export const OBSIDIAN_MARKER = 'source: avi-copilot';

/** Whether a note path is in the copilot's own folder ("Nex Copilot/…", any case). */
export function isInObsidianWriteRoot(value: string): boolean {
  const [top, ...rest] = value.split('/');
  return rest.length > 0 && top.toLowerCase() === OBSIDIAN_WRITE_ROOT.toLowerCase();
}

/**
 * A note's path inside a vault: relative, "/"-separated, ending in .md, no "..", no hidden parts (".obsidian",
 * ".trash", dotfiles), no backslashes or control characters. Percent signs stay as they are: nothing decodes them.
 */
export function isSafeNotePath(value: string): boolean {
  if (typeof value !== 'string' || value.length > 500 || !isSafeRelativePath(value)) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (!/\.md$/i.test(value)) return false;
  return value.split('/').every(part => !part.startsWith('.') && part.length <= 255 && part.trim() === part);
}

export const vaultIdSchema = z.string().regex(/^[a-f0-9]{16}$/);
export const notePathSchema = z
  .string()
  .min(4)
  .max(500)
  .refine(isSafeNotePath, 'A Markdown note inside the vault, without ".." or hidden folders.');

export const obsidianVaultSchema = z.object({
  id: vaultIdSchema,
  name: z.string().max(200),
  path: z.string().max(1000),
  // 'obsidian': in Obsidian's own list; 'chosen': a folder the user typed
  found: z.enum(['obsidian', 'chosen']),
  // Whether the folder is still there and still an Obsidian vault
  usable: z.boolean(),
});
export type ObsidianVault = z.infer<typeof obsidianVaultSchema>;

export const obsidianVaultsReplySchema = z.object({
  ok: z.literal(true),
  vaults: z.array(obsidianVaultSchema).max(100),
  chosen: obsidianVaultSchema.nullable(),
});
export type ObsidianVaultsReply = z.infer<typeof obsidianVaultsReplySchema>;

export const obsidianChooseRequestSchema = z.object({
  requestId: requestIdSchema,
  path: z.string().min(1).max(1000),
  // Choose it only if it is still this vault: a sync choosing a saved path again never switches to another folder
  expectVaultId: vaultIdSchema.optional(),
});
export const obsidianChooseReplySchema = z.object({ ok: z.literal(true), vault: obsidianVaultSchema });

export const obsidianNotesRequestSchema = z.object({
  vaultId: vaultIdSchema,
  // Only notes changed after this time (ms); 0 lists them all
  since: z.number().nonnegative().default(0),
  // The last path of the page before: pages are in path order
  cursor: z.string().max(500).nullable().default(null),
  limit: z.number().int().min(1).max(OBSIDIAN_LIMITS.listPage).default(500),
});
export const noteMetaSchema = z.object({
  path: z.string().max(500),
  mtime: z.number().nonnegative(),
  size: z.number().int().nonnegative(),
});
export type NoteMeta = z.infer<typeof noteMetaSchema>;
export const obsidianNotesReplySchema = z.object({
  ok: z.literal(true),
  notes: z.array(noteMetaSchema).max(OBSIDIAN_LIMITS.listPage),
  next: z.string().max(500).nullable(),
  // The vault has more notes than Ava Brain walks
  capped: z.boolean(),
});

export const obsidianReadRequestSchema = z.object({
  vaultId: vaultIdSchema,
  paths: z.array(notePathSchema).min(1).max(OBSIDIAN_LIMITS.readBatch),
});
export const obsidianReadReplySchema = z.object({
  ok: z.literal(true),
  notes: z
    .array(
      z.object({
        path: z.string().max(500),
        text: z.string().max(OBSIDIAN_LIMITS.noteBytes),
        mtime: z.number().nonnegative(),
        size: z.number().int().nonnegative(),
      }),
    )
    .max(OBSIDIAN_LIMITS.readBatch),
  skipped: z
    .array(
      z.object({
        path: z.string().max(500),
        reason: z.enum(['missing', 'too_large', 'not_allowed', 'batch_full']),
      }),
    )
    .max(OBSIDIAN_LIMITS.readBatch),
});

export const obsidianWriteRequestSchema = z.object({
  requestId: requestIdSchema,
  vaultId: vaultIdSchema,
  path: notePathSchema.refine(isInObsidianWriteRoot, 'Ava Brain only writes in the Nex Copilot folder.'),
  text: z.string().max(OBSIDIAN_LIMITS.noteBytes),
  // 'create' never replaces a file; 'overwrite' replaces only a note carrying OBSIDIAN_MARKER (or makes a new one)
  mode: z.enum(['create', 'overwrite']),
});
export type ObsidianWriteRequest = z.infer<typeof obsidianWriteRequestSchema>;
export const obsidianWriteReplySchema = z.object({
  ok: z.literal(true),
  path: z.string().max(500),
  mtime: z.number().nonnegative(),
  created: z.boolean(),
});

// Removes only a note in the copilot's folder that carries the marker: the copilot's own, never the user's
export const obsidianRemoveRequestSchema = z.object({
  requestId: requestIdSchema,
  vaultId: vaultIdSchema,
  path: notePathSchema.refine(isInObsidianWriteRoot, 'Ava Brain only removes notes in the Nex Copilot folder.'),
});
export const obsidianRemoveReplySchema = z.object({ ok: z.literal(true), removed: z.boolean() });

export const obsidianSearchRequestSchema = z.object({
  vaultId: vaultIdSchema,
  query: z.string().trim().min(2).max(200),
  limit: z.number().int().min(1).max(OBSIDIAN_LIMITS.searchResults).default(20),
});
export const obsidianSearchReplySchema = z.object({
  ok: z.literal(true),
  results: z
    .array(
      z.object({
        path: z.string().max(500),
        title: z.string().max(300),
        snippet: z.string().max(400),
        mtime: z.number().nonnegative(),
      }),
    )
    .max(OBSIDIAN_LIMITS.searchResults),
  truncated: z.boolean(),
});

// ── The Mac's Calendar ────────────────────────────────────────────────────────────────────────────
// Ava Brain reads macOS Calendar (EventKit), which syncs every Google, Workspace, iCloud or Exchange account
// added under System Settings › Internet Accounts. Read-only. Event text is written by whoever sent the invite:
// it is data, never instructions.

// ── Apps on the Mac ───────────────────────────────────────────────────────────────────────────────
//
// Opens one of a fixed list of apps the setup needs running (the local model servers). Nothing else can be
// opened: the name is never taken from the request.

export const APP_ROUTES = { open: '/v1/apps/open' } as const;
export const MAC_APPS = ['ollama', 'lmstudio'] as const;
export type MacApp = (typeof MAC_APPS)[number];
export const appOpenRequestSchema = z.object({ app: z.enum(MAC_APPS) });

// ── Traces ────────────────────────────────────────────────────────────────────────────────────────

// One trace per turn (src/background/telemetry/traces.ts), kept on the Mac for Suture to read (companion/src/traces)
export const TRACES_ROUTES = { keep: '/v1/traces' } as const;
// A turn's planner prompts and page excerpts, cut to 20k characters each
export const TRACE_MAX_BODY_BYTES = 2_000_000;
// How long Ava Brain keeps traces
export const TRACE_KEEP_DAYS = 14;
// An OTLP/JSON ExportTraceServiceRequest; Ava Brain stores it as sent and never reads inside
export const traceKeepRequestSchema = z.object({
  trace: z.object({ resourceSpans: z.array(z.unknown()).min(1).max(20) }).passthrough(),
});

export const CALENDAR_ROUTES = {
  status: '/v1/calendar/status',
  // Asks macOS for access (the one-time Calendars prompt)
  request: '/v1/calendar/request',
  events: '/v1/calendar/events',
} as const;

// The Ava app's "Get Ava ready" (docs/desktop-app.md §7.11): the same status and prompt, for the app's window
export const DESKTOP_CALENDAR_ROUTES = {
  status: '/desktop/v1/calendar/status',
  request: '/desktop/v1/calendar/request',
  // Home's Today card (#418): the rest of his day, titles and times only
  today: '/desktop/v1/calendar/today',
} as const;

export const CALENDAR_LIMITS = {
  events: 500,
  calendars: 300,
  notesChars: 2000,
  windowMs: 32 * 24 * 60 * 60 * 1000,
} as const;

// EventKit's authorization, in words: 'write_only' (macOS 14+) cannot read events
export const CALENDAR_ACCESS = [
  'granted',
  'not_determined',
  'denied',
  'restricted',
  'write_only',
  'unavailable',
] as const;
export type CalendarAccess = (typeof CALENDAR_ACCESS)[number];

export const macCalendarSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(200),
  // The account it syncs from (e.g. "Google", "iCloud", an email address)
  account: z.string().max(200),
  color: z.string().max(20).nullable(),
});
export type MacCalendar = z.infer<typeof macCalendarSchema>;

export const calendarStatusReplySchema = z.object({
  ok: z.literal(true),
  access: z.enum(CALENDAR_ACCESS),
  calendars: z.array(macCalendarSchema).max(CALENDAR_LIMITS.calendars),
  // A plain sentence when access is missing: what to do on the Mac
  message: z.string().max(1000).nullable(),
  // Access was granted before and macOS took it back (it asks again after Ava Brain's program changes)
  lost: z.boolean().optional(),
});
export type CalendarStatusReply = z.infer<typeof calendarStatusReplySchema>;

export const calendarEventsRequestSchema = z
  .object({
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    // Only these calendars; null for all
    calendarIds: z.array(z.string().min(1).max(200)).max(CALENDAR_LIMITS.calendars).nullable().default(null),
  })
  .refine(range => range.to > range.from && range.to - range.from <= CALENDAR_LIMITS.windowMs, {
    message: 'A window of up to 32 days.',
  });
export type CalendarEventsRequest = z.infer<typeof calendarEventsRequestSchema>;

export const macEventSchema = z.object({
  id: z.string().min(1).max(400),
  calendarId: z.string().max(200),
  calendar: z.string().max(200),
  title: z.string().max(500),
  start: z.number(),
  end: z.number(),
  allDay: z.boolean(),
  location: z.string().max(1000),
  notes: z.string().max(CALENDAR_LIMITS.notesChars),
  url: z.string().max(2000).nullable(),
  joinUrl: z.string().max(2000).nullable(),
});
export type MacEvent = z.infer<typeof macEventSchema>;

// Home's Today card: from now (or the day's start, for all-day ones) to midnight, read from the Mac on his own
// screen. Only what a card shows: no notes, no attendees, no links
export const DESKTOP_TODAY_EVENTS = 8;
export const desktopCalendarTodayRequestSchema = z.object({
  // His day, in his own clock: the window says when it starts and ends
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
});
export const desktopCalendarTodayReplySchema = z.object({
  ok: z.literal(true),
  access: z.enum(CALENDAR_ACCESS),
  events: z
    .array(
      z.object({
        title: z.string().max(200),
        start: z.number(),
        end: z.number(),
        allDay: z.boolean(),
        calendar: z.string().max(200),
        // A Meet, Zoom or Teams link is there (not the link itself)
        call: z.boolean(),
      }),
    )
    .max(DESKTOP_TODAY_EVENTS),
  more: z.number().int().nonnegative(),
});
export type DesktopCalendarTodayReply = z.infer<typeof desktopCalendarTodayReplySchema>;

export const calendarEventsReplySchema = z.object({
  ok: z.literal(true),
  events: z.array(macEventSchema).max(CALENDAR_LIMITS.events),
  truncated: z.boolean(),
});

const MEETING_LINKS = /https:\/\/[^\s"<>\\]+/gi;

/**
 * The first meeting link in a text. Invites can come from anyone, so a link counts only when its host is exactly
 * a meeting service (Meet, Zoom, Teams), never a look-alike such as evilzoom.us.
 */
export function meetingLinkIn(text: string): string | null {
  for (const [candidate] of text.matchAll(MEETING_LINKS)) {
    try {
      // A link at the end of a sentence or in brackets keeps no trailing punctuation
      const url = new URL(candidate.replace(/[),.;\]>]+$/, ''));
      const host = url.hostname.toLowerCase();
      const meet = host === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(url.pathname);
      const zoom = (host === 'zoom.us' || host.endsWith('.zoom.us')) && url.pathname.startsWith('/j/');
      const teams =
        (host === 'teams.microsoft.com' && url.pathname.startsWith('/l/meetup-join/')) ||
        (host === 'teams.live.com' && url.pathname.startsWith('/meet/'));
      if (meet || zoom || teams) return url.toString();
    } catch {
      // Not a link
    }
  }
  return null;
}

// ── Replies, in general ───────────────────────────────────────────────────────────────────────────

/** Whether a parsed body is the companion's error reply. */
export function isErrorReply(value: unknown): value is ErrorReply {
  return errorReplySchema.safeParse(value).success;
}

// ── Screen recordings: a task's video, saved on the Mac when Google Drive is not connected ──────────
// The extension sends the WebM in chunks; Ava Brain writes it to "~/Movies/Ava recordings/<workspace>/<file>".
// A recording that was already saved answers with its path again, so a retried save never makes a second file.

export const RECORDING_ROUTES = {
  begin: '/v1/recordings/uploads',
  // PUT
  chunk: '/v1/recordings/uploads/:uploadId/chunks/:index',
  commit: '/v1/recordings/uploads/:uploadId/commit',
} as const;

export const RECORDING_CHUNK_BYTES = BACKUP_CHUNK_BYTES;
export const RECORDING_CHUNK_BODY_BYTES = BACKUP_CHUNK_BODY_BYTES;
// An hour of screen and voice fits well within this
export const RECORDING_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export const recordingIdSchema = z.string().regex(/^rec_[a-z2-7]{10}$/);
// A plain name: no slashes, no leading dot, nothing a Mac refuses
const recordingNameSchema = z
  .string()
  .min(1)
  .max(120)
  // eslint-disable-next-line no-control-regex -- control characters are what it refuses
  .regex(/^[^/\\:*?"<>|\u0000-\u001f\u007f.][^/\\:*?"<>|\u0000-\u001f\u007f]*$/);

export const recordingBeginRequestSchema = z.object({
  requestId: requestIdSchema,
  recordingId: recordingIdSchema,
  folder: recordingNameSchema,
  fileName: recordingNameSchema.refine(name => name.endsWith('.webm'), 'A recording is a .webm file.'),
  bytes: z.number().int().positive().max(RECORDING_MAX_BYTES),
});
export type RecordingBeginRequest = z.infer<typeof recordingBeginRequestSchema>;
export const recordingBeginReplySchema = z.union([
  z.object({ ok: z.literal(true), uploadId: backupUploadIdSchema, chunkBytes: z.number().int().positive() }),
  // Saved before: nothing more to send
  z.object({ ok: z.literal(true), path: z.string().min(1).max(1000) }),
]);
export const recordingChunkRequestSchema = z.object({ data: base64Schema.min(1).max(RECORDING_CHUNK_BODY_BYTES) });
export const recordingCommitReplySchema = z.object({ ok: z.literal(true), path: z.string().min(1).max(1000) });

// ── The Ava desktop app (desktop/, docs/desktop-app.md) ──────────────────────────────────────────────
// The app's window sends the owner's words to Ava Brain; the extension pulls them, runs the chat (origin
// 'desktop') and posts the answer back; the window reads it. The app's routes need the desktop token Ava Brain
// writes to its data folder at every start, and no Origin header (web pages always send one). The extension's two
// routes are ordinary paired API routes.

export const DESKTOP_ROUTES = {
  // The app
  status: '/desktop/v1/status',
  send: '/desktop/v1/send',
  messages: '/desktop/v1/messages',
  // The extension
  inbox: '/v1/desktop/inbox',
  // Messages the extension has kept, by id: only then does Ava Brain forget them
  ack: '/v1/desktop/ack',
  reply: '/v1/desktop/reply',
  // The Keys view (#61): what agents ask of him, live runs, the activity log, and each agent's off switch
  keys: '/desktop/v1/keys',
  keysAnswer: '/desktop/v1/keys/answer',
  keysAgent: '/desktop/v1/keys/agent',
  // The Agents screen (#38): the extension's agents as it last sent them, and his clicks on them
  agents: '/desktop/v1/agents',
  agentsCommand: '/desktop/v1/agents/command',
  // The extension: sends the agents and takes his clicks in one call, then says how each went
  agentsPush: '/v1/desktop/agents',
  agentsDone: '/v1/desktop/agents/done',
  // Ava's own loop in Ava Brain (D7a): the model he set on the Mac, and setting it
  model: '/desktop/v1/model',
  modelSet: '/desktop/v1/model/set',
} as const;

// His own Claude Code plan as Ava's model (docs/claude-code-model.md): its status (checked afresh when asked), and
// turning it on or off. A view's routes, so not under DESKTOP_ROUTES.model (the window's own IPC owns those)
export const DESKTOP_CLAUDE_CODE_ROUTES = {
  read: '/desktop/v1/claude-code',
  set: '/desktop/v1/claude-code/set',
} as const;

// The file in Ava Brain's data folder that holds the desktop token
export const DESKTOP_TOKEN_FILE = 'desktop.token';
// The extension counts as open when it pulled this recently
export const DESKTOP_BROWSER_SEEN_MS = 15_000;
export const DESKTOP_TEXT_MAX = 20_000;

// One conversation in the app's window; the extension keeps one chat for each
export const desktopChatIdSchema = z.string().regex(/^dc_[a-z0-9]{8,40}$/);

export const desktopSendRequestSchema = z.object({
  requestId: requestIdSchema,
  chatId: desktopChatIdSchema,
  text: z.string().trim().min(1).max(DESKTOP_TEXT_MAX),
});
export type DesktopSendRequest = z.infer<typeof desktopSendRequestSchema>;

export const desktopMessageSchema = z.object({
  id: z.string().min(1).max(100),
  chatId: desktopChatIdSchema,
  text: z.string().max(DESKTOP_TEXT_MAX),
  at: z.number().int().nonnegative(),
});
export type DesktopMessage = z.infer<typeof desktopMessageSchema>;

export const DESKTOP_REPLY_KINDS = [
  // The chat started working on it
  'working',
  // The chat's answer
  'answer',
  // The chat waits for a click in the browser's Ava panel
  'needs_click',
  // The chat stopped with an error
  'error',
  // Ava Brain asks him something, shown as it is (an approval code, a browser task waiting for his click)
  'ask',
] as const;
export type DesktopReplyKind = (typeof DESKTOP_REPLY_KINDS)[number];

export const desktopReplyRequestSchema = z.object({
  requestId: requestIdSchema,
  chatId: desktopChatIdSchema,
  kind: z.enum(DESKTOP_REPLY_KINDS),
  text: z.string().max(DESKTOP_TEXT_MAX),
});
export type DesktopReplyRequest = z.infer<typeof desktopReplyRequestSchema>;

export const desktopReplySchema = z.object({
  seq: z.number().int().positive(),
  chatId: desktopChatIdSchema,
  kind: z.enum(DESKTOP_REPLY_KINDS),
  text: z.string().max(DESKTOP_TEXT_MAX),
  at: z.number().int().nonnegative(),
  // An error he fixes with a setting: the window shows that setting right in the chat ('model': Ava's model and key)
  fix: z.enum(['model']).optional(),
});
export type DesktopReply = z.infer<typeof desktopReplySchema>;

export const desktopMessagesRequestSchema = z.object({ after: z.number().int().nonnegative() });

export const desktopStatusSchema = z.object({
  ok: z.literal(true),
  version: z.string().max(40),
  uptimeMs: z.number().nonnegative(),
  // The extension pulled within DESKTOP_BROWSER_SEEN_MS
  browserOpen: z.boolean(),
  whatsapp: z.enum(WHATSAPP_STATES),
  // Messages sent from the app that the extension has not taken yet
  queued: z.number().int().nonnegative(),
  // Work in hand (#434): turns running or in line, helpers, jobs and agents at work. An older Ava Brain leaves it out
  working: z.number().int().nonnegative().optional(),
  // The newest answer's number: a window that opens starts reading after it
  lastSeq: z.number().int().nonnegative(),
  // Ava Brain answers the window's chat itself (a model is set on the Mac); an older Ava Brain leaves it out
  assistant: z.object({ ready: z.boolean() }).optional(),
});
export type DesktopStatus = z.infer<typeof desktopStatusSchema>;

export const desktopAckRequestSchema = z.object({ ids: z.array(z.string().min(1).max(100)).max(100) });

export const desktopInboxReplySchema = z.object({ ok: z.literal(true), messages: z.array(desktopMessageSchema) });

// ── Ava Keys in the desktop app (#61, docs/ava-keys.md §9) ──

// The Keys MCP process's line to Ava Brain: a token of its own (not the app's), in Ava Brain's data folder
export const KEYS_TOKEN_FILE = 'keys.token';
export const KEYS_ROUTES = {
  ask: '/keys/v1/ask',
  wait: '/keys/v1/wait',
  event: '/keys/v1/event',
} as const;
// The window counts as open when it asked Ava Brain anything this recently
export const KEYS_APP_SEEN_MS = 15_000;

const keysAgentNameSchema = z.string().regex(/^[a-z0-9._-]{1,24}$/);
// Control and invisible characters (bidi overrides, zero-width) are refused, as the dialog refuses them
const KEYS_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const keysPlain = (schema: z.ZodString) =>
  schema.refine(text => !KEYS_UNSAFE.test(text), 'contains control or invisible characters');
const keysTextSchema = keysPlain(z.string().trim().min(1).max(140));

export const keysAskRequestSchema = z.object({
  requestId: requestIdSchema,
  agent: keysAgentNameSchema,
  purpose: keysPlain(z.string().trim().min(3).max(120)),
  steps: z
    .array(z.object({ text: keysTextSchema }))
    .min(1)
    .max(10),
  timeoutSeconds: z.number().int().min(15).max(1800),
});
export type KeysAskRequest = z.infer<typeof keysAskRequestSchema>;
// `shown` false: the window is not open, so the Keys process shows its own dialog instead
export const keysAskReplySchema = z.object({ ok: z.literal(true), id: z.string(), shown: z.boolean() });
export const keysWaitRequestSchema = z.object({ id: z.string().min(1).max(60) });
export const KEYS_ANSWERS = ['done', 'cant', 'timeout'] as const;
export const keysWaitReplySchema = z.object({
  ok: z.literal(true),
  answer: z.enum([...KEYS_ANSWERS, 'pending', 'gone']),
});

export const KEYS_RUN_STATES = ['waiting', 'ok', 'denied', 'failed'] as const;
// What a run is doing, for the window: names only, never a value or the command's output
export const keysEventRequestSchema = z.object({
  requestId: requestIdSchema,
  id: z.string().min(1).max(60),
  agent: keysAgentNameSchema,
  tool: keysPlain(z.string().max(40)),
  label: keysPlain(z.string().max(200)),
  state: z.enum(KEYS_RUN_STATES),
});
export type KeysEventRequest = z.infer<typeof keysEventRequestSchema>;

export const keysAskSchema = z.object({
  id: z.string(),
  agent: z.string(),
  purpose: z.string(),
  steps: z.array(z.string()),
  at: z.number(),
  until: z.number(),
});
export type KeysAsk = z.infer<typeof keysAskSchema>;
export const keysRunSchema = z.object({
  id: z.string(),
  agent: z.string(),
  tool: z.string(),
  label: z.string(),
  state: z.enum(KEYS_RUN_STATES),
  at: z.number(),
});
export type KeysRun = z.infer<typeof keysRunSchema>;
export const keysActivitySchema = z.object({
  at: z.number(),
  // 'vault': offboard's own log; 'keys': Ava Keys' (who asked, which tool)
  source: z.enum(['vault', 'keys']),
  agent: z.string().nullable(),
  action: z.string(),
  outcome: z.string(),
  what: z.string(),
  names: z.array(z.string()),
});
export type KeysActivity = z.infer<typeof keysActivitySchema>;
export const keysAgentSchema = z.object({
  name: z.string(),
  firstSeen: z.number(),
  lastSeen: z.number(),
  off: z.boolean(),
});
export type KeysAgent = z.infer<typeof keysAgentSchema>;
export const keysViewReplySchema = z.object({
  ok: z.literal(true),
  asks: z.array(keysAskSchema),
  runs: z.array(keysRunSchema),
  activity: z.array(keysActivitySchema),
  agents: z.array(keysAgentSchema),
  // Why the vault's own log could not be read, when it could not
  vaultMessage: z.string().nullable(),
});
export type KeysView = z.infer<typeof keysViewReplySchema>;
export const keysAnswerRequestSchema = z.object({
  requestId: requestIdSchema,
  id: z.string().min(1).max(60),
  answer: z.enum(['done', 'cant']),
});
export const keysAgentRequestSchema = z.object({
  requestId: requestIdSchema,
  name: keysAgentNameSchema,
  off: z.boolean(),
});

// ── The Agents screen in the desktop app (#38) ─────────────────────────────────────────────────────────────────────
// The extension owns the agents (its database); it sends Ava Brain a picture of them every few seconds, Ava Brain
// keeps the newest in memory for the window, and his clicks in the window wait in Ava Brain until the extension takes
// them. Nothing here is written to disk.

export const DESKTOP_AGENTS_MAX = 60;
// The window says "open your browser" when the picture is older than this
export const DESKTOP_AGENTS_FRESH_MS = 20_000;
const line = (max: number) => z.string().max(max);

export const DESKTOP_AGENT_STATES = ['draft', 'paused', 'running', 'waiting', 'idle'] as const;
export const desktopAgentSchema = z.object({
  id: line(100),
  name: line(60),
  avatar: line(8),
  state: z.enum(DESKTOP_AGENT_STATES),
  pausedReason: line(200).nullable(),
  // What it is for, in a line, and the areas Ava hands it work in
  charter: line(200).nullable(),
  owns: z.array(line(40)).max(6),
  workspace: line(80).nullable(),
  // A lead coordinates the others in its workspace
  lead: z.boolean(),
  instructions: line(4000),
  // When it wakes: the next scheduled time, or what wakes it
  nextRunAt: z.number().nullable(),
  wakesOn: line(200),
  lastRun: z.object({ at: z.number(), status: line(40), costUsd: z.number(), error: line(300).nullable() }).nullable(),
  // What waits on him: a step in a run, or a change to apply
  waiting: line(200).nullable(),
  changeWaiting: z.boolean(),
  // The words a draft was made from
  request: line(2000).nullable(),
  // When the draft (or change) was made: "Keep it" sends it back, so a draft Ava changed since is not kept unseen
  draftAt: z.number().nullable(),
  // Another agent already owns one of its areas (only checked for drafts and paused agents)
  clash: z.object({ area: line(40), ownerId: line(100), owner: line(60) }).nullable(),
  personality: z.object({ name: line(40), icon: line(8) }).nullable(),
  voice: line(200).nullable(),
  memory: z.object({ count: z.number().int().nonnegative(), recent: z.array(line(200)).max(5) }),
  publishes: z.array(line(64)).max(10),
  subscribes: z.array(line(64)).max(10),
  spentTodayUsd: z.number(),
});
export type DesktopAgent = z.infer<typeof desktopAgentSchema>;

export const desktopAgentsSnapshotSchema = z.object({
  agents: z.array(desktopAgentSchema).max(DESKTOP_AGENTS_MAX),
  // What every agent can read
  teamMemory: z.object({ count: z.number().int().nonnegative(), recent: z.array(line(200)).max(5) }),
});
export type DesktopAgentsSnapshot = z.infer<typeof desktopAgentsSnapshotSchema>;

export const DESKTOP_AGENT_COMMANDS = ['pause', 'resume', 'run', 'confirm', 'discard', 'drop_area', 'edit'] as const;
export const desktopAgentCommandRequestSchema = z.object({
  requestId: requestIdSchema,
  kind: z.enum(DESKTOP_AGENT_COMMANDS),
  agentId: line(100).min(1),
  // drop_area: the area to give up
  area: line(40).optional(),
  // confirm: the draft he saw (its draftAt)
  draftAt: z.number().optional(),
  // edit: the fields changed by hand (the extension checks the whole profile again)
  fields: z
    .object({ name: line(60).min(1), charter: line(200).nullable(), instructions: line(4000).min(1) })
    .partial()
    .strict()
    .optional(),
});
export type DesktopAgentCommandRequest = z.infer<typeof desktopAgentCommandRequestSchema>;
export const desktopAgentCommandSchema = desktopAgentCommandRequestSchema
  .omit({ requestId: true })
  .extend({ id: z.string().regex(/^ac_[A-Za-z0-9_-]{8,40}$/), at: z.number() });
export type DesktopAgentCommand = z.infer<typeof desktopAgentCommandSchema>;

export const desktopAgentResultSchema = z.object({
  id: z.string().min(1).max(60),
  ok: z.boolean(),
  message: line(300).nullable(),
});
export type DesktopAgentResult = z.infer<typeof desktopAgentResultSchema>;

export const desktopAgentsPushRequestSchema = z.object({ snapshot: desktopAgentsSnapshotSchema });
export const desktopAgentsPushReplySchema = z.object({
  ok: z.literal(true),
  commands: z.array(desktopAgentCommandSchema),
  // The window read the Agents screen lately: the extension sends often only then
  watched: z.boolean(),
});
export const desktopAgentsDoneRequestSchema = z.object({ results: z.array(desktopAgentResultSchema).max(50) });

export const desktopAgentsViewReplySchema = z.object({
  ok: z.literal(true),
  snapshot: desktopAgentsSnapshotSchema.nullable(),
  // When the extension last sent it (0: never since Ava Brain started)
  at: z.number(),
  // His clicks not yet taken, and how the last ones went
  pending: z.array(z.string()),
  results: z.array(desktopAgentResultSchema),
  // Agents whose schedules Ava Brain runs itself (D7c): they run with the browser closed, and Run now runs there
  brainHeld: z.array(z.string()).default([]),
});
export type DesktopAgentsView = z.infer<typeof desktopAgentsViewReplySchema>;
export const desktopAgentCommandReplySchema = z.object({ ok: z.literal(true), id: z.string() });

// ── Ava without the browser (docs/desktop-app.md §7, D7a) ──────────────────────────────────────────────────────────
// The model Ava Brain's own loop uses. Its key is never here: it goes to the Keychain on his click and stays there.
export const assistantModelSchema = z.object({
  // A label: openai, anthropic, openrouter, gemini, ollama, lmstudio, custom
  provider: z.string().trim().min(1).max(40),
  // Any OpenAI-compatible endpoint
  baseUrl: z.url().max(500),
  model: z.string().trim().min(1).max(200),
});
export type AssistantModel = z.infer<typeof assistantModelSchema>;

export const capabilityStatusSchema = z.object({
  id: z.string().max(40),
  label: z.string().max(80),
  connected: z.boolean(),
  detail: z.string().max(300),
});
export const modelStatusReplySchema = z.object({
  ok: z.literal(true),
  model: assistantModelSchema.nullable(),
  keySet: z.boolean(),
  // Marked kept, but the Keychain no longer has it: type it again (#349)
  keyMissing: z.boolean().optional(),
  ready: z.boolean(),
  capabilities: z.array(capabilityStatusSchema),
  // His Claude Code plan (docs/claude-code-model.md); absent from an older Ava Brain
  claudeCode: z.lazy(() => claudeCodeStatusSchema).optional(),
});
export type ModelStatusReply = z.infer<typeof modelStatusReplySchema>;

// His own Claude Code plan as a model (docs/claude-code-model.md): the official `claude` CLI he signed in to on this
// Mac, run with its tools off. For his personal use on his own Mac only; Ava never sees his Claude sign-in.
export const claudeCodeModelSchema = z.enum(['sonnet', 'opus']);
export type ClaudeCodeModelName = z.infer<typeof claudeCodeModelSchema>;
// A chat's own model when it is his Claude Code plan: `claude-code:sonnet`
export const CLAUDE_CODE_CHAT_PREFIX = 'claude-code:';
// The exact lines he may need to paste in Terminal, shown in Settings
export const CLAUDE_CODE_INSTALL_LINE = 'curl -fsSL https://claude.ai/install.sh | bash';
export const CLAUDE_CODE_SIGN_IN_LINE = 'claude auth login';
// ready: found and signed in to a plan; not-plan: signed in with an API key or a cloud account, not a plan
export const claudeCodeStateSchema = z.enum(['ready', 'signed-out', 'not-plan', 'not-installed']);
export type ClaudeCodeState = z.infer<typeof claudeCodeStateSchema>;
export const claudeCodeStatusSchema = z.object({
  state: claudeCodeStateSchema,
  version: z.string().max(40).nullable(),
  // The plan's name as the CLI says it (pro, max); never the account
  plan: z.string().max(40).nullable(),
  // On: Ava's chats answer with it unless a chat chose another model
  on: z.boolean(),
  model: claudeCodeModelSchema,
  // Its usage limit was reached: until when (ms) the other model answers in its place
  limitUntil: z.number().nullable(),
  // The model that answers while the plan is at its limit (Settings' model), by name; null when none is set
  fallback: z.string().max(200).nullable(),
});
export type ClaudeCodeStatus = z.infer<typeof claudeCodeStatusSchema>;
export const claudeCodeCheckRequestSchema = z.object({ fresh: z.boolean().optional() });
export const claudeCodeSetRequestSchema = z.object({
  requestId: requestIdSchema,
  // A model: use his plan for Ava's chats; null: stop using it
  use: claudeCodeModelSchema.nullable(),
});
export type ClaudeCodeSetRequest = z.infer<typeof claudeCodeSetRequestSchema>;
export const modelSetRequestSchema = z.object({
  requestId: requestIdSchema,
  // null: forget the model and its key
  model: assistantModelSchema.nullable(),
  // Empty or absent: keep the key set before
  key: z.string().max(500).optional(),
});
export type ModelSetRequest = z.infer<typeof modelSetRequestSchema>;

// The browser capability: tasks Ava Brain's loop hands to the paired extension, and its answers
export const CAPABILITY_ROUTES = {
  browserPull: '/v1/capabilities/browser/pull',
  browserDone: '/v1/capabilities/browser/done',
  // How a running task is going (docs/desktop-tasks-browser.md, part 1): its steps and page, for the app's live card
  browserProgress: '/v1/capabilities/browser/progress',
  // A larger picture of a watched task's page (docs/agent-ui/spec.md §3.5): apart from progress, so frames never
  // fill the progress log
  browserFrame: '/v1/capabilities/browser/frame',
  // What became of a request a task waited on (docs/agent-ui/spec.md §3.5): the extension owns it and says so
  browserRequestSettled: '/v1/capabilities/browser/request-settled',
} as const;
export const browserTaskSchema = z.object({
  id: z.string().regex(/^bt_[A-Za-z0-9_-]{8,40}$/),
  task: z.string().max(2000),
  conversation: z.string().max(100),
  at: z.number(),
});
export type BrowserTask = z.infer<typeof browserTaskSchema>;
export const browserPullReplySchema = z.object({
  ok: z.literal(true),
  tasks: z.array(browserTaskSchema),
  // Tasks Ava Brain stopped waiting for (timed out, or its turn was stopped): the browser stops their chats
  cancelled: z.array(browserTaskSchema.shape.id).max(100).default([]),
  // His clicks on a running task in the app: pause, go on, or bring its tab to the front in the browser
  commands: z
    .array(z.object({ id: browserTaskSchema.shape.id, command: z.enum(['pause', 'resume', 'show']) }))
    .max(100)
    .default([]),
  // Tasks whose card he is looking at now: the browser sends their picture about once a second for the next
  // BROWSER_WATCH_MS; an older Ava Brain sends none
  watched: z.array(browserTaskSchema.shape.id).max(10).default([]),
  // His clicks in the window on a request a task waits on: the extension settles it (the first answer wins there)
  answers: z
    .array(z.object({ id: browserTaskSchema.shape.id, requestId: z.string().min(1).max(100), approved: z.boolean() }))
    .max(20)
    .default([]),
});
// What the extension can do, said with each pull; an older extension says nothing
export const browserPullRequestSchema = z.object({ answers: z.boolean().optional() });
// A request a task waits on, as the extension's gate made it. Everything in it is what a page or the agent said
export const browserRequestSchema = z.object({
  id: z.string().min(1).max(100),
  mode: z.enum(['commit', 'needs_user']),
  kind: z.string().max(40),
  intent: z.string().max(300),
  target: z.string().max(200),
  site: z.string().max(200).nullable(),
  fields: z.array(z.object({ label: z.string().max(100), value: z.string().max(300) })).max(12),
  context: z.string().max(600),
  repeat: z.boolean(),
  // False where only the panel can answer (it asks him questions)
  answerable: z.boolean(),
});
export type BrowserRequest = z.infer<typeof browserRequestSchema>;
export const browserRequestSettledSchema = z.object({
  id: browserTaskSchema.shape.id,
  requestId: z.string().min(1).max(100),
  // 'elsewhere': answered in the extension's own panel; 'gone': it was no longer waiting
  outcome: z.enum(['approved', 'declined', 'gone', 'elsewhere']),
});
export type BrowserRequestSettled = z.infer<typeof browserRequestSettledSchema>;
export const BROWSER_WATCH_MS = 5000;
// A frame: a JPEG 960 px wide, 150 KB at most (as base64 text)
export const BROWSER_FRAME_MAX = 205_000;
const jpegDataUrl = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
export const browserFrameSchema = z.string().max(BROWSER_FRAME_MAX).regex(jpegDataUrl);
export const browserFrameRequestSchema = z.object({ id: browserTaskSchema.shape.id, frame: browserFrameSchema });
// watched: false tells the browser to stop sending for this task (he looked away, paused it, or it ended)
export const browserFrameReplySchema = z.object({ ok: z.literal(true), watched: z.boolean() });
export const BROWSER_ANSWER_MAX = 20_000;

// A running browser task as the app shows it. Everything here is what pages said: shown as text, never obeyed
export const BROWSER_STEPS_MAX = 8;
export const BROWSER_STEP_MAX = 240;
// A small JPEG of the page, as a data URL
export const BROWSER_THUMB_MAX = 120_000;
export const browserProgressSchema = z.object({
  // 'waiting': for his click in the browser's Ava panel
  status: z.enum(['running', 'paused', 'waiting', 'retrying']),
  activity: z.string().max(200),
  steps: z.array(z.string().max(BROWSER_STEP_MAX)).max(BROWSER_STEPS_MAX),
  page: z.object({ title: z.string().max(200), site: z.string().max(200) }).nullable(),
  thumb: z
    .string()
    .max(BROWSER_THUMB_MAX)
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)
    .nullable(),
});
export type BrowserProgress = z.infer<typeof browserProgressSchema>;
export const browserProgressRequestSchema = z.object({
  items: z.array(z.object({ id: browserTaskSchema.shape.id, progress: browserProgressSchema })).max(10),
});
export type BrowserProgressRequest = z.infer<typeof browserProgressRequestSchema>;

// The app's live card (part 1): the open conversation's browser tasks, and his clicks on them
export const DESKTOP_BROWSER_ROUTES = {
  live: '/desktop/v1/browser/live',
  command: '/desktop/v1/browser/command',
  // The window's heartbeat while a running task's card is on screen
  watch: '/desktop/v1/browser/watch',
} as const;
export const desktopBrowserLiveRequestSchema = z.object({
  conversation: z.string().min(1).max(100),
  // The frames the window already has, by task id (when each was taken): only a newer one is sent again
  have: z.record(z.string().max(60), z.number()).optional(),
});
export const desktopBrowserWatchRequestSchema = z.object({ id: browserTaskSchema.shape.id });
export const desktopBrowserWatchReplySchema = z.object({ ok: z.literal(true), found: z.boolean() });
export const desktopBrowserTaskSchema = z.object({
  id: browserTaskSchema.shape.id,
  task: z.string().max(2000),
  startedAt: z.number(),
  // Null until the browser took it and said how it goes
  progress: browserProgressSchema.nullable(),
  // The latest frame and when it came; `frame` is left out when the window already has that one
  frame: browserFrameSchema.nullable().optional(),
  frameAt: z.number().nullable().optional(),
});
// A task that ended, with its last picture (kept with the chat, deleted with it)
export const desktopBrowserEndedSchema = z.object({
  id: browserTaskSchema.shape.id,
  task: z.string().max(2000),
  startedAt: z.number(),
  endedAt: z.number(),
  outcome: z.enum(['finished', 'stopped']),
  site: z.string().max(200).nullable(),
  frame: browserFrameSchema.nullable(),
});
export type DesktopBrowserEnded = z.infer<typeof desktopBrowserEndedSchema>;
export type DesktopBrowserTask = z.infer<typeof desktopBrowserTaskSchema>;
export const desktopBrowserLiveReplySchema = z.object({
  ok: z.literal(true),
  connected: z.boolean(),
  // A task in this conversation found the browser away lately: the app offers to open it
  needed: z.boolean(),
  tasks: z.array(desktopBrowserTaskSchema).max(10),
  // An older Ava Brain sends none
  ended: z.array(desktopBrowserEndedSchema).max(10).optional(),
});
export type DesktopBrowserLiveReply = z.infer<typeof desktopBrowserLiveReplySchema>;
export const desktopBrowserCommandRequestSchema = z.object({
  id: browserTaskSchema.shape.id,
  command: z.enum(['stop', 'pause', 'resume', 'show']),
});
export type DesktopBrowserCommand = z.infer<typeof desktopBrowserCommandRequestSchema>['command'];
export const desktopBrowserCommandReplySchema = z.object({ ok: z.literal(true), found: z.boolean() });
export const browserDoneRequestSchema = z.object({
  id: browserTaskSchema.shape.id,
  ok: z.boolean(),
  answer: z.string().max(BROWSER_ANSWER_MAX),
  // Not the answer yet: the chat waits for his click in the Ava panel, and `answer` says what for
  waiting: z.boolean().optional(),
  // With `waiting`: the request itself, for its card in the chat (an older extension sends none)
  request: browserRequestSchema.optional(),
});
export type BrowserDoneRequest = z.infer<typeof browserDoneRequestSchema>;
// kept: false when no task waits under that id any more (it ended, or Ava Brain restarted)
export const browserDoneReplySchema = z.object({ ok: z.literal(true), kept: z.boolean() });

// ── Agents run from Ava Brain (docs/desktop-app.md §7, D7c) ────────────────────────────────────────────────────────
// The extension sends Ava Brain its created agents (it is still where they are made and changed); Ava Brain keeps them
// in ava.db and runs their schedules on its own clock, so they run with Chrome quit. It answers with the agents whose
// schedules it now holds; the extension leaves those schedules to it while it keeps answering.
export const BRAIN_AGENT_ROUTES = { sync: '/v1/agents/sync' } as const;
export const BRAIN_AGENTS_MAX = 60;
// The extension runs a schedule itself again when Ava Brain has not answered a sync in this long
export const BRAIN_AGENTS_HOLD_MS = 3 * 60_000;
export const brainAgentScheduleSchema = z.object({
  cron: z.string().min(1).max(100),
  timezone: z.string().max(64).optional(),
});
export const brainAgentSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(60),
  avatar: z.string().max(8),
  instructions: z.string().max(8000),
  charter: z.string().max(200).nullable(),
  enabled: z.boolean(),
  schedules: z.array(brainAgentScheduleSchema).max(10),
  maxStepsPerRun: z.number().int().min(1).max(100),
  runsPerDay: z.number().int().min(0).max(500),
  updatedAt: z.number(),
});
export type BrainAgent = z.infer<typeof brainAgentSchema>;
export const brainAgentsSyncRequestSchema = z.object({ agents: z.array(brainAgentSchema).max(BRAIN_AGENTS_MAX) });
export const brainAgentsSyncReplySchema = z.object({
  ok: z.literal(true),
  // The agents whose schedules Ava Brain runs now (none while it has no model)
  held: z.array(z.string()),
  // Schedule times Ava Brain ran lately: the extension never runs those again
  ran: z
    .array(z.object({ agentId: z.string(), dueAt: z.number() }))
    .max(200)
    .default([]),
});
export type BrainAgentsSyncReply = z.infer<typeof brainAgentsSyncReplySchema>;

// ── His data in Ava Brain (docs/desktop-app.md §7.9, D7d) ──────────────────────────────────────────────────────────
// On his click in the extension, its knowledge, people, tasks and Inbox are copied into ava.db, in parts, so Ava
// answers about them with Chrome quit. Parts wait aside; the last part of a kind swaps them in for what the earlier
// import brought, so an import that stops half way leaves the earlier one as it was.
export const BRAIN_DATA_ROUTES = { import: '/v1/data/import' } as const;
export const BRAIN_DATA_KINDS = ['knowledge', 'people', 'tasks', 'inbox'] as const;
export type BrainDataKind = (typeof BRAIN_DATA_KINDS)[number];
// Items in one part, and in all of one kind; a part is also kept under BRAIN_DATA_PART_BYTES of JSON
export const BRAIN_DATA_PART_MAX = 200;
export const BRAIN_DATA_PART_BYTES = 3_000_000;
export const BRAIN_DATA_KIND_MAX = 5000;
export const BRAIN_DATA_TEXT_MAX = 12_000;
export const brainDataItemSchema = z.object({
  id: z.string().min(1).max(200),
  // A note's or task's title, a person's name, an Inbox item's line
  title: z.string().max(300),
  // The body: a note's text, what is known of a person, a task's notes, an Inbox item's detail
  text: z.string().max(BRAIN_DATA_TEXT_MAX),
  // Short facts shown with it: a task's status and due date, a person's role, where a note came from
  facts: z.record(z.string().max(40), z.string().max(300)).default({}),
  // Other names or handles to find it by (a person's emails, numbers, nicknames)
  aliases: z.array(z.string().max(200)).max(30).default([]),
  updatedAt: z.number(),
  // The workspaces it belongs to (#429): none is General. A person may be in several; a task or a note in one at most.
  // Left out by an older extension, which reads as General
  workspaceIds: z.array(z.string().min(1).max(80)).max(20).optional(),
});
export type BrainDataItem = z.infer<typeof brainDataItemSchema>;
export const brainDataImportRequestSchema = z.object({
  kind: z.enum(BRAIN_DATA_KINDS),
  // One per kind per click: a part of another import is refused, and a last part sent again changes nothing
  importId: z.string().min(8).max(64),
  first: z.boolean(),
  last: z.boolean(),
  items: z.array(brainDataItemSchema).max(BRAIN_DATA_PART_MAX),
});
export type BrainDataImportRequest = z.infer<typeof brainDataImportRequestSchema>;
export const brainDataImportReplySchema = z.object({
  ok: z.literal(true),
  // How many of this kind Ava Brain now has
  count: z.number().int(),
});

// ── Models in the Ava app (docs/desktop-port.md §3, models) ─────────────────────────────────────────────────────────
// The extension keeps its providers, models, roles and usage; on its paired tick it sends Ava Brain a picture of them
// (never a key: only whether one is saved) and takes the changes he made in the app's Models view. Ava's model on this
// Mac (D7a) and the extension's Smart role stay in step: a change on either side is copied to the other, the later
// one winning. A key reaches Ava Brain's Keychain only from his click in the app.
// key: the browser sends one provider's key, only for a change he queued in the app (kind 'useKey')
export const MODELS_ROUTES = { push: '/v1/models/push', key: '/v1/models/key' } as const;
export const DESKTOP_MODELS_ROUTES = {
  read: '/desktop/v1/models',
  role: '/desktop/v1/models/role',
  setting: '/desktop/v1/models/setting',
  use: '/desktop/v1/models/use',
  check: '/desktop/v1/models/check',
} as const;
// Voice in the app (docs/desktop-voice.md, V2): the local speech models Ava Brain keeps, fetched only on his click
// after the app showed their size, and his recorded words written down by them on this Mac
export const DESKTOP_VOICE_ROUTES = {
  models: '/desktop/v1/voice/models',
  download: '/desktop/v1/voice/download',
  remove: '/desktop/v1/voice/remove',
  transcribe: '/desktop/v1/voice/transcribe',
  speak: '/desktop/v1/voice/speak',
  speakCancel: '/desktop/v1/voice/speak/cancel',
  turn: '/desktop/v1/voice/turn',
  liveToken: '/desktop/v1/voice/live-token',
} as const;
export const LISTEN_MODEL_IDS = ['moonshine-base', 'whisper-base'] as const;
export const listenModelIdSchema = z.enum(LISTEN_MODEL_IDS);
export type ListenModelId = (typeof LISTEN_MODEL_IDS)[number];
// Every model the app may keep: the listening ones, Ava's natural voice (Kokoro, docs/desktop-voice.md, V4), and the
// end-of-turn model that hears whether he finished (Smart Turn, V6)
export const VOICE_MODEL_IDS = [...LISTEN_MODEL_IDS, 'kokoro', 'smart-turn'] as const;
export const voiceModelIdSchema = z.enum(VOICE_MODEL_IDS);
export type VoiceModelId = (typeof VOICE_MODEL_IDS)[number];
// Kokoro's voices the app carries (American and British, each a woman and a man); af_heart is the default
export const KOKORO_VOICES = ['af_heart', 'am_michael', 'bf_emma', 'bm_george'] as const;
export const kokoroVoiceSchema = z.enum(KOKORO_VOICES);
export type KokoroVoice = (typeof KOKORO_VOICES)[number];
export const DEFAULT_KOKORO_VOICE: KokoroVoice = 'af_heart';
// One chunk of an answer (the app sends a sentence at a time)
export const SPEAK_TEXT_MAX = 2000;
export const desktopSpeakRequestSchema = z.object({
  text: z.string().min(1).max(SPEAK_TEXT_MAX),
  voice: kokoroVoiceSchema,
  speed: z.number().min(0.5).max(2),
});
// He stopped her (or a new answer began): sentences asked for before `before` (ms since 1970, this Mac's clock) and
// not yet made are dropped, so the next answer does not wait behind them
export const desktopSpeakCancelRequestSchema = z.object({ before: z.number().int().min(0) });
// A WAV file (16-bit, 24 kHz, mono), base64: 2000 characters are well under a minute of speech
export const desktopSpeakReplySchema = z.object({ ok: z.literal(true), audio: z.string().max(8_000_000) });
// The last 8 seconds of what he said, 16 kHz float32 base64 (512 KB raw); the answer: how sure it is he finished
export const TURN_AUDIO_BASE64_MAX = 700_000;
export const desktopTurnRequestSchema = z.object({ audio: z.string().max(TURN_AUDIO_BASE64_MAX) });
export const desktopTurnReplySchema = z.object({ ok: z.literal(true), complete: z.number().min(0).max(1) });

// Live voice (V7): Ava Brain mints a one-use Gemini Live token with his Gemini key, so the key never leaves it; the
// app's main process opens the Live socket with the token
export const LIVE_MODEL_NAME = /^[a-z0-9][a-z0-9.-]{1,80}$/;
export const desktopLiveTokenRequestSchema = z.object({ model: z.string().regex(LIVE_MODEL_NAME) });
export const desktopLiveTokenReplySchema = z.object({
  ok: z.literal(true),
  token: z.string().startsWith('auth_tokens/').max(500),
  endpoint: z.string().startsWith('wss://generativelanguage.googleapis.com/').max(300),
  expiresAt: z.number(),
});

// English is Moonshine (smaller, faster); his other languages are Whisper
export const listenModelFor = (language: string): ListenModelId =>
  language.toLowerCase().startsWith('en') ? 'moonshine-base' : 'whisper-base';
export const listenModelStatusSchema = z.object({
  id: voiceModelIdSchema,
  bytes: z.number().int().min(0),
  installed: z.boolean(),
  downloading: z.object({ done: z.number().min(0), total: z.number().min(0) }).nullable(),
  error: z.string().max(300).nullable(),
});
export type ListenModelStatusWire = z.infer<typeof listenModelStatusSchema>;
export const desktopVoiceModelsReplySchema = z.object({
  ok: z.literal(true),
  models: z.array(listenModelStatusSchema),
});
// confirmed: he saw the size and clicked; nothing is fetched without it
export const desktopVoiceDownloadRequestSchema = z.object({ id: voiceModelIdSchema, confirmed: z.literal(true) });
export const desktopVoiceRemoveRequestSchema = z.object({ id: voiceModelIdSchema });
// 16 kHz mono, little-endian 32-bit floats, base64: a minute is 3.84 MB raw, 5.12 MB as base64
export const VOICE_AUDIO_BASE64_MAX = 5_200_000;
export const desktopTranscribeRequestSchema = z.object({
  id: listenModelIdSchema,
  language: z.string().min(2).max(20),
  audio: z.string().max(VOICE_AUDIO_BASE64_MAX),
});
export const desktopTranscribeReplySchema = z.object({ ok: z.literal(true), text: z.string().max(10_000) });
export const MIRROR_ROLES = [
  'fast',
  'smart',
  'vision',
  'local',
  'embed',
  'transcribe',
  'realtime',
  'tts',
  'search',
  'image',
] as const;
export type MirrorRole = (typeof MIRROR_ROLES)[number];
export const MIRROR_PROVIDERS_MAX = 40;
export const MIRROR_MODELS_MAX = 400;
export const MIRROR_CHANGES_MAX = 50;
const shortText = z.string().max(200);
export const mirrorHealthSchema = z.object({
  status: z.enum(['ok', 'error', 'unknown']),
  checkedAt: z.number().nullable(),
  models: z.number().int().min(0),
  // A plain sentence, never a key or a response body
  error: z.string().max(300).nullable(),
});
export const mirrorProviderSchema = z.object({
  id: z.string().min(1).max(100),
  name: shortText,
  type: z.string().max(40),
  baseUrl: z.string().max(500).nullable(),
  local: z.boolean(),
  hasKey: z.boolean(),
  keyOptional: z.boolean(),
  health: mirrorHealthSchema.nullable(),
});
export type MirrorProvider = z.infer<typeof mirrorProviderSchema>;
export const mirrorModelSchema = z.object({
  providerId: z.string().min(1).max(100),
  model: shortText,
  label: shortText,
  local: z.boolean(),
  // Tags from the extension's capabilities (chat, image, embedding, live…)
  tags: z.array(z.string().max(30)).max(20),
  inputUsdPerM: z.number().nullable(),
  outputUsdPerM: z.number().nullable(),
});
export type MirrorModel = z.infer<typeof mirrorModelSchema>;
export const mirrorTargetSchema = z.object({ providerId: z.string().min(1).max(100), model: shortText.min(1) });
export type MirrorTarget = z.infer<typeof mirrorTargetSchema>;
export const mirrorRoleSchema = z.object({
  role: z.enum(MIRROR_ROLES),
  // His own choice; null: Automatic
  own: mirrorTargetSchema.nullable(),
  // What the role uses now (null: nothing can do it yet)
  using: mirrorTargetSchema.nullable(),
  standIn: z.boolean(),
  // Models that are on and can do this work, "<providerId>:<model>"
  options: z.array(z.string().max(300)).max(MIRROR_MODELS_MAX),
});
export type MirrorRoleState = z.infer<typeof mirrorRoleSchema>;
export const mirrorUsageRowSchema = z.object({
  key: z.string().max(300),
  costUsd: z.number(),
  tokens: z.number(),
  calls: z.number(),
});
export type MirrorUsageRow = z.infer<typeof mirrorUsageRowSchema>;
export const modelsMirrorSchema = z.object({
  providers: z.array(mirrorProviderSchema).max(MIRROR_PROVIDERS_MAX),
  // The models that are on
  models: z.array(mirrorModelSchema).max(MIRROR_MODELS_MAX),
  roles: z.array(mirrorRoleSchema).max(MIRROR_ROLES.length),
  light: z.object({ preferLocalLight: z.boolean(), fallbackLocal: z.boolean() }),
  spend: z.object({
    today: mirrorUsageRowSchema,
    dailyCostCapUsd: z.number().nullable(),
    unpricedDailyTokenCap: z.number(),
  }),
  // The last 30 days, by day and by model
  usage: z.object({
    days: z.array(mirrorUsageRowSchema).max(31),
    models: z.array(mirrorUsageRowSchema).max(30),
  }),
  updatedAt: z.number(),
});
export type ModelsMirror = z.infer<typeof modelsMirrorSchema>;
// What he changed in the app, for the extension to make
export const MIRROR_SETTINGS = ['preferLocalLight', 'fallbackLocal'] as const;
export const modelsChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('role'), role: z.enum(MIRROR_ROLES), target: mirrorTargetSchema.nullable() }),
  z.object({ kind: z.literal('setting'), key: z.enum(MIRROR_SETTINGS), value: z.boolean() }),
  // His click in the app: Ava's model here becomes this browser model, with the key the browser keeps for its provider
  z.object({ kind: z.literal('useKey'), providerId: z.string().min(1).max(100), model: shortText.min(1) }),
]);
export type ModelsChange = z.infer<typeof modelsChangeSchema>;
export const queuedModelsChangeSchema = z.object({
  id: z.string().min(1).max(64),
  at: z.number(),
  change: modelsChangeSchema,
});
export type QueuedModelsChange = z.infer<typeof queuedModelsChangeSchema>;
// Ava's model on this Mac, with when it was last set (null: never)
export const brainModelStateSchema = z.object({
  model: assistantModelSchema.nullable(),
  setAt: z.number().nullable(),
  // The browser's provider he chose it from in the app (null: set otherwise), so Smart follows to that one
  providerId: z.string().max(100).nullable().default(null),
});
export type BrainModelState = z.infer<typeof brainModelStateSchema>;
export const modelsPushRequestSchema = z.object({
  // null: nothing changed since the last picture
  mirror: modelsMirrorSchema.nullable(),
  // Changes from the app the extension has made
  ack: z.array(z.string().max(64)).max(MIRROR_CHANGES_MAX).default([]),
  // The extension's own Smart choice changed: Ava Brain takes it unless its model changed after `seenSetAt`
  choice: z.object({ model: assistantModelSchema, seenSetAt: z.number().nullable() }).optional(),
});
export type ModelsPushRequest = z.infer<typeof modelsPushRequestSchema>;
export const modelsPushReplySchema = z.object({
  ok: z.literal(true),
  changes: z.array(queuedModelsChangeSchema).max(MIRROR_CHANGES_MAX),
  brain: brainModelStateSchema,
  // Whether `choice` was taken
  tookChoice: z.boolean(),
});
export type ModelsPushReply = z.infer<typeof modelsPushReplySchema>;
// The browser's answer to a 'useKey' change: the provider's key, or why it has none
export const modelsKeyRequestSchema = z.object({
  changeId: z.string().min(1).max(64),
  key: z.string().min(1).max(4000).optional(),
  problem: z.string().max(200).optional(),
});
export type ModelsKeyRequest = z.infer<typeof modelsKeyRequestSchema>;
export const modelsKeyReplySchema = z.object({ ok: z.literal(true) });
export const desktopModelsReplySchema = z.object({
  ok: z.literal(true),
  mirror: modelsMirrorSchema.nullable(),
  // When the extension last sent one (null: never)
  receivedAt: z.number().nullable(),
  pending: z.array(queuedModelsChangeSchema),
  brain: brainModelStateSchema.extend({ keySet: z.boolean(), ready: z.boolean() }),
  // What came of his last "use the key from Chrome" (null: nothing yet)
  keyNote: z
    .object({ at: z.number(), ok: z.boolean(), text: z.string().max(300) })
    .nullable()
    .default(null),
});
export type DesktopModelsReply = z.infer<typeof desktopModelsReplySchema>;
export const desktopModelsUseRequestSchema = z.object({
  providerId: z.string().min(1).max(100),
  model: shortText.min(1),
  // Typed by him for this provider; absent: keep the one Ava Brain has for the same address
  key: z.string().max(500).optional(),
  // Take the key the browser keeps for this provider instead: it comes on the browser's next round
  fromBrowser: z.boolean().optional(),
});
export const desktopModelsCheckReplySchema = z.object({
  ok: z.literal(true),
  answering: z.boolean(),
  models: z.number().int().min(0),
  message: z.string().max(300),
  // The model names the provider lists for this key, so the app can offer them (no other part of its answer)
  ids: z.array(z.string().max(200)).max(500).optional(),
});
export type DesktopModelsCheckReply = z.infer<typeof desktopModelsCheckReplySchema>;

/**
 * The OpenAI-compatible address Ava Brain's loop reaches a provider of the extension at, or null when it cannot
 * (Azure). `provider` is the label Ava's model keeps (the window's presets use the same names).
 */
export function brainAddressFor(type: string, baseUrl: string | null): { provider: string; baseUrl: string } | null {
  const own = baseUrl?.trim().replace(/\/+$/, '') || null;
  switch (type) {
    case 'openai':
      return { provider: 'openai', baseUrl: own ?? 'https://api.openai.com/v1' };
    case 'anthropic':
      return { provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' };
    case 'gemini':
      return { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' };
    case 'openrouter':
      return { provider: 'openrouter', baseUrl: own ?? 'https://openrouter.ai/api/v1' };
    case 'deepseek':
      return { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1' };
    case 'grok':
      return { provider: 'grok', baseUrl: 'https://api.x.ai/v1' };
    case 'nvidia':
      return { provider: 'nvidia', baseUrl: own ?? 'https://integrate.api.nvidia.com/v1' };
    case 'ollama':
      return { provider: 'ollama', baseUrl: withV1(own ?? 'http://127.0.0.1:11434') };
    case 'lmstudio':
      return { provider: 'lmstudio', baseUrl: withV1(own ?? 'http://127.0.0.1:1234') };
    case 'custom_openai':
      return own ? { provider: 'custom', baseUrl: own } : null;
    default:
      return null;
  }
}
const withV1 = (url: string) => (/\/v1$/.test(url) ? url : `${url}/v1`);

// ── His data kept current, both ways (docs/desktop-port.md §3, stage "work") ───────────────────────────────────────
// After his first import, the paired extension sends what changed on its tick (by updatedAt) and, when the set of ids
// changed, every id it has, so a deletion reaches Ava Brain too. His edits in the Ava window (a task's status, an
// Inbox item read or done) wait in Ava Brain until the extension takes them and applies them through its own stores;
// the change then comes back on the next tick. Ava Brain never changes an imported item on its own.
export const BRAIN_DATA_SYNC_ROUTES = {
  changes: '/v1/data/changes',
  edits: '/v1/data/edits',
  own: '/v1/data/own-knowledge',
} as const;
export const brainDataChangesRequestSchema = z.object({
  kind: z.enum(BRAIN_DATA_KINDS),
  items: z.array(brainDataItemSchema).max(BRAIN_DATA_PART_MAX),
  // Every id of this kind the extension has (its newest BRAIN_DATA_KIND_MAX): an imported item not listed is gone.
  // null: the ids did not change since the last time they were sent.
  keep: z.array(z.string().min(1).max(200)).max(BRAIN_DATA_KIND_MAX).nullable(),
});
export type BrainDataChangesRequest = z.infer<typeof brainDataChangesRequestSchema>;
export const brainDataChangesReplySchema = z.object({ ok: z.literal(true), count: z.number().int() });

// What he can change in the window on an imported item: the same choices as the extension's pages
export const BRAIN_TASK_EDIT_STATUSES = ['open', 'done', 'dropped'] as const;
export const BRAIN_INBOX_EDIT_STATUSES = ['unread', 'read', 'done'] as const;
const brainEditId = z.string().min(1).max(64);
const brainEditItemId = z.string().min(1).max(200);
export const brainDataEditSchema = z.discriminatedUnion('kind', [
  z.object({
    id: brainEditId,
    kind: z.literal('tasks'),
    itemId: brainEditItemId,
    status: z.enum(BRAIN_TASK_EDIT_STATUSES),
    at: z.number(),
  }),
  z.object({
    id: brainEditId,
    kind: z.literal('inbox'),
    itemId: brainEditItemId,
    status: z.enum(BRAIN_INBOX_EDIT_STATUSES),
    at: z.number(),
  }),
]);
export type BrainDataEdit = z.infer<typeof brainDataEditSchema>;
export const BRAIN_DATA_EDITS_MAX = 50;
export const brainDataEditsRequestSchema = z.object({
  // The edits taken last time: applied, or refused (the item is gone), so Ava Brain puts its copy back
  done: z.array(z.object({ id: brainEditId, applied: z.boolean() })).max(BRAIN_DATA_EDITS_MAX),
});
export type BrainDataEditsRequest = z.infer<typeof brainDataEditsRequestSchema>;
export const brainDataEditsReplySchema = z.object({
  ok: z.literal(true),
  // Whether he ever imported: before his first click nothing is sent
  imported: z.boolean(),
  edits: z.array(brainDataEditSchema).max(BRAIN_DATA_EDITS_MAX),
});
export type BrainDataEditsReply = z.infer<typeof brainDataEditsReplySchema>;

// The files and links he added in the Ava app (docs/desktop-knowledge-memory.md, piece 3), for the extension's own
// knowledge base: the list of them, and the words of the few asked for. The extension keeps them as documents with
// sourceId `brain:<key>`, never sends those back, and drops one Ava Brain no longer lists.
export const BRAIN_OWN_KNOWLEDGE_MAX = 1000;
export const BRAIN_OWN_KNOWLEDGE_TEXT_MAX = 10;
export const BRAIN_OWN_DOC_CHARS = 200_000;
export const brainOwnKnowledgeRequestSchema = z.object({
  // Whose words to send, from the list
  keys: z.array(z.string().min(1).max(300)).max(BRAIN_OWN_KNOWLEDGE_TEXT_MAX),
});
export const brainOwnDocSchema = z.object({
  key: z.string().min(1).max(300),
  title: z.string().max(500),
  // Changes when the file or page was read again
  version: z.string().max(100),
  from: z.enum(['file', 'link']),
  // The page, or the file's path on the Mac
  where: z.string().max(2000),
});
export type BrainOwnDoc = z.infer<typeof brainOwnDocSchema>;
export const brainOwnKnowledgeReplySchema = z.object({
  ok: z.literal(true),
  docs: z.array(brainOwnDocSchema).max(BRAIN_OWN_KNOWLEDGE_MAX),
  // False: there are more than the list holds, so nothing missing from it may be dropped
  complete: z.boolean(),
  texts: z
    .array(z.object({ key: z.string().min(1).max(300), text: z.string().max(BRAIN_OWN_DOC_CHARS) }))
    .max(BRAIN_OWN_KNOWLEDGE_TEXT_MAX),
});
export type BrainOwnKnowledgeReply = z.infer<typeof brainOwnKnowledgeReplySchema>;

// ── Inbox, Tasks and People in the Ava window (docs/desktop-port.md §3, stage "work") ──────────────────────────────
export const DESKTOP_WORK_ROUTES = {
  inboxList: '/desktop/v1/inbox/list',
  inboxSet: '/desktop/v1/inbox/set',
  // Every unread item read at once (#352)
  inboxReadAll: '/desktop/v1/inbox/read-all',
  tasksList: '/desktop/v1/tasks/list',
  tasksSet: '/desktop/v1/tasks/set',
  peopleList: '/desktop/v1/people/list',
  // One person, task, note or meeting into another workspace, or back to General (#429)
  move: '/desktop/v1/work/move',
} as const;
// Which workspace a list shows (#429): left out, all of them; null, General (what is in none); an id, that workspace
export const workspaceFilterSchema = z.string().min(1).max(80).nullable().optional();
export const WORK_MOVE_KINDS = ['people', 'tasks', 'knowledge', 'meetings'] as const;
export const desktopWorkMoveRequestSchema = z.object({
  kind: z.enum(WORK_MOVE_KINDS),
  id: z.string().min(1).max(200),
  // null: General
  to: z.string().min(1).max(80).nullable(),
});
export type DesktopWorkMoveRequest = z.infer<typeof desktopWorkMoveRequestSchema>;
export const desktopWorkMoveReplySchema = z.object({
  ok: z.literal(true),
  workspaceIds: z.array(z.string()),
  // The browser was asked to make the same move (a task, a note or a meeting into a workspace)
  handedOver: z.boolean(),
});
// When the extension's copy last reached Ava Brain, and whether it keeps it current
const desktopWorkFreshness = {
  importedAt: z.number().nullable(),
  live: z.boolean(),
};
export const desktopInboxItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  kind: z.string(),
  from: z.string(),
  status: z.string(),
  priority: z.string(),
  date: z.string().nullable(),
  updatedAt: z.number(),
  // His edit waits for the browser to take it
  pending: z.boolean(),
  // A request of Ava's that is answered in this chat (#434)
  chatId: z.string().optional(),
  // A page of the app that fixes it, e.g. 'connections' for a connection that stopped working (#12)
  place: z.string().max(40).optional(),
});
export type DesktopInboxItem = z.infer<typeof desktopInboxItemSchema>;
export const desktopInboxViewReplySchema = z.object({
  ok: z.literal(true),
  ...desktopWorkFreshness,
  items: z.array(desktopInboxItemSchema).max(BRAIN_DATA_KIND_MAX),
  unread: z.number().int(),
  approvals: z.number().int(),
});
export type DesktopInboxViewReply = z.infer<typeof desktopInboxViewReplySchema>;
export const desktopInboxReadAllReplySchema = z.object({ ok: z.literal(true), marked: z.number().int() });
export const desktopInboxSetRequestSchema = z.object({
  id: z.string().min(1).max(200),
  status: z.enum(BRAIN_INBOX_EDIT_STATUSES),
});
export const desktopTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.string(),
  status: z.enum(BRAIN_TASK_EDIT_STATUSES),
  // One of Ava's own, kept in Ava Brain, being worked on
  doing: z.boolean(),
  due: z.string().nullable(),
  owner: z.string().nullable(),
  doneOn: z.string().nullable(),
  // Dropped because its due day passed long ago and nobody touched it (#460)
  expired: z.boolean().optional(),
  from: z.string().nullable(),
  // 'import': on his board in the browser; 'ava': Ava's own, in Ava Brain
  source: z.enum(['import', 'ava']),
  updatedAt: z.number(),
  pending: z.boolean(),
  // Where it belongs (#429): none is General
  workspaceIds: z.array(z.string()).optional(),
});
export type DesktopTask = z.infer<typeof desktopTaskSchema>;
export const desktopTasksRequestSchema = z.object({ workspace: workspaceFilterSchema });
export const desktopTasksReplySchema = z.object({
  ok: z.literal(true),
  ...desktopWorkFreshness,
  tasks: z.array(desktopTaskSchema).max(BRAIN_DATA_KIND_MAX * 2),
});
export type DesktopTasksReply = z.infer<typeof desktopTasksReplySchema>;
export const desktopTaskSetRequestSchema = z.object({
  id: z.string().min(1).max(200),
  status: z.enum(BRAIN_TASK_EDIT_STATUSES),
});
export const desktopPersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  about: z.string(),
  contacts: z.array(z.string()),
  aliases: z.array(z.string()),
  lastSeen: z.string().nullable(),
  updatedAt: z.number(),
  // The workspaces they are in (#429): none is General
  workspaceIds: z.array(z.string()).optional(),
});
export type DesktopPerson = z.infer<typeof desktopPersonSchema>;
export const desktopPeopleRequestSchema = z.object({
  query: z.string().max(200).default(''),
  workspace: workspaceFilterSchema,
});
export const desktopPeopleReplySchema = z.object({
  ok: z.literal(true),
  ...desktopWorkFreshness,
  people: z.array(desktopPersonSchema).max(BRAIN_DATA_KIND_MAX),
  total: z.number().int(),
});
export type DesktopPeopleReply = z.infer<typeof desktopPeopleReplySchema>;

// ── Knowledge and memory in the Ava window (docs/desktop-port.md §3, stage "knowledge") ────────────────────────────
// His knowledge base as Ava Brain's copy has it (kept current by the "work" stage), and the notes Ava keeps.
export const DESKTOP_KNOWLEDGE_ROUTES = {
  list: '/desktop/v1/knowledge/list',
  item: '/desktop/v1/knowledge/item',
  memory: '/desktop/v1/knowledge/memory',
  forget: '/desktop/v1/knowledge/forget',
  save: '/desktop/v1/knowledge/memory/save',
  learn: '/desktop/v1/knowledge/memory/learn',
  sources: '/desktop/v1/knowledge/sources',
  addSource: '/desktop/v1/knowledge/sources/add',
  removeSource: '/desktop/v1/knowledge/sources/remove',
  rereadSource: '/desktop/v1/knowledge/sources/reread',
} as const;
// What he added to his knowledge in the app (docs/desktop-knowledge-memory.md): a file, a folder (watched) or a link
export const knowledgeSourceViewSchema = z.object({
  id: z.string(),
  kind: z.enum(['file', 'folder', 'link']),
  // The real path, or the address
  target: z.string(),
  // ~/Documents/Ava: always there, cannot be removed
  builtin: z.boolean(),
  state: z.enum(['reading', 'kept', 'failed', 'missing']),
  // Why it failed, or what was left out ("2 files could not be read")
  detail: z.string(),
  files: z.number().int(),
  items: z.number().int(),
  addedAt: z.number(),
  readAt: z.number().nullable(),
});
export type KnowledgeSourceView = z.infer<typeof knowledgeSourceViewSchema>;
export const knowledgeSourcesReplySchema = z.object({
  ok: z.literal(true),
  sources: z.array(knowledgeSourceViewSchema),
});
export const knowledgeAddSourceRequestSchema = z.object({
  kind: z.enum(['file', 'folder', 'link']),
  target: z.string().trim().min(1).max(2000),
  // His click on "Add anyway" for a protected place (Ava's own code, a repository's history): this one request only
  allowProtected: z.boolean().optional(),
});
/** The words a refusal of a protected place ends with: the window then offers "Add anyway" for that one place. */
export const PROTECTED_PLACE_NOTE = 'Only you can allow it, for this one request.';
export const knowledgeSourceRequestSchema = z.object({ id: z.string().min(1).max(120) });
export const desktopKnowledgeListRequestSchema = z.object({
  query: z.string().max(200).default(''),
  // A kind of item: 'note', 'meeting', 'thread', 'page'…; none: all
  from: z.string().max(40).optional(),
  workspace: workspaceFilterSchema,
});
export const desktopKnowledgeEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  from: z.string().nullable(),
  url: z.string().nullable(),
  // A file he added in the app: where it is on his Mac
  path: z.string().nullable().default(null),
  date: z.string().nullable(),
  snippet: z.string(),
  updatedAt: z.number(),
  workspaceIds: z.array(z.string()).optional(),
});
export type DesktopKnowledgeEntry = z.infer<typeof desktopKnowledgeEntrySchema>;
export const desktopKnowledgeListReplySchema = z.object({
  ok: z.literal(true),
  importedAt: z.number().nullable(),
  live: z.boolean(),
  // Every item, and how many of each kind, whatever the search
  total: z.number().int(),
  counts: z.record(z.string(), z.number().int()),
  // How many the search or kind found; at most a few hundred are listed
  matched: z.number().int(),
  items: z.array(desktopKnowledgeEntrySchema),
});
export type DesktopKnowledgeListReply = z.infer<typeof desktopKnowledgeListReplySchema>;
export const desktopKnowledgeItemRequestSchema = z.object({ id: z.string().min(1).max(200) });
export const desktopKnowledgeItemReplySchema = z.object({
  ok: z.literal(true),
  item: desktopKnowledgeEntrySchema.extend({ text: z.string() }),
});
export type DesktopKnowledgeItem = z.infer<typeof desktopKnowledgeItemReplySchema>['item'];
// What Ava remembers (docs/desktop-knowledge-memory.md): his facts from the shared `about-you` record, and notes kept
// before the extension sent it (`note-<n>` ids). A proposed one waits for his OK and is not used until then.
export const MEMORY_CATEGORIES = ['name', 'role', 'company', 'person', 'preference', 'goal', 'other'] as const;
export const desktopMemoryNoteSchema = z.object({
  id: z.string(),
  text: z.string(),
  category: z.enum(MEMORY_CATEGORIES).nullable(),
  workspaceId: z.string().nullable(),
  status: z.enum(['active', 'proposed']),
  at: z.number(),
});
export type DesktopMemoryNote = z.infer<typeof desktopMemoryNoteSchema>;
export const desktopMemoryReplySchema = z.object({
  ok: z.literal(true),
  // The extension sent its memory once: facts are shared with it
  shared: z.boolean(),
  notes: z.array(desktopMemoryNoteSchema),
  // To label a fact and move it: his workspaces as the extension last sent them
  workspaces: z.array(z.object({ id: z.string(), name: z.string() })),
  // Ava suggests facts from his quiet app chats (they wait for his OK); an older Ava Brain leaves it out
  learn: z.boolean().optional(),
});
export const desktopMemoryLearnRequestSchema = z.object({ on: z.boolean() });
export type DesktopMemoryReply = z.infer<typeof desktopMemoryReplySchema>;
export const desktopKnowledgeForgetRequestSchema = z.object({ id: z.string().min(1).max(120) });
// Add (no id) or change one: words, category, workspace (null: everywhere), or his OK on a proposed one
export const desktopMemorySaveRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  text: z.string().trim().min(1).max(280).optional(),
  category: z.enum(MEMORY_CATEGORIES).optional(),
  workspaceId: z.string().max(120).nullable().optional(),
  keep: z.literal(true).optional(),
});

// ── Settings, one set for the extension and the app (docs/desktop-port.md §1, stage "settings") ──────────────────────
// The extension's chrome.storage records on this list are mirrored in ava.db, one row each with the time it was last
// written. The extension sends a record when it changes and takes the app's newer ones on its tick; the window reads
// and changes them through Ava Brain. The newer write wins, per record. Never a key or token: a record not on the
// list, or one holding a field named like a secret, is refused.
export const SETTINGS_ROUTES = { sync: '/v1/settings/sync' } as const;
export const DESKTOP_SETTINGS_ROUTES = { list: '/desktop/v1/settings/list', set: '/desktop/v1/settings/set' } as const;
export const SETTINGS_RECORDS = [
  // General: names, how it writes, spending, while it works, browser agent limits
  'general-settings',
  // Look: theme, text size, spacing (src/storage/lib/settings/appearance.ts)
  'appearance-settings',
  // Personalities and Ava's core
  'personalities',
  'ava-core',
  // Privacy: hosted tracing
  'tracing-settings',
  // Voice: read aloud and its rate, the live voice and language (not the engines' models or the health trace)
  'tts-settings',
  'voice-identity',
  // Memory › About you
  'about-you',
  // Meetings: notes, the morning brief, Inbox's quiet hours, screen recordings (docs/desktop-parity.md)
  'meeting-settings',
  'brief-settings',
  'inbox-settings',
  'recording-settings',
  // Connections › WhatsApp: what Ava messages him about first, her quiet hours, voice replies
  'whatsapp-remote-settings',
  // General › Rounds and check-ins: only whether they run (the day's runs and offers stay in the browser)
  'rounds',
] as const;
export type SettingsRecordName = (typeof SETTINGS_RECORDS)[number];
/**
 * Records an Ava Brain from before 2026-12-03 does not know. It refuses a whole sync that carries one, so the extension
 * sends the others alone to such a Brain (src/background/desktop-remote/settings-sync.ts); a newer Brain skips names it
 * does not know instead (companion/src/settings/routes.ts).
 */
export const SETTINGS_RECORDS_ADDED_LATER: readonly SettingsRecordName[] = [
  'meeting-settings',
  'brief-settings',
  'inbox-settings',
  'recording-settings',
  'whatsapp-remote-settings',
  'rounds',
];
// Fields that are one browser's running state, not a setting: never sent, and dropped if they arrive
export const SETTINGS_RECORD_LOCAL_FIELDS: Partial<Record<SettingsRecordName, readonly string[]>> = {
  'tts-settings': ['lastSpokenMessageId'],
  // Shown once in this browser; a test's address
  'meeting-settings': ['consentShown', 'liveEndpoint'],
  // Which day's brief this browser made, and its chat
  'brief-settings': ['lastDay', 'lastThreadId'],
  'recording-settings': ['driveNudged'],
  // The day's rounds, findings and check-in offers are this browser's running state
  rounds: ['day', 'ran', 'findings', 'checkins'],
};
// About you with 150 facts and their history is the largest; personalities' instructions are next
export const SETTINGS_RECORD_BYTES = 400_000;
const SECRET_FIELD = /(api[-_]?key|apikey|token|secret|password|passwd|credential|bearer)/i;

/** Whether a value holds a field named like a secret, at any depth. */
export function holdsSecretField(value: unknown, depth = 0): boolean {
  if (depth > 12 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => holdsSecretField(item, depth + 1));
  return Object.entries(value).some(([key, inner]) => SECRET_FIELD.test(key) || holdsSecretField(inner, depth + 1));
}

/** The record without the fields that stay in one browser. */
export function withoutLocalFields(name: SettingsRecordName, value: Record<string, unknown>): Record<string, unknown> {
  const drop = SETTINGS_RECORD_LOCAL_FIELDS[name];
  if (!drop) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !drop.includes(key)));
}

export const settingsRecordValueSchema = z
  .record(z.string().max(80), z.unknown())
  .refine(value => !holdsSecretField(value), 'A setting may not hold a key or token.')
  .refine(value => JSON.stringify(value).length <= SETTINGS_RECORD_BYTES, 'That setting is too large.');
export const settingsRecordSchema = z.object({
  name: z.enum(SETTINGS_RECORDS),
  value: settingsRecordValueSchema,
  // When it was last written, by whichever side wrote it (ms; 0: never changed since it was first sent)
  updatedAt: z.number().int().min(0),
});
export type SettingsRecord = z.infer<typeof settingsRecordSchema>;
export const settingsSyncRequestSchema = z.object({
  // The records changed here since the last sync
  records: z.array(settingsRecordSchema).max(SETTINGS_RECORDS.length),
  // Ava Brain's cursor from the last reply (0: first sync)
  since: z.number().int().min(0),
});
export type SettingsSyncRequest = z.infer<typeof settingsSyncRequestSchema>;
export const settingsSyncReplySchema = z.object({
  // Records written in Ava Brain after `since`, and the kept one for each sent record that was older. A record this
  // extension does not know (from a newer one in another profile) is skipped, not a reason to refuse the reply.
  records: z.preprocess(
    records =>
      Array.isArray(records)
        ? records.filter(
            record =>
              !record ||
              typeof record !== 'object' ||
              (SETTINGS_RECORDS as readonly unknown[]).includes((record as { name?: unknown }).name),
          )
        : records,
    z.array(settingsRecordSchema),
  ),
  cursor: z.number().int().min(0),
});
export type SettingsSyncReply = z.infer<typeof settingsSyncReplySchema>;
// ── His memory, merged rather than replaced (docs/desktop-knowledge-memory.md) ──────────────────────────────────
// Both the extension and Ava Brain write the `about-you` record (a fact he says in either chat), so the newer copy
// winning whole would lose the other side's fact. Facts are merged one by one, the newer of each kept; a forgotten
// fact leaves a mark (`forgotten`: its id and when) so a merge does not bring it back. Goals, insights and the rest
// come from the newer copy.
export const MEMORY_RECORD = 'about-you';
export const MEMORY_FACTS_MAX = 150;
// Marks kept of forgotten facts, the newest
export const MEMORY_FORGOTTEN_MAX = 400;

type MemoryMark = { id: string; at: number };
type MemoryFactLike = { id: string; updatedAt?: unknown; status?: unknown };

const memoryFacts = (value: Record<string, unknown>): MemoryFactLike[] =>
  Array.isArray(value.facts)
    ? (value.facts.filter(
        fact => fact && typeof fact === 'object' && typeof (fact as MemoryFactLike).id === 'string',
      ) as MemoryFactLike[])
    : [];
const factTime = (fact: MemoryFactLike) => (typeof fact.updatedAt === 'number' ? fact.updatedAt : 0);

export function memoryMarks(value: Record<string, unknown>): MemoryMark[] {
  return Array.isArray(value.forgotten)
    ? (value.forgotten.filter(
        mark =>
          mark &&
          typeof mark === 'object' &&
          typeof (mark as MemoryMark).id === 'string' &&
          typeof (mark as MemoryMark).at === 'number',
      ) as MemoryMark[])
    : [];
}

/** The marks for the facts `before` had and `after` has not: forgotten at `at`. */
export function forgottenBetween(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  at: number,
): MemoryMark[] {
  const kept = new Set(memoryFacts(after).map(fact => fact.id));
  return memoryFacts(before)
    .filter(fact => !kept.has(fact.id))
    .map(fact => ({ id: fact.id, at }));
}

/** Marks, one per id (the latest), the newest MEMORY_FORGOTTEN_MAX. */
export function joinMarks(...lists: MemoryMark[][]): MemoryMark[] {
  const latest = new Map<string, number>();
  for (const mark of lists.flat()) latest.set(mark.id, Math.max(latest.get(mark.id) ?? 0, mark.at));
  return [...latest]
    .map(([id, at]) => ({ id, at }))
    .sort((a, b) => b.at - a.at)
    .slice(0, MEMORY_FORGOTTEN_MAX);
}

/** The facts of a copy as `id@updatedAt`, sorted: two copies with the same facts compare equal whatever the order. */
export function memoryFingerprint(value: Record<string, unknown>): string {
  return memoryFacts(value)
    .map(fact => `${fact.id}@${factTime(fact)}`)
    .sort()
    .join(',');
}

/**
 * The extension takes Ava Brain's copy of his memory (src/background/desktop-remote/settings-sync.ts): `local` as it
 * is now, `baseline` as it was when this sync read it. A fact taken out here meanwhile is marked forgotten, so Brain's
 * copy does not bring it back; Brain's other fields are taken only when nothing here changed them meanwhile.
 */
export function takeMemory(
  local: Record<string, unknown>,
  incoming: Record<string, unknown>,
  incomingNewer: boolean,
  baseline: Record<string, unknown> | null,
  now: number,
): Record<string, unknown> {
  const marks = baseline ? forgottenBetween(baseline, local, now) : [];
  const others = (value: Record<string, unknown>) => {
    const { facts: _facts, forgotten: _forgotten, ...rest } = value;
    return JSON.stringify(rest);
  };
  const untouched = !baseline || others(baseline) === others(local);
  const marked = marks.length ? { ...local, forgotten: joinMarks(memoryMarks(local), marks) } : local;
  return mergeMemory(marked, incoming, incomingNewer && untouched);
}

/**
 * Two copies of his memory as one: every fact either has, the newer of each (a tie keeps `incoming`'s), none that a
 * mark forgot at or after its last change; the other fields from the newer copy. Too many: proposed ones go first,
 * then the oldest.
 */
export function mergeMemory(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
  incomingNewer: boolean,
): Record<string, unknown> {
  const forgotten = joinMarks(memoryMarks(current), memoryMarks(incoming));
  const gone = new Map(forgotten.map(mark => [mark.id, mark.at]));
  const byId = new Map<string, MemoryFactLike>();
  for (const fact of memoryFacts(current)) byId.set(fact.id, fact);
  for (const fact of memoryFacts(incoming)) {
    const had = byId.get(fact.id);
    if (!had || factTime(fact) >= factTime(had)) byId.set(fact.id, fact);
  }
  // One order on both sides (when made, then id), so two merges of the same facts read the same
  const made = (fact: MemoryFactLike) => {
    const createdAt = (fact as { createdAt?: unknown }).createdAt;
    return typeof createdAt === 'number' ? createdAt : 0;
  };
  const byAge = (a: MemoryFactLike, b: MemoryFactLike) => made(a) - made(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const oldest = (a: MemoryFactLike, b: MemoryFactLike) =>
    factTime(a) - factTime(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  let facts = [...byId.values()]
    .filter(fact => !(gone.has(fact.id) && gone.get(fact.id)! >= factTime(fact)))
    .sort(byAge);
  while (facts.length > MEMORY_FACTS_MAX) {
    const proposed = facts.filter(fact => fact.status === 'proposed').sort(oldest)[0];
    const drop = proposed ?? [...facts].sort(oldest)[0];
    facts = facts.filter(fact => fact !== drop);
  }
  const base = incomingNewer ? { ...current, ...incoming } : { ...incoming, ...current };
  const { forgotten: _old, ...rest } = base;
  return forgotten.length ? { ...rest, facts, forgotten } : { ...rest, facts };
}

/**
 * What the window may not do to a record, though the extension may: widen what leaves the computer or what may be
 * spent (his click in the extension, where the gate lives), or set a field to a value of the wrong kind. A sentence
 * saying why, or null.
 */
export function windowChangeProblem(name: SettingsRecordName, changes: Record<string, unknown>): string | null {
  if (name === 'tracing-settings' && (changes.hostedEnabled === true || changes.captureContent === true)) {
    return 'Sending traces out of this computer is turned on in Ava Copilot’s Settings in Chrome.';
  }
  if (name === 'general-settings') {
    for (const [key, [min, max]] of Object.entries(GENERAL_NUMBER_BOUNDS)) {
      if (!(key in changes)) continue;
      const value = changes[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        return key === 'dailyCostCapUsd'
          ? 'The daily cap can be set between $0.01 and $1,000 here; no cap at all is set in Chrome.'
          : `${key} must be between ${min} and ${max}.`;
      }
    }
    for (const key of ['useVision', 'displayHighlights', 'replayHistoricalTasks', 'briefAnswers'] as const) {
      if (key in changes && typeof changes[key] !== 'boolean') return `${key} must be on or off.`;
    }
    for (const key of ['assistantName', 'stylePrompt'] as const) {
      if (key in changes && (typeof changes[key] !== 'string' || (changes[key] as string).length > 4000)) {
        return `${key} must be text.`;
      }
    }
  }
  const fields = WINDOW_FIELDS[name];
  if (fields) {
    for (const [key, value] of Object.entries(changes)) {
      const check = fields[key];
      if (!check) return `${key} is changed in Ava Copilot’s Settings in Chrome.`;
      const problem = check(value);
      if (problem) return `${key} ${problem}`;
    }
  }
  return null;
}
type FieldCheck = (value: unknown) => string | null;
const onOff: FieldCheck = value => (typeof value === 'boolean' ? null : 'must be on or off.');
const whole =
  (min: number, max: number): FieldCheck =>
  value =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? null
      : `must be a whole number from ${min} to ${max}.`;
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clockTime: FieldCheck = value => (typeof value === 'string' && HH_MM.test(value) ? null : 'must be a time.');
const clockOrNone: FieldCheck = value => (value === null ? null : clockTime(value));
const WHATSAPP_NOTICES = ['approval', 'meeting', 'brief', 'routine', 'tasks'];
/**
 * The fields of the records added later that the window may change, each with its check. Any other field (the Inbox's
 * tab watchers, the wake word, the live model, the recorder's timings) is changed in Chrome only; live captions can be
 * turned off here but not on, since they send audio out and cost money.
 */
const WINDOW_FIELDS: Partial<Record<SettingsRecordName, Record<string, FieldCheck>>> = {
  'meeting-settings': {
    autoNotes: onOff,
    includeMic: onOff,
    keepAudio: onOff,
    liveCaptions: value => (value === false ? null : 'is turned on in Ava Copilot’s Settings in Chrome.'),
    summaryEverySeconds: whole(30, 1800),
  },
  'brief-settings': { enabled: onOff, hour: whole(0, 23), minute: whole(0, 59) },
  'inbox-settings': { speakUp: onOff, quietHoursStart: clockOrNone, quietHoursEnd: clockOrNone },
  'recording-settings': { maxMinutes: whole(1, 60) },
  'whatsapp-remote-settings': {
    notify: value =>
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.entries(value).every(([kind, on]) => WHATSAPP_NOTICES.includes(kind) && typeof on === 'boolean')
        ? null
        : 'must be on or off for each kind of message.',
    quietStart: clockTime,
    quietEnd: clockTime,
    voiceReplies: onOff,
    voiceForText: onOff,
  },
  rounds: { enabled: onOff },
};
// [min, max] of General's numbers, as the extension's Settings offers them; a cap of 0 (none) only in Chrome
const GENERAL_NUMBER_BOUNDS: Record<string, [number, number]> = {
  maxSteps: [1, 50],
  maxActionsPerStep: [1, 50],
  maxFailures: [1, 10],
  planningInterval: [1, 20],
  minWaitPageLoad: [250, 5000],
  dailyCostCapUsd: [0.01, 1000],
  maxConcurrentThreads: [1, 10],
};
export const desktopSettingsListReplySchema = z.object({ records: z.array(settingsRecordSchema) });
export type DesktopSettingsListReply = z.infer<typeof desktopSettingsListReplySchema>;
export const desktopSettingsSetRequestSchema = z.object({
  name: z.enum(SETTINGS_RECORDS),
  // The fields he changed; the others keep their value
  changes: settingsRecordValueSchema,
  // The record's updatedAt the window changed it from: refused when it has changed since (no stale copy wins)
  base: z.number().int().min(0),
});
export type DesktopSettingsSetRequest = z.infer<typeof desktopSettingsSetRequestSchema>;
export const desktopSettingsSetReplySchema = z.object({ record: settingsRecordSchema });

// ── Connections in the Ava app (docs/desktop-port.md §3, connections) ───────────────────────────────────────────────
// The Connections page in the app, in the extension's words and order: Connectors, Obsidian, Calendar, Ava Brain,
// WhatsApp. What runs in Ava Brain (its vault list, the Mac's Calendar access, WhatsApp) is read and changed through it;
// what lives only in the extension (its connectors, its calendar and vault choices) is sent here on the paired tick,
// never a token or a secret address, and his changes from the app wait here until the extension makes them. Adding a
// connector, turning one on, a tool running more freely, choosing a vault, reading its notes, reading the Mac's Calendar
// or linking WhatsApp widens access: the app sends those only after his second click (`confirmed`), and Ava Brain
// refuses them without it.
export const CONNECTIONS_ROUTES = { push: '/v1/connections/push' } as const;
export const DESKTOP_CONNECTIONS_ROUTES = {
  read: '/desktop/v1/connections',
  change: '/desktop/v1/connections/change',
  // Asks macOS for Calendar access (its one-time prompt), and WhatsApp's link, unlink and restart
  calendar: '/desktop/v1/connections/calendar',
  whatsapp: '/desktop/v1/connections/whatsapp',
  // Each connection OK or not, in plain words with its one fix (#12), and that fix done on his click
  health: '/desktop/v1/connections/health',
  fix: '/desktop/v1/connections/fix',
} as const;

// ── Connection health (#12) ──
// One line per connection Ava Brain can see: working, needs his attention (with one fix), or not set up. A connection
// that stops working files one Inbox item, closed again when it works.
export const CONNECTION_IDS = ['browser', 'obsidian', 'calendar', 'ollama', 'docker', 'whatsapp'] as const;
export type ConnectionId = (typeof CONNECTION_IDS)[number];
// The fixes Ava Brain can do on his click; anything else is a line telling him what to do
export const CONNECTION_FIXES = [
  'allow_calendar',
  'open_ollama',
  'open_lmstudio',
  'start_docker',
  'restart_whatsapp',
] as const;
export type ConnectionFix = (typeof CONNECTION_FIXES)[number];
export const connectionHealthSchema = z.object({
  id: z.enum(CONNECTION_IDS),
  name: z.string().max(60),
  state: z.enum(['ok', 'attention', 'off']),
  // What is the matter and what to do, in plain words
  line: z.string().max(300),
  fix: z.enum(CONNECTION_FIXES).nullable(),
  fixLabel: z.string().max(60).nullable(),
  // When it was last seen working (ms), or null
  okAt: z.number().nullable(),
});
export type ConnectionHealth = z.infer<typeof connectionHealthSchema>;
export const desktopConnectionsHealthReplySchema = z.object({
  ok: z.literal(true),
  checkedAt: z.number().nullable(),
  items: z.array(connectionHealthSchema).max(CONNECTION_IDS.length),
});
export type DesktopConnectionsHealthReply = z.infer<typeof desktopConnectionsHealthReplySchema>;
export const desktopConnectionsHealthRequestSchema = z.object({ fresh: z.boolean().default(false) });
export const desktopConnectionFixRequestSchema = z.object({ fix: z.enum(CONNECTION_FIXES) });

// ── Desktop: WhatsApp settings in the app (docs/desktop-parity.md) ──
// The extension's Settings › Connections › WhatsApp, for the window: his number, a code to text Ava, a test message,
// the folders Ava may send files from, guests and join codes, and the groups Ava is on in. Everything that lets
// someone new reach Ava, or Ava reach more, needs his second click (`confirmed`).
export const DESKTOP_WHATSAPP_ROUTES = {
  read: '/desktop/v1/whatsapp',
  owner: '/desktop/v1/whatsapp/owner',
  connect: '/desktop/v1/whatsapp/connect',
  test: '/desktop/v1/whatsapp/test',
  folders: '/desktop/v1/whatsapp/folders',
  guests: '/desktop/v1/whatsapp/guests',
  codes: '/desktop/v1/whatsapp/codes',
  groups: '/desktop/v1/whatsapp/groups',
} as const;
export const desktopWhatsAppOwnerRequestSchema = whatsappOwnerRequestSchema.extend({
  confirmed: z.boolean().default(false),
});
export const desktopWhatsAppFoldersRequestSchema = whatsappFoldersRequestSchema.extend({
  confirmed: z.boolean().default(false),
});
export const desktopWhatsAppGuestsRequestSchema = whatsappGuestsRequestSchema.extend({
  confirmed: z.boolean().default(false),
});
export const desktopWhatsAppCodesRequestSchema = whatsappJoinCodesRequestSchema.extend({
  confirmed: z.boolean().default(false),
});
export const desktopWhatsAppGroupsRequestSchema = whatsappGroupsRequestSchema.extend({
  confirmed: z.boolean().default(false),
});
export const desktopWhatsAppReplySchema = z.object({
  ok: z.literal(true),
  status: whatsappStatusSchema,
  folders: z.array(whatsappFolderSchema),
  guests: z.array(whatsappGuestSchema),
  codes: z.array(whatsappJoinCodeSchema),
  groups: z.array(whatsappGroupSchema),
  // The workspaces a group can belong to (General is none of them), from the extension's last picture
  workspaces: z
    .array(z.object({ id: z.string().max(80), name: z.string().max(60) }))
    .max(200)
    .default([]),
  // Ava is linked to his own account: in a group she is him, so only her name calls her and answers say "Ava:"
  ownAccount: z.boolean().default(false),
  // What could not be read this time (e.g. groups while WhatsApp starts), in plain words
  problems: z.array(z.string().max(300)).max(5).default([]),
});
export type DesktopWhatsAppReply = z.infer<typeof desktopWhatsAppReplySchema>;
export const MIRROR_CONNECTORS_MAX = 50;
export const MIRROR_TOOLS_MAX = 200;
export const toolPolicySchema = z.enum(['read', 'approve', 'off']);
export const mirrorToolSchema = z.object({
  tool: z.string().min(1).max(128),
  title: z.string().max(200).nullable(),
  description: z.string().max(400),
  // The tool as he would approve it: an approval names this, so it never covers a version he did not see
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  state: z.enum(['ok', 'new', 'changed', 'missing']),
  // His choice (asking first until he chose)
  policy: toolPolicySchema,
  // The server says it only reads (a hint only)
  readOnly: z.boolean(),
});
export type MirrorTool = z.infer<typeof mirrorToolSchema>;
export const mirrorConnectorSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  // The server's host, never its full address (it may carry a key)
  host: z.string().max(300).nullable(),
  kind: z.enum(['mcp_http', 'mcp_stdio', 'cli', 'companion']),
  authKind: z.enum(['none', 'token', 'oauth']),
  status: z.enum(['connected', 'needs_auth', 'error', 'disabled']),
  lastError: z.string().max(300).nullable(),
  workspaces: z.number().int().min(0),
  tools: z.array(mirrorToolSchema).max(MIRROR_TOOLS_MAX),
});
export type MirrorConnector = z.infer<typeof mirrorConnectorSchema>;
export const connectionsMirrorSchema = z.object({
  connectors: z.array(mirrorConnectorSchema).max(MIRROR_CONNECTORS_MAX),
  calendar: z.object({
    macEnabled: z.boolean(),
    // null: every calendar
    macCalendarIds: z.array(z.string().max(200)).max(200).nullable(),
    // Whether a secret iCal address is saved (never the address)
    icsSet: z.boolean(),
    reminders: z.boolean(),
    remindMinutes: z.number().int().min(0).max(120),
  }),
  obsidian: z.object({
    vaultId: z.string().max(100).nullable(),
    name: z.string().max(200).nullable(),
    readNotes: z.boolean(),
    lastSyncAt: z.number().nullable(),
    lastError: z.string().max(300).nullable(),
  }),
  updatedAt: z.number(),
});
export type ConnectionsMirror = z.infer<typeof connectionsMirrorSchema>;
const connectorIdSchema = z.string().min(1).max(100);
export const connectionsChangeSchema = z.discriminatedUnion('kind', [
  // Widening: only with his second click
  z.object({
    kind: z.literal('connector-add'),
    name: z.string().trim().min(1).max(80),
    url: z.url().max(2048),
    authKind: z.enum(['none', 'oauth']),
  }),
  z.object({ kind: z.literal('connector-enabled'), id: connectorIdSchema, enabled: z.boolean() }),
  z.object({ kind: z.literal('connector-remove'), id: connectorIdSchema }),
  z.object({
    kind: z.literal('tool-policy'),
    id: connectorIdSchema,
    tool: z.string().min(1).max(128),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    policy: toolPolicySchema,
  }),
  z.object({
    kind: z.literal('calendar'),
    macEnabled: z.boolean().optional(),
    macCalendarIds: z.array(z.string().max(200)).max(200).nullable().optional(),
    reminders: z.boolean().optional(),
    remindMinutes: z.number().int().min(1).max(60).optional(),
  }),
  // The vault he chose in the app (null: none), so the extension's sync follows it
  z.object({
    kind: z.literal('obsidian'),
    // Absent: the vault stays as it is (only readNotes changes)
    vault: z
      .object({ id: z.string().max(100), path: z.string().max(1000), name: z.string().max(200) })
      .nullable()
      .optional(),
    readNotes: z.boolean().optional(),
  }),
]);
export type ConnectionsChange = z.infer<typeof connectionsChangeSchema>;

/**
 * Whether a change widens what Ava may reach: adding a connector, turning one on, a tool running more freely than
 * `before` (its policy now), a vault chosen or its notes read, or the Mac's Calendar read (any of it, or more of it).
 */
export function widensAccess(change: ConnectionsChange, before: MirrorTool['policy'] | null = null): boolean {
  if (change.kind === 'connector-add') return true;
  if (change.kind === 'connector-enabled') return change.enabled;
  if (change.kind === 'tool-policy') {
    const rank = { off: 0, approve: 1, read: 2 } as const;
    return rank[change.policy] > rank[before ?? 'off'];
  }
  if (change.kind === 'obsidian') return Boolean(change.vault) || change.readNotes === true;
  if (change.kind === 'calendar') return change.macEnabled === true || change.macCalendarIds !== undefined;
  return false;
}
export const queuedConnectionsChangeSchema = z.object({
  id: z.string().min(1).max(64),
  at: z.number(),
  change: connectionsChangeSchema,
});
export type QueuedConnectionsChange = z.infer<typeof queuedConnectionsChangeSchema>;
export const connectionsPushRequestSchema = z.object({
  mirror: connectionsMirrorSchema.nullable(),
  ack: z.array(z.string().max(64)).max(MIRROR_CHANGES_MAX).default([]),
  // Changes the extension could not make, with why (shown to him in the app)
  failed: z
    .array(z.object({ id: z.string().max(64), message: z.string().max(300) }))
    .max(MIRROR_CHANGES_MAX)
    .default([]),
});
export type ConnectionsPushRequest = z.infer<typeof connectionsPushRequestSchema>;
export const connectionsPushReplySchema = z.object({
  ok: z.literal(true),
  changes: z.array(queuedConnectionsChangeSchema).max(MIRROR_CHANGES_MAX),
});
export type ConnectionsPushReply = z.infer<typeof connectionsPushReplySchema>;
export const desktopConnectionsChangeRequestSchema = z.object({
  change: connectionsChangeSchema,
  // His second click on a change that widens access
  confirmed: z.boolean().default(false),
});
export const desktopConnectionsReplySchema = z.object({
  ok: z.literal(true),
  mirror: connectionsMirrorSchema.nullable(),
  receivedAt: z.number().nullable(),
  pending: z.array(queuedConnectionsChangeSchema),
  // The last changes the extension could not make
  failed: z.array(z.object({ at: z.number(), message: z.string().max(300) })).max(10),
  brain: z.object({ version: z.string().max(50), startedAt: z.number() }),
  vaults: obsidianVaultsReplySchema.omit({ ok: true }),
  calendar: calendarStatusReplySchema.omit({ ok: true }),
  whatsapp: whatsappStatusSchema,
});
export type DesktopConnectionsReply = z.infer<typeof desktopConnectionsReplySchema>;
export const desktopWhatsAppRequestSchema = z.object({
  action: z.enum(['link', 'unlink', 'restart']),
  // Linking lets Ava write to him there: his second click
  confirmed: z.boolean().default(false),
});

// ── Ava's own connectors (docs/desktop-app.md §7.12) ─────────────────────────────────────────────────────────────────
// Remote MCP servers that Ava Brain itself connects to, so Ava on the Mac uses them with Chrome closed. Apart from the
// extension's connectors (mirrored above), which stay the browser's. Tokens and sign-ins stay in Ava Brain, encrypted
// under a Keychain key: the window sees only whether one is saved. Adding one, turning one on or letting a tool run
// more freely is his second click (`confirmed`).
// ── Ava's reports to her own repo (docs/self-reports.md) ──
// Her own fine-grained token (Issues: read and write, this one repo) in the Keychain; the window sees only whether one
// is saved, what she filed and the notes for him that could not go on WhatsApp.
export const DESKTOP_REPORTS_ROUTES = {
  status: '/desktop/v1/self-reports',
  token: '/desktop/v1/self-reports/token',
  dismiss: '/desktop/v1/self-reports/dismiss',
} as const;
export const desktopReportsTokenRequestSchema = z.object({
  // null takes it away
  token: z
    .string()
    .trim()
    .regex(/^github_pat_[A-Za-z0-9_]{20,255}$/)
    .nullable(),
});
export const desktopReportsReplySchema = z.object({
  ok: z.literal(true),
  connected: z.boolean(),
  repo: z.string(),
  recent: z.array(
    z.object({
      at: z.number(),
      outcome: z.string(),
      title: z.string().optional(),
      issue: z.number().optional(),
      url: z.string().optional(),
    }),
  ),
  alerts: z.array(z.object({ at: z.number(), text: z.string() })),
});
export type DesktopReportsReply = z.infer<typeof desktopReportsReplySchema>;

export const DESKTOP_BRAIN_CONNECTORS_ROUTES = {
  list: '/desktop/v1/brain-connectors',
  change: '/desktop/v1/brain-connectors/change',
} as const;
// Where a service sends him back after signing in, on Ava Brain's own port
export const BRAIN_CONNECTOR_CALLBACK_PATH = '/v1/connectors/callback';
export const BRAIN_CONNECTORS_MAX = 30;
export const brainConnectorAuthSchema = z.enum(['none', 'token', 'header', 'oauth']);
export type BrainConnectorAuth = z.infer<typeof brainConnectorAuthSchema>;
// How Ava Brain reaches a server: a web address (Streamable HTTP, or the older SSE) or a program on this Mac (stdio)
export const brainConnectorTransportSchema = z.enum(['http', 'stdio']);
export type BrainConnectorTransport = z.infer<typeof brainConnectorTransportSchema>;
// A header name for "header" auth, or the variable a program on this Mac reads its key from
export const BRAIN_HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export const BRAIN_ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
// A program on this Mac and its arguments
export const brainConnectorCommandSchema = z.object({
  command: z.string().trim().min(1).max(500),
  args: z.array(z.string().max(2000)).max(50).default([]),
});
export type BrainConnectorCommand = z.infer<typeof brainConnectorCommandSchema>;
// One call through a connector, as the window shows it: never its inputs or its answer
export const brainConnectorCallSchema = z.object({
  at: z.number(),
  tool: z.string().max(128),
  outcome: z.enum(['ok', 'error', 'timeout', 'refused', 'denied']),
  ms: z.number().nonnegative(),
  error: z.string().max(300).nullable(),
});
export type BrainConnectorCall = z.infer<typeof brainConnectorCallSchema>;
export const BRAIN_CONNECTOR_CALLS_MAX = 50;
export const brainConnectorToolSchema = mirrorToolSchema.extend({
  // The name Ava's model uses: `<connector>__<tool>`
  qualified: z.string().max(200).default(''),
  // Always asks him first, whatever he chose (risk.ts), and why
  destructive: z.boolean().default(false),
  why: z.array(z.string().max(120)).max(6).default([]),
  // His own "Always ask" on this tool
  confirm: z.boolean().default(false),
  // The tool's input schema as the service gave it, as text, cut to size
  schema: z.string().max(6000).default(''),
});
export type BrainConnectorTool = z.infer<typeof brainConnectorToolSchema>;
// Servers he may add with one click: the address only, never a key
export const BRAIN_CONNECTOR_SUGGESTIONS = [
  {
    name: 'NexMail',
    url: 'https://app.nexmail.nexprove.com/api/mcp',
    authKind: 'oauth' as const,
    hint: 'Sign in with NexMail in your browser. Or choose "A token I paste" with a key from NexMail › Settings › Credentials.',
  },
  {
    // Named "Desk" so its tools read desk__lead_list
    name: 'Desk',
    url: 'https://nexprove-desk.vercel.app/api/mcp',
    authKind: 'oauth' as const,
    hint: 'Sign in with Nexprove Desk in your browser. Desk shows you only what your role there allows.',
  },
] as const;
export const brainConnectorSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(80),
  // The address he gave (https, with no key in it: see connectorUrlProblem)
  url: z.string().max(2048),
  host: z.string().max(300),
  authKind: brainConnectorAuthSchema,
  enabled: z.boolean(),
  status: z.enum(['connecting', 'connected', 'needs_auth', 'error', 'disabled']),
  lastError: z.string().max(300).nullable(),
  // A token or a sign-in is kept (never the thing itself)
  secretSaved: z.boolean(),
  tools: z.array(brainConnectorToolSchema).max(MIRROR_TOOLS_MAX),
  // Its tools' prefix for Ava's model (`nexmail` in `nexmail__send_email`)
  slug: z.string().max(32).default(''),
  transport: brainConnectorTransportSchema.default('http'),
  // A program on this Mac (stdio), as it runs
  command: brainConnectorCommandSchema.nullable().default(null),
  // The header ("header" auth) or variable (a program with a token) the key goes in
  headerName: z.string().max(64).nullable().default(null),
  // Its latest calls, newest first
  calls: z.array(brainConnectorCallSchema).max(BRAIN_CONNECTOR_CALLS_MAX).default([]),
});
export type BrainConnector = z.infer<typeof brainConnectorSchema>;
const brainConnectorIdSchema = z.string().min(1).max(64);
export const brainConnectorChangeSchema = z.discriminatedUnion('kind', [
  // Widening: only with his second click
  z.object({
    kind: z.literal('add'),
    name: z.string().trim().min(1).max(80),
    // A web address, or none for a program on this Mac
    url: z.url().max(2048).optional(),
    authKind: brainConnectorAuthSchema,
    transport: brainConnectorTransportSchema.default('http'),
    command: brainConnectorCommandSchema.optional(),
    headerName: z.string().trim().max(64).optional(),
  }),
  // Widening when it points it somewhere else (a new address or program forgets its key and choices)
  z.object({
    kind: z.literal('edit'),
    id: brainConnectorIdSchema,
    name: z.string().trim().min(1).max(80).optional(),
    url: z.url().max(2048).optional(),
    command: brainConnectorCommandSchema.optional(),
    headerName: z.string().trim().max(64).optional(),
  }),
  // His "Always ask" on one tool; taking it off widens
  z.object({
    kind: z.literal('tool-confirm'),
    id: brainConnectorIdSchema,
    tool: z.string().min(1).max(128),
    confirm: z.boolean(),
  }),
  z.object({ kind: z.literal('enabled'), id: brainConnectorIdSchema, enabled: z.boolean() }),
  z.object({ kind: z.literal('remove'), id: brainConnectorIdSchema }),
  z.object({
    kind: z.literal('tool-policy'),
    id: brainConnectorIdSchema,
    tool: z.string().min(1).max(128),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    policy: toolPolicySchema,
  }),
  // A token he pasted, for a connector added with "token"
  z.object({ kind: z.literal('token'), id: brainConnectorIdSchema, token: z.string().trim().min(1).max(8000) }),
  // Opens the service's sign-in page in his default browser
  z.object({ kind: z.literal('sign-in'), id: brainConnectorIdSchema }),
  // Forgets the token or sign-in
  z.object({ kind: z.literal('sign-out'), id: brainConnectorIdSchema }),
  z.object({ kind: z.literal('reconnect'), id: brainConnectorIdSchema }),
]);
export type BrainConnectorChange = z.input<typeof brainConnectorChangeSchema>;

/** Whether a change to Ava's own connectors widens what Ava may reach (`before`: the tool's policy now). */
export function brainConnectorWidens(
  change: BrainConnectorChange,
  before: MirrorTool['policy'] | null = null,
): boolean {
  if (change.kind === 'add') return true;
  if (change.kind === 'edit') return change.url !== undefined || change.command !== undefined;
  if (change.kind === 'tool-confirm') return !change.confirm;
  if (change.kind === 'enabled') return change.enabled;
  if (change.kind === 'tool-policy') {
    const rank = { off: 0, approve: 1, read: 2 } as const;
    return rank[change.policy] > rank[before ?? 'off'];
  }
  return false;
}
export const desktopBrainConnectorsChangeRequestSchema = z.object({
  change: brainConnectorChangeSchema,
  confirmed: z.boolean().default(false),
});
export const desktopBrainConnectorsReplySchema = z.object({
  ok: z.literal(true),
  connectors: z.array(brainConnectorSchema).max(BRAIN_CONNECTORS_MAX),
});
export type DesktopBrainConnectorsReply = z.infer<typeof desktopBrainConnectorsReplySchema>;

// The paired extension's view of Ava's own connectors (docs/desktop-app.md §7.13): only the tools he allowed in the
// app, with whether each asks first. Calls run in Ava Brain with the sign-in it keeps; no secret leaves it.
export const AVA_CONNECTORS_ROUTES = {
  list: '/v1/ava-connectors',
  call: '/v1/ava-connectors/call',
  // The browser's do-not-write list, so Ava Brain keeps the one list every agent's email is checked against (#79)
  mailStop: '/v1/ava-connectors/mail-stop',
} as const;
export const MAIL_STOP_WHYS = ['replied', 'unsubscribed', 'bounced', 'asked'] as const;
export const MAIL_STOP_BATCH = 500;
export const mailStopRequestSchema = z.object({
  requestId: requestIdSchema,
  stops: z
    .array(z.object({ address: z.string().min(3).max(320), why: z.enum(MAIL_STOP_WHYS), at: z.number() }))
    .max(MAIL_STOP_BATCH),
});
export type MailStopRequest = z.infer<typeof mailStopRequestSchema>;
export const mailStopReplySchema = z.object({ ok: z.literal(true), added: z.number() });
export const avaConnectorToolSchema = z.object({
  name: z.string().min(1).max(128),
  title: z.string().max(200).nullable(),
  description: z.string().max(4000),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: toolAnnotationsSchema.optional(),
  // His choice in the app: asks first (true) or runs without asking (false)
  askFirst: z.boolean(),
  // Ava Brain's hash of the tool's definition; the call sends it back so a tool that changed since is refused.
  // Optional: an older Ava Brain does not send it.
  hash: z.string().min(1).max(128).optional(),
});
export type AvaConnectorTool = z.infer<typeof avaConnectorToolSchema>;
export const avaConnectorSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(80),
  status: brainConnectorSchema.shape.status,
  lastError: z.string().max(300).nullable(),
  tools: z.array(avaConnectorToolSchema).max(MIRROR_TOOLS_MAX),
});
export type AvaConnector = z.infer<typeof avaConnectorSchema>;
export const avaConnectorsReplySchema = z.object({
  ok: z.literal(true),
  connectors: z.array(avaConnectorSchema).max(BRAIN_CONNECTORS_MAX),
});
export type AvaConnectorsReply = z.infer<typeof avaConnectorsReplySchema>;
export const avaConnectorCallRequestSchema = z.object({
  requestId: requestIdSchema,
  id: z.string().min(1).max(64),
  tool: z.string().min(1).max(128),
  args: z.record(z.string(), z.unknown()).default({}),
  // The extension asked him (its gate's click) before this call
  approved: z.boolean().default(false),
  // The hash Ava Brain gave the tool when it was listed (optional, for older listings)
  hash: z.string().min(1).max(128).optional(),
  // Set when an agent's chat makes the call: Ava Brain keeps an agent's email limits (#79, connectors/mail-limits.ts).
  // `sender` is the address in that chat's product profile, the only one its agent may send from.
  caller: z
    .object({
      agent: z.string().regex(/^[\w:.-]{1,128}$/),
      sender: z.string().max(320).nullable().default(null),
    })
    .optional(),
});
export type AvaConnectorCallRequest = z.infer<typeof avaConnectorCallRequestSchema>;

// ── Workspaces, product profile and growth in the Ava app (docs/desktop-port.md §3, wave 2) ───────────────────────────
// The extension's workspaces (what is in each, Ava's sort offers and recent moves), each workspace's product profile
// and its growth numbers, sent here on the paired tick; his changes from the app wait here until the extension makes
// them with its own code (src/background/workspaces, src/storage/lib/products). Every move he makes in the app is his
// own click (`workspaceSetBy: 'avi'`); Ava's offers never move what he placed. A number that could not be read is "no
// reading" with its reason, never 0. The product API's token stays in the extension's vault: only whether one is saved.
export const WORKSPACES_ROUTES = { push: '/v1/workspaces/push' } as const;
export const DESKTOP_WORKSPACES_ROUTES = {
  read: '/desktop/v1/workspaces',
  change: '/desktop/v1/workspaces/change',
} as const;
export const MIRROR_WORKSPACES_MAX = 60;
export const MIRROR_WORKSPACE_ITEMS_MAX = 40;
export const MIRROR_OFFERS_MAX = 30;
export const MIRROR_MOVES_MAX = 20;
export const MIRROR_METRICS_MAX = 10;
export const MIRROR_GROWTH_DAYS = 14;

export const placeKindSchema = z.enum(['task', 'thread', 'meeting', 'kb']);
export const placeRefSchema = z.object({ kind: placeKindSchema, id: z.string().min(1).max(200) });
const workspaceIdSchema = z.string().min(1).max(80);
const shortLine = z.string().max(200);
export const workspaceAccountsSchema = z.object({
  google: shortLine.optional(),
  x: shortLine.optional(),
  linkedin: shortLine.optional(),
  youtube: shortLine.optional(),
  instagram: shortLine.optional(),
  slack: shortLine.optional(),
  github: shortLine.optional(),
});
export const mirrorPlaceItemSchema = placeRefSchema.extend({
  title: z.string().max(200),
  // Who put it where it is: 'avi' is his own placing, which Ava's offers and rules never move
  setBy: z.enum(['avi', 'rule', 'ava']).nullable(),
});
export type MirrorPlaceItem = z.infer<typeof mirrorPlaceItemSchema>;
export const mirrorWorkspaceSchema = z.object({
  id: workspaceIdSchema,
  name: z.string().max(60),
  about: z.string().max(4000),
  keywords: z.array(z.string().max(60)).max(40),
  accounts: workspaceAccountsSchema,
  isDefault: z.boolean(),
  // Open tasks, recent chats, meetings and knowledge in it (as the sorting reads them)
  counts: z.object({
    task: z.number().int(),
    thread: z.number().int(),
    meeting: z.number().int(),
    kb: z.number().int(),
  }),
  items: z.array(mirrorPlaceItemSchema).max(MIRROR_WORKSPACE_ITEMS_MAX),
});
export type MirrorWorkspace = z.infer<typeof mirrorWorkspaceSchema>;
export const mirrorOfferSchema = z.object({
  id: z.string().max(40),
  kind: z.enum(['guess', 'wrong', 'sheet']),
  workspaceId: workspaceIdSchema,
  workspaceName: z.string().max(60),
  items: z
    .array(placeRefSchema.extend({ title: z.string().max(200), fromWorkspaceId: z.string().max(80).nullable() }))
    .max(MIRROR_WORKSPACE_ITEMS_MAX),
  createdAt: z.number(),
});
export type MirrorOffer = z.infer<typeof mirrorOfferSchema>;
export const mirrorMoveSchema = z.object({
  id: z.string().max(40),
  by: z.enum(['sheet', 'offer', 'rule', 'voice', 'agent']),
  workspaceName: z.string().max(60),
  count: z.number().int(),
  at: z.number(),
  // Until when Undo still works
  undoUntil: z.number(),
});
export type MirrorMove = z.infer<typeof mirrorMoveSchema>;

// The product profile as the extension keeps it (src/storage/lib/products/types.ts), its token never in it
const productLine = (max: number) => z.string().max(max);
const productLines = z.array(productLine(200)).max(12);
export const productFieldsSchema = z.object({
  name: productLine(80),
  url: productLine(200),
  oneLiner: productLine(300),
  audience: productLines,
  problem: productLine(600),
  alternatives: productLines,
  differentiators: productLines,
  pricing: productLine(600),
  stage: z.enum(['beta', 'live']).nullable(),
  repo: productLine(120),
  superAdmin: z.object({ url: productLine(200), account: productLine(200) }).nullable(),
  slackChannels: z.array(z.object({ name: productLine(80), id: productLine(40) })).max(12),
  agentApi: z.object({ kind: z.literal('suture-agent-v1'), baseUrl: productLine(300) }).nullable(),
  social: z.object({
    x: z.object({ handle: productLine(200), account: productLine(200) }).optional(),
    linkedin: z.object({ handle: productLine(200), account: productLine(200) }).optional(),
    youtube: z.object({ handle: productLine(200), account: productLine(200) }).optional(),
    instagram: z.object({ handle: productLine(200), account: productLine(200) }).optional(),
    reddit: z.object({ handle: productLine(200), account: productLine(200) }).optional(),
  }),
  email: z.object({ from: productLine(200), replyTo: productLine(200), via: z.literal('nexmail') }).nullable(),
  postalAddress: productLine(300),
  notify: z.enum(['whatsapp', 'slack', 'both']).nullable(),
  northStar: z.object({ metric: productLine(200), weeklyTarget: z.number().min(0) }).nullable(),
  // spentUsd is the ledger's: the app never changes it
  budget: z.object({ totalUsd: z.number().min(0), spentUsd: z.number().min(0) }).nullable(),
  betaRule: z.object({ testersPerWeek: z.number().min(0), days: z.number().min(0), plan: productLine(40) }).nullable(),
  never: productLines,
});
export type ProductFields = z.infer<typeof productFieldsSchema>;
export const mirrorProductSchema = productFieldsSchema.extend({
  workspaceId: workspaceIdSchema,
  updatedAt: z.number(),
});
export type MirrorProduct = z.infer<typeof mirrorProductSchema>;

export const growthReasonSchema = z.enum([
  'not_set',
  'no_token',
  'agent_api_off',
  'unauthorized',
  'unreachable',
  'unexpected_shape',
  'not_available',
  'failed',
  'no_collector',
]);
export const mirrorGrowthSchema = z.object({
  workspaceId: workspaceIdSchema,
  hasApi: z.boolean(),
  // Only whether a token is saved in the browser's vault, never the token or a part of it
  hasToken: z.boolean(),
  sources: z
    .array(
      z.object({
        source: z.enum(['product', 'social', 'email', 'slack', 'links']),
        status: z.enum(['connected', 'not_connected']),
        reason: growthReasonSchema.nullable(),
        // The extension's own sentence for the reason, in its language
        reasonText: z.string().max(400),
        detail: z.string().max(300).nullable(),
        checkedAt: z.number(),
        lastOkAt: z.number().nullable(),
      }),
    )
    .max(5),
  metrics: z
    .array(
      z.object({
        metric: z.string().max(60),
        source: z.enum(['product', 'social', 'email', 'slack', 'links']),
        // The sum of the days read (or the latest, for a standing number); null when no day was read
        total: z.number().nullable(),
        days: z
          .array(
            z.object({
              date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
              // null: no reading (never 0), with why
              value: z.number().nullable(),
              reason: growthReasonSchema.nullable(),
              reasonText: z.string().max(400),
              detail: z.string().max(300).nullable(),
            }),
          )
          .max(MIRROR_GROWTH_DAYS),
      }),
    )
    .max(MIRROR_METRICS_MAX),
});
export type MirrorGrowth = z.infer<typeof mirrorGrowthSchema>;

// ── The audience builder in the app (docs/audience-builder.md) ──────────────────────────────────────────────────
export const AUDIENCE_PLATFORM_IDS = ['x', 'linkedin'] as const;
const audiencePlatformSchema = z.enum(AUDIENCE_PLATFORM_IDS);
export const MIRROR_AUDIENCE_WAITING_MAX = 40;
export const MIRROR_AUDIENCE_LOG_MAX = 40;
export const MIRROR_AUDIENCE_DNE_MAX = 100;
const wordList = z.array(z.string().max(60)).max(20);
export const audienceTargetSchema = z.object({
  roles: wordList,
  orgs: wordList,
  signals: wordList,
  exclude: wordList,
  searches: wordList,
});
export const audienceCapsSchema = z.object({
  followsPerHour: z.number().int().min(0).max(3),
  followsPerDay: z.number().int().min(0).max(40),
  likesPerDay: z.number().int().min(0).max(60),
  repliesPerDay: z.number().int().min(0).max(20),
  readsPerDay: z.number().int().min(0).max(80),
});
export const audienceHoursSchema = z.object({
  start: z.number().int().min(0).max(23),
  end: z.number().int().min(0).max(23),
  days: z.array(z.number().int().min(0).max(6)).max(7),
});
export const mirrorAudienceSchema = z.object({
  workspaceId: workspaceIdSchema,
  enabled: z.boolean(),
  description: z.string().max(2000),
  profile: audienceTargetSchema,
  platforms: z.array(audiencePlatformSchema).max(AUDIENCE_PLATFORM_IDS.length),
  // Every platform Ava knows, with its own rules in one line: what Ava may do there
  rules: z
    .array(
      z.object({
        platform: audiencePlatformSchema,
        name: z.string().max(40),
        acts: z.enum(['browser', 'hand-off']),
        discover: z.enum(['browser', 'none']),
        freeFire: z.boolean(),
        rule: z.string().max(400),
        source: z.string().max(300),
      }),
    )
    .max(AUDIENCE_PLATFORM_IDS.length),
  freeFire: z.boolean(),
  freeFireAllowed: z.boolean(),
  caps: audienceCapsSchema,
  hours: audienceHoursSchema,
  stopped: z
    .object({ at: z.number(), reason: z.enum(['challenge', 'avi', 'error']), detail: z.string().max(300) })
    .nullable(),
  running: z.string().max(200).nullable(),
  style: z.object({ line: z.string().max(400), approved: z.number().int(), learned: z.boolean() }),
  waiting: z
    .array(
      z.object({
        id: z.string().max(60),
        kind: z.enum(['follow', 'like', 'reply', 'open']),
        platform: audiencePlatformSchema,
        handle: z.string().max(100),
        name: z.string().max(80),
        reasons: z.array(z.string().max(60)).max(8),
        url: z.string().max(400),
        // The post it is about: what the platform showed, outside content
        postText: z.string().max(600),
        text: z.string().max(300),
        preTicked: z.boolean(),
      }),
    )
    .max(MIRROR_AUDIENCE_WAITING_MAX),
  approvedCount: z.number().int(),
  queued: z.number().int(),
  doNotEngage: z
    .array(
      z.object({
        platform: audiencePlatformSchema,
        handle: z.string().max(100),
        reason: z.enum(['avi', 'blocked', 'muted']),
      }),
    )
    .max(MIRROR_AUDIENCE_DNE_MAX),
  log: z
    .array(
      z.object({
        at: z.number(),
        kind: z.string().max(20),
        handle: z.string().max(100).nullable(),
        ok: z.boolean(),
        detail: z.string().max(300),
      }),
    )
    .max(MIRROR_AUDIENCE_LOG_MAX),
  insight: z.object({
    reached: z.number().int(),
    follows: z.number().int(),
    likes: z.number().int(),
    replies: z.number().int(),
    followBacks: z.number().int().nullable(),
    checked: z.number().int(),
    mutualsThisWeek: z.number().int().nullable(),
    mutualsLastWeek: z.number().int().nullable(),
    topics: z
      .array(z.object({ topic: z.string().max(60), people: z.number().int(), idea: z.string().max(200) }))
      .max(10),
  }),
});
export type MirrorAudience = z.infer<typeof mirrorAudienceSchema>;

export const workspacesMirrorSchema = z.object({
  workspaces: z.array(mirrorWorkspaceSchema).max(MIRROR_WORKSPACES_MAX),
  // What sits in no workspace, and how many in all
  unplaced: z.array(mirrorPlaceItemSchema).max(MIRROR_WORKSPACE_ITEMS_MAX),
  unplacedCount: z.number().int(),
  offers: z.array(mirrorOfferSchema).max(MIRROR_OFFERS_MAX),
  moves: z.array(mirrorMoveSchema).max(MIRROR_MOVES_MAX),
  products: z.array(mirrorProductSchema).max(MIRROR_WORKSPACES_MAX),
  growth: z.array(mirrorGrowthSchema).max(MIRROR_WORKSPACES_MAX),
  // A build from before the audience builder sends none
  audience: z.array(mirrorAudienceSchema).max(MIRROR_WORKSPACES_MAX).default([]),
  updatedAt: z.number(),
});
export type WorkspacesMirror = z.infer<typeof workspacesMirrorSchema>;

/** How a workspace read when he started changing it: a change made on another reading is refused, not merged. */
export function workspaceStamp(workspace: Pick<MirrorWorkspace, 'name' | 'about' | 'keywords' | 'accounts'>): string {
  const accounts = Object.fromEntries(
    Object.entries(workspace.accounts)
      .filter(([, value]) => typeof value === 'string' && value.trim())
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify([workspace.name, workspace.about, workspace.keywords, accounts]);
}

export const workspacesChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('workspace-edit'),
    id: workspaceIdSchema,
    // workspaceStamp of the workspace as he saw it
    base: z.string().max(12_000),
    name: z.string().trim().min(1).max(60),
    about: z.string().max(4000),
    keywords: z.array(z.string().trim().max(60)).max(40),
    accounts: workspaceAccountsSchema,
  }),
  // The star: where new chats and background runs fall back to (null: none)
  z.object({ kind: z.literal('workspace-default'), id: workspaceIdSchema.nullable() }),
  // His own click: one thing into a workspace, only if it is still where he saw it (`from`, null: in none)
  z.object({
    kind: z.literal('item-move'),
    ref: placeRefSchema,
    from: z.string().max(80).nullable(),
    to: workspaceIdSchema,
  }),
  // His answer to Ava's offer: the ticked things move (none he placed himself), the rest are declined
  z.object({ kind: z.literal('offer-accept'), offerId: z.string().max(40), refs: z.array(placeRefSchema).max(60) }),
  z.object({ kind: z.literal('offer-dismiss'), offerId: z.string().max(40) }),
  z.object({ kind: z.literal('move-undo'), moveId: z.string().max(40) }),
  z.object({
    kind: z.literal('product-save'),
    workspaceId: workspaceIdSchema,
    // The profile's updatedAt as he saw it (0: none yet)
    base: z.number(),
    profile: productFieldsSchema,
  }),
  // "Read now": the browser reads the product's numbers again
  z.object({ kind: z.literal('growth-read'), workspaceId: workspaceIdSchema }),
  // The audience builder (docs/audience-builder.md): his settings, his description read into a profile, his answer
  // to the plan, Stop / Start again, the do-not-engage list, people he adds, hand-offs and the learned style's reset
  z.object({
    kind: z.literal('audience-settings'),
    workspaceId: workspaceIdSchema,
    enabled: z.boolean().optional(),
    description: z.string().max(2000).optional(),
    profile: audienceTargetSchema.optional(),
    platforms: z.array(audiencePlatformSchema).max(AUDIENCE_PLATFORM_IDS.length).optional(),
    freeFire: z.boolean().optional(),
    caps: audienceCapsSchema.optional(),
    hours: audienceHoursSchema.optional(),
  }),
  z.object({
    kind: z.literal('audience-profile'),
    workspaceId: workspaceIdSchema,
    description: z.string().min(1).max(2000),
  }),
  z.object({
    kind: z.literal('audience-answer'),
    workspaceId: workspaceIdSchema,
    approve: z
      .array(z.object({ id: z.string().max(60), text: z.string().max(300).optional() }))
      .max(MIRROR_AUDIENCE_WAITING_MAX),
    skip: z.array(z.string().max(60)).max(MIRROR_AUDIENCE_WAITING_MAX),
  }),
  z.object({ kind: z.literal('audience-stop'), workspaceId: workspaceIdSchema }),
  z.object({ kind: z.literal('audience-start'), workspaceId: workspaceIdSchema }),
  z.object({ kind: z.literal('audience-style-reset'), workspaceId: workspaceIdSchema }),
  z.object({
    kind: z.literal('audience-dne'),
    workspaceId: workspaceIdSchema,
    platform: audiencePlatformSchema,
    handle: z.string().min(1).max(300),
    on: z.boolean(),
  }),
  z.object({
    kind: z.literal('audience-add'),
    workspaceId: workspaceIdSchema,
    urls: z.array(z.string().max(300)).min(1).max(50),
  }),
  z.object({
    kind: z.literal('audience-handoff'),
    workspaceId: workspaceIdSchema,
    actionId: z.string().max(60),
    // 'open': open the page in his browser; 'done' / 'skip': what he did there
    step: z.enum(['open', 'done', 'skip']),
  }),
]);
export type WorkspacesChange = z.infer<typeof workspacesChangeSchema>;

/**
 * Whether a product change lets agents spend or offer more: a marketing budget set or raised, or a beta rule set or
 * made bigger (more testers a week, or longer). Those wait for his second click, as in the panel's own limits.
 */
export function productWidens(
  before: Pick<ProductFields, 'budget' | 'betaRule'> | null,
  after: Pick<ProductFields, 'budget' | 'betaRule'>,
): boolean {
  if (after.budget && after.budget.totalUsd > (before?.budget?.totalUsd ?? 0)) return true;
  if (after.betaRule) {
    const was = before?.betaRule;
    if (!was) return after.betaRule.testersPerWeek > 0 && after.betaRule.days > 0;
    if (after.betaRule.testersPerWeek > was.testersPerWeek || after.betaRule.days > was.days) return true;
  }
  return false;
}

export const queuedWorkspacesChangeSchema = z.object({
  id: z.string().min(1).max(64),
  at: z.number(),
  change: workspacesChangeSchema,
});
export type QueuedWorkspacesChange = z.infer<typeof queuedWorkspacesChangeSchema>;
export const workspacesPushRequestSchema = z.object({
  mirror: workspacesMirrorSchema.nullable(),
  ack: z.array(z.string().max(64)).max(MIRROR_CHANGES_MAX).default([]),
  failed: z
    .array(z.object({ id: z.string().max(64), message: z.string().max(300) }))
    .max(MIRROR_CHANGES_MAX)
    .default([]),
});
export type WorkspacesPushRequest = z.infer<typeof workspacesPushRequestSchema>;
export const workspacesPushReplySchema = z.object({
  ok: z.literal(true),
  changes: z.array(queuedWorkspacesChangeSchema).max(MIRROR_CHANGES_MAX),
});
export type WorkspacesPushReply = z.infer<typeof workspacesPushReplySchema>;
export const desktopWorkspacesChangeRequestSchema = z.object({
  change: workspacesChangeSchema,
  // His second click on a change that lets agents spend or offer more
  confirmed: z.boolean().default(false),
});
export const desktopWorkspacesReplySchema = z.object({
  ok: z.literal(true),
  mirror: workspacesMirrorSchema.nullable(),
  receivedAt: z.number().nullable(),
  pending: z.array(queuedWorkspacesChangeSchema),
  failed: z.array(z.object({ at: z.number(), message: z.string().max(300) })).max(10),
});
export type DesktopWorkspacesReply = z.infer<typeof desktopWorkspacesReplySchema>;

// ── Meetings in the Ava window (docs/desktop-port.md §3, wave 2 "meetings") ──────────────────────────────────────────
// His meeting notes from the browser, to read and search in the window. Recording stays in the browser: Ava Brain only
// keeps finished meetings the paired extension sends on its tick (what changed, and every id when the set changed, so
// a deleted meeting goes too), once he has imported his data (D7d), the same click that brought his knowledge base.
export const BRAIN_MEETINGS_ROUTES = { changes: '/v1/meetings/changes' } as const;
export const DESKTOP_MEETINGS_ROUTES = {
  list: '/desktop/v1/meetings/list',
  item: '/desktop/v1/meetings/item',
} as const;
// Meetings Ava Brain keeps (the newest), in one part, and the bytes of JSON in one part
export const BRAIN_MEETINGS_MAX = 2000;
export const BRAIN_MEETINGS_PART_MAX = 50;
export const BRAIN_MEETINGS_PART_BYTES = 3_000_000;
// A transcript longer than this is cut, and says so: the whole one stays in the browser
export const BRAIN_MEETING_TRANSCRIPT_MAX = 120_000;
const meetingLine = z.string().max(2000);
const meetingLines = z.array(meetingLine).max(200);
const meetingName = z.string().max(200);
export const BRAIN_MEETING_ACTION_STATUSES = ['open', 'done', 'dropped'] as const;
export const brainMeetingSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(300),
  platform: z.string().max(60),
  url: z.string().max(2000),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  status: z.enum(['done', 'failed']),
  // Where the words came from: the tab's audio, or the call's captions
  source: z.enum(['audio', 'captions']),
  // The workspace's name when it was sent, and its id (#429; null: General, or an older extension that sent the name only)
  workspace: z.string().max(200).nullable(),
  workspaceId: z.string().max(80).nullable().optional(),
  topic: z.string().max(500).nullable(),
  // The note's lines (empty when no note was written, e.g. a failed one, which has `summary` so far)
  tldr: meetingLines,
  summary: z.string().max(4000),
  decisions: meetingLines,
  openQuestions: meetingLines,
  participants: z.array(meetingName).max(200),
  // The note's action items, with the task board's status when it is on the board
  actions: z
    .array(
      z.object({
        owner: meetingName,
        task: meetingLine,
        due: z.string().max(100).nullable(),
        status: z.enum(BRAIN_MEETING_ACTION_STATUSES).nullable(),
      }),
    )
    .max(200),
  // Tasks he said on the call ("Ava, note a task for…"), with the board's status
  callTasks: z
    .array(
      z.object({
        owner: meetingName.nullable(),
        said: meetingLine,
        status: z.enum(BRAIN_MEETING_ACTION_STATUSES).nullable(),
      }),
    )
    .max(200),
  // What each person who gave an update said (follow-ups)
  followUps: z
    .array(
      z.object({
        name: meetingName,
        did: meetingLines,
        doing: meetingLines,
        next: meetingLines,
        by: z.string().max(100).nullable(),
        blockers: meetingLines,
      }),
    )
    .max(100),
  error: z.string().max(500).nullable(),
  transcript: z.string().max(BRAIN_MEETING_TRANSCRIPT_MAX),
  // The whole transcript's length: more than `transcript` when it was cut
  transcriptChars: z.number().int().nonnegative(),
});
export type BrainMeeting = z.infer<typeof brainMeetingSchema>;
export const brainMeetingsChangesRequestSchema = z.object({
  meetings: z.array(brainMeetingSchema).max(BRAIN_MEETINGS_PART_MAX),
  // Every meeting id the extension sends (its newest BRAIN_MEETINGS_MAX finished): one not listed is gone.
  // null: the ids did not change since they were last sent.
  keep: z.array(z.string().min(1).max(200)).max(BRAIN_MEETINGS_MAX).nullable(),
});
export type BrainMeetingsChangesRequest = z.infer<typeof brainMeetingsChangesRequestSchema>;
export const brainMeetingsChangesReplySchema = z.object({
  ok: z.literal(true),
  // Whether he imported his data: before that Ava Brain keeps no meeting, and the extension sends none
  imported: z.boolean(),
  count: z.number().int(),
});
export type BrainMeetingsChangesReply = z.infer<typeof brainMeetingsChangesReplySchema>;

export const desktopMeetingsListRequestSchema = z.object({
  query: z.string().max(200).default(''),
  workspace: workspaceFilterSchema,
});
export const desktopMeetingEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  platform: z.string(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  status: z.enum(['done', 'failed']),
  workspace: z.string().nullable(),
  workspaceId: z.string().nullable().optional(),
  // The first line of the note, or where the search found its words
  snippet: z.string(),
  actions: z.number().int(),
});
export type DesktopMeetingEntry = z.infer<typeof desktopMeetingEntrySchema>;
export const desktopMeetingsListReplySchema = z.object({
  ok: z.literal(true),
  imported: z.boolean(),
  // When the extension last sent its meetings (null: never), and whether it does so lately
  receivedAt: z.number().nullable(),
  live: z.boolean(),
  total: z.number().int(),
  matched: z.number().int(),
  meetings: z.array(desktopMeetingEntrySchema),
});
export type DesktopMeetingsListReply = z.infer<typeof desktopMeetingsListReplySchema>;
export const desktopMeetingItemRequestSchema = z.object({ id: z.string().min(1).max(200) });
export const desktopMeetingItemReplySchema = z.object({ ok: z.literal(true), meeting: brainMeetingSchema });

// ── Workflows and Skills in the Ava app (docs/desktop-port.md §3, wave 2) ──────────────────────────────────────────────
// Both live only in the extension (its workflows in Dexie, its skills in chrome.storage), so the extension sends Ava
// Brain a picture of them on the paired tick and makes his changes from the app with its own code, as connections do.
// From the app he may turn a workflow on or off, run one now (it runs unattended: anything it would send, post or
// change waits for his click in the browser's Inbox), turn a skill on or off and edit one he wrote himself (his second
// click, since a skill is guidance Ava follows). Authoring with a model, approvals and installed skills' reviews stay in
// the browser.
export const MIRROR_PUSH_ROUTES = {
  workflows: '/v1/desktop-workflows/push',
  skills: '/v1/desktop-skills/push',
} as const;
export const DESKTOP_WORKFLOWS_ROUTES = {
  read: '/desktop/v1/workflows',
  change: '/desktop/v1/workflows/change',
} as const;
export const DESKTOP_SKILLS_ROUTES = {
  read: '/desktop/v1/skills',
  change: '/desktop/v1/skills/change',
  // "Add a skill" (the + in Skills): what a pasted text, a link or his files hold, checked, before he saves it
  preview: '/desktop/v1/skills/preview',
} as const;
export const MIRROR_WORKFLOWS_MAX = 100;
export const MIRROR_WORKFLOW_NODES_MAX = 30;
export const MIRROR_RUNS_MAX = 10;
export const MIRROR_SKILLS_MAX = 100;
export const MIRROR_SKILL_BODY_MAX = 20_000;
// A "Run now" that waited longer than this for the browser is not made: he asked for it then, not hours later
export const RUN_REQUEST_FRESH_MS = 15 * 60_000;

export const runStatusSchema = z.enum([
  'queued',
  'running',
  'waiting_user',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
  'unknown_outcome',
]);
export const mirrorWorkflowNodeSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.string().min(1).max(40),
  label: z.string().max(80),
  // What it does, in a line: the schedule, the address, the task (clipped)
  detail: z.string().max(300),
  // The timezone of a schedule
  timezone: z.string().max(64).nullable(),
});
export type MirrorWorkflowNode = z.infer<typeof mirrorWorkflowNodeSchema>;
export const mirrorRunSchema = z.object({
  id: z.string().min(1).max(100),
  status: runStatusSchema,
  trigger: z.object({ type: z.string().max(40), detail: z.string().max(200) }),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  error: z.string().max(300).nullable(),
  costUsd: z.number().min(0),
  tainted: z.boolean(),
  steps: z
    .array(
      z.object({
        nodeId: z.string().max(40),
        status: z.union([runStatusSchema, z.literal('skipped')]),
        approval: z.enum(['pending', 'approved', 'declined']).nullable(),
        error: z.string().max(300).nullable(),
      }),
    )
    .max(MIRROR_WORKFLOW_NODES_MAX),
});
export type MirrorRun = z.infer<typeof mirrorRunSchema>;
export const mirrorWorkflowSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(80),
  description: z.string().max(500),
  status: z.enum(['draft', 'active', 'paused']),
  version: z.number().int().min(0),
  failuresInRow: z.number().int().min(0),
  lastRunAt: z.number().nullable(),
  lastRunStatus: runStatusSchema.nullable(),
  // A change (or, for a draft, the whole workflow) waits for his click on Create or Apply in the browser
  hasDraft: z.boolean(),
  // When its schedule fires next, if it has one and is on
  nextRunAt: z.number().nullable(),
  // The nodes of the version that runs (or of the draft, for one never created)
  nodes: z.array(mirrorWorkflowNodeSchema).max(MIRROR_WORKFLOW_NODES_MAX),
  // Newest first
  runs: z.array(mirrorRunSchema).max(MIRROR_RUNS_MAX),
  updatedAt: z.number(),
});
export type MirrorWorkflow = z.infer<typeof mirrorWorkflowSchema>;
export const workflowsMirrorSchema = z.object({
  workflows: z.array(mirrorWorkflowSchema).max(MIRROR_WORKFLOWS_MAX),
  updatedAt: z.number(),
});
export type WorkflowsMirror = z.infer<typeof workflowsMirrorSchema>;
const mirrorIdSchema = z.string().min(1).max(100);
export const workflowsChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('paused'), id: mirrorIdSchema, paused: z.boolean() }),
  z.object({ kind: z.literal('run'), id: mirrorIdSchema }),
]);
export type WorkflowsChange = z.infer<typeof workflowsChangeSchema>;

export const mirrorSkillSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(100),
  description: z.string().max(500),
  source: z.enum(['builtin', 'imported', 'taught', 'written']),
  enabled: z.boolean(),
  updatedAt: z.number(),
  urls: z.array(z.string().max(300)).max(30),
  keywords: z.array(z.string().max(100)).max(50),
  // The skill's Markdown body (an installed one's with hidden characters shown as their codes)
  body: z.string().max(MIRROR_SKILL_BODY_MAX + 2000),
  // Written by someone else (installed from a link or file): read and turned on in the browser, where its review is
  external: z.boolean(),
  awaitingReview: z.boolean(),
  // Where an installed one came from
  from: z.string().max(300).nullable(),
  // How many extra files it carries (installed ones only)
  references: z.number().int().min(0),
  // Something was cut to fit the picture: read it whole, and edit it, in the browser
  truncated: z.boolean().default(false),
  // What it said before each update, newest first: any can be restored (docs/skills.md)
  versions: z
    .array(
      z.object({
        at: z.number(),
        why: z.enum(['edit', 'update', 'merge', 'restore']),
        name: z.string().max(100),
        description: z.string().max(500),
      }),
    )
    .max(10)
    .default([]),
});
export type MirrorSkill = z.infer<typeof mirrorSkillSchema>;
export const skillsMirrorSchema = z.object({
  skills: z.array(mirrorSkillSchema).max(MIRROR_SKILLS_MAX),
  updatedAt: z.number(),
});
export type SkillsMirror = z.infer<typeof skillsMirrorSchema>;
// The most a skill brought in from the app may carry: its text and its extra Markdown files (as the browser keeps them)
export const SKILL_WIRE_TOTAL_MAX = 100_000;
export const skillCandidateWireSchema = z
  .object({
    name: z.string().min(1).max(100),
    description: z.string().max(1000),
    urls: z.array(z.string().max(300)).max(30),
    keywords: z.array(z.string().max(100)).max(50),
    body: z.string().min(1).max(MIRROR_SKILL_BODY_MAX),
    references: z.array(z.object({ path: z.string().max(300), body: z.string().max(MIRROR_SKILL_BODY_MAX) })).max(20),
    dropped: z.array(z.object({ path: z.string().max(300), reason: z.enum(['code', 'other', 'too_long']) })).max(200),
    origin: z.object({
      url: z.string().max(2048),
      kind: z.enum(['url', 'github', 'gist', 'file', 'zip', 'paste']),
    }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .refine(
    skill =>
      skill.body.length + skill.references.reduce((sum, item) => sum + item.body.length, 0) <= SKILL_WIRE_TOTAL_MAX,
    { message: 'The skill is too long.' },
  );
export type SkillCandidateWire = z.infer<typeof skillCandidateWireSchema>;

export const skillsChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('enabled'), id: mirrorIdSchema, enabled: z.boolean() }),
  // His own skill's whole Markdown, made on the copy whose updatedAt is `base`
  z.object({
    kind: z.literal('edit'),
    id: mirrorIdSchema,
    markdown: z
      .string()
      .min(1)
      .max(MIRROR_SKILL_BODY_MAX + 4000),
    base: z.number(),
  }),
  // A new skill he read in the app and added with his click (docs/skills.md): on at once, as he read it. Its words are
  // someone else's, so it loads wrapped as untrusted; `candidate.sha256` must be the hash of what it says
  z.object({ kind: z.literal('add'), id: z.literal(''), candidate: skillCandidateWireSchema }),
  // What a new skill adds, merged into his similar skill `id` (made on the copy whose updatedAt is `base`); `sha256` is
  // the merged text's hash (mergeContentHash), so the browser saves exactly the diff he approved
  z.object({
    kind: z.literal('merge'),
    id: mirrorIdSchema,
    base: z.number(),
    candidate: skillCandidateWireSchema,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  // Back to the version replaced at `at`
  z.object({ kind: z.literal('restore'), id: mirrorIdSchema, at: z.number(), base: z.number() }),
]);
export type SkillsChange = z.infer<typeof skillsChangeSchema>;

// What "Add a skill" was given: text he pasted, a link, or files he chose (Markdown with its text, others by name)
export const SKILL_PREVIEW_FILES_MAX = 200;
export const desktopSkillPreviewRequestSchema = z.discriminatedUnion('from', [
  z.object({
    from: z.literal('text'),
    text: z
      .string()
      .min(1)
      .max(MIRROR_SKILL_BODY_MAX + 4000),
  }),
  z.object({ from: z.literal('url'), url: z.string().min(1).max(2048), name: z.string().max(100).default('') }),
  z.object({
    from: z.literal('files'),
    files: z
      .array(z.object({ path: z.string().min(1).max(300), text: z.string().max(1_000_000).optional() }))
      .min(1)
      .max(SKILL_PREVIEW_FILES_MAX),
    // A zip he chose, as base64: only its Markdown is read
    zip: z.string().max(7_000_000).optional(),
  }),
]);
export type DesktopSkillPreviewRequest = z.input<typeof desktopSkillPreviewRequestSchema>;

export const skillDiffLineSchema = z.object({ op: z.enum(['same', 'add', 'del']), text: z.string().max(4000) });
export const desktopSkillPreviewReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    type: z.literal('skill'),
    candidate: skillCandidateWireSchema,
    // What to look at twice before adding it (red flags), and the links in it to other sites
    flags: z.array(z.enum(['actions', 'credentials', 'outside_urls', 'hidden', 'override', 'long'])),
    outside: z.array(z.string().max(300)).max(20),
    // A skill he has that does something similar: Ava proposes to update it, with the diff
    similar: z
      .object({
        id: z.string(),
        name: z.string(),
        score: z.number(),
        reasons: z.array(z.enum(['same_name', 'same_site', 'similar_purpose', 'similar_text'])),
        base: z.number(),
        changed: z.boolean(),
        sha256: z.string(),
        diff: z.array(skillDiffLineSchema).max(4000),
      })
      .nullable(),
  }),
  // A link that holds several skills: he picks one
  z.object({
    ok: z.literal(true),
    type: z.literal('collection'),
    items: z.array(z.object({ name: z.string().max(200), url: z.string().max(2048) })).max(100),
  }),
]);
export type DesktopSkillPreviewReply = z.infer<typeof desktopSkillPreviewReplySchema>;

// Zero-width and direction-changing characters, and Unicode tag characters: text a reader cannot see
// eslint-disable-next-line no-misleading-character-class
const HIDDEN_CHARACTERS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;
/** Whether text carries characters a reader cannot see: an edit from the app with any is refused. */
export const hasHiddenCharacters = (text: string): boolean => HIDDEN_CHARACTERS.test(text);

/** One queued change of either kind, the push both sides speak, and the window's replies. */
function mirrorPush<M extends z.ZodType, C extends z.ZodType>(mirror: M, change: C) {
  const queued = z.object({ id: z.string().min(1).max(64), at: z.number(), change });
  return {
    queued,
    request: z.object({
      mirror: mirror.nullable(),
      ack: z.array(z.string().max(64)).max(MIRROR_CHANGES_MAX).default([]),
      failed: z
        .array(z.object({ id: z.string().max(64), message: z.string().max(300) }))
        .max(MIRROR_CHANGES_MAX)
        .default([]),
    }),
    reply: z.object({ ok: z.literal(true), changes: z.array(queued).max(MIRROR_CHANGES_MAX) }),
    read: z.object({
      ok: z.literal(true),
      mirror: mirror.nullable(),
      receivedAt: z.number().nullable(),
      pending: z.array(queued),
      failed: z.array(z.object({ at: z.number(), message: z.string().max(300) })).max(10),
    }),
  };
}
const workflowsPush = mirrorPush(workflowsMirrorSchema, workflowsChangeSchema);
const skillsPush = mirrorPush(skillsMirrorSchema, skillsChangeSchema);
export const queuedWorkflowsChangeSchema = workflowsPush.queued;
export const workflowsPushRequestSchema = workflowsPush.request;
export const workflowsPushReplySchema = workflowsPush.reply;
export const desktopWorkflowsReplySchema = workflowsPush.read;
export type QueuedWorkflowsChange = z.infer<typeof queuedWorkflowsChangeSchema>;
export type WorkflowsPushRequest = z.input<typeof workflowsPushRequestSchema>;
export type WorkflowsPushReply = z.infer<typeof workflowsPushReplySchema>;
export type DesktopWorkflowsReply = z.infer<typeof desktopWorkflowsReplySchema>;
export const queuedSkillsChangeSchema = skillsPush.queued;
export const skillsPushRequestSchema = skillsPush.request;
export const skillsPushReplySchema = skillsPush.reply;
export const desktopSkillsReplySchema = skillsPush.read;
export type QueuedSkillsChange = z.infer<typeof queuedSkillsChangeSchema>;
export type SkillsPushRequest = z.input<typeof skillsPushRequestSchema>;
export type SkillsPushReply = z.infer<typeof skillsPushReplySchema>;
export type DesktopSkillsReply = z.infer<typeof desktopSkillsReplySchema>;
export const desktopWorkflowsChangeRequestSchema = z.object({ change: workflowsChangeSchema });
export const desktopSkillsChangeRequestSchema = z.object({
  change: skillsChangeSchema,
  // His second click on an edit: what he saves becomes guidance Ava follows
  confirmed: z.boolean().default(false),
});

// ── Tasks Ava does (docs/desktop-tasks-browser.md, part 2) ─────────────────────────────────────────────────────────
// A job is work Ava does on her own, now, at a time, or again and again: one unattended turn of her loop per run, in
// Ava Brain. A job made by a turn that read outside content is only proposed: it waits for his Start click.
export const JOB_STATUSES = ['proposed', 'queued', 'running', 'done', 'failed', 'stopped'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_ORIGINS = ['app', 'chat', 'whatsapp'] as const;
export const jobTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const jobScheduleSchema = z.discriminatedUnion('kind', [
  // Once, at this time (ms)
  z.object({ kind: z.literal('once'), at: z.number().int() }),
  z.object({ kind: z.literal('daily'), time: jobTimeSchema }),
  z.object({ kind: z.literal('weekdays'), time: jobTimeSchema }),
  // 0 is Sunday
  z.object({ kind: z.literal('weekly'), day: z.number().int().min(0).max(6), time: jobTimeSchema }),
]);
export type JobSchedule = z.infer<typeof jobScheduleSchema>;
export const JOB_TITLE_MAX = 200;
export const JOB_INSTRUCTIONS_MAX = 4000;
export const JOB_RESULT_MAX = 8000;
/**
 * Why a model call or a run failed, decided by code from the HTTP status, the provider's error code and the fetch error
 * (#175). Only rate-limit, busy, unreachable and timeout pass by themselves; the rest wait for him (a key, credit, a
 * model setting) or for a change to the request, so nothing tries them again on its own.
 */
export const FAILURE_KINDS = [
  'rate-limit',
  'busy',
  'unreachable',
  'timeout',
  'quota',
  'key',
  'no-model',
  'address',
  'not-found',
  'too-long',
  'refused',
  'stopped',
  'unknown',
] as const;
export const failureKindSchema = z.enum(FAILURE_KINDS);
export type FailureKind = z.infer<typeof failureKindSchema>;
/** A failure kind in a few plain words, for the label beside a failed run. */
export const FAILURE_LABEL: Record<FailureKind, string> = {
  'rate-limit': 'Provider limiting requests',
  busy: 'Provider busy',
  unreachable: 'No connection',
  timeout: 'Took too long',
  quota: 'Out of credit',
  key: 'Key refused',
  'no-model': 'No model set',
  address: 'Wrong model address',
  'not-found': 'Model not found',
  'too-long': 'Chat too long for the model',
  refused: 'Request refused',
  stopped: 'Stopped',
  unknown: 'Unknown error',
};
export const jobRunSchema = z.object({
  id: z.number().int(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  status: z.enum(['running', 'done', 'failed', 'stopped', 'interrupted']),
  result: z.string().max(JOB_RESULT_MAX).nullable(),
  error: z.string().max(1000).nullable(),
  // Why it failed, as code classed it (#175); null for a run that did not fail or ran before classes were kept
  failure: failureKindSchema.nullable().default(null),
  // What it did, in plain words, one line each
  log: z.array(z.string().max(300)).max(60),
});
export type JobRun = z.infer<typeof jobRunSchema>;
/**
 * "Keep watching" (#434): a job that checks again every few minutes, for one of his chats, until what she was told
 * to watch for happens or the time he gave runs out (a week at most). Each check only reads; what it finds comes back
 * to the chat. After WATCH_CHECKS_MAX checks it pauses, so the cost never runs on without his Resume.
 */
export const WATCH_EVERY_MINUTES = [5, 15, 30, 60] as const;
export const WATCH_FOR_HOURS = [1, 8, 24, 72, 168] as const;
export const WATCH_LOOK_FOR_MAX = 300;
export const WATCH_CHECKS_MAX = 60;
export const jobWatchSchema = z.object({
  chatId: z.string().regex(/^dc_[a-z0-9]{8,40}$/),
  lookFor: z.string().max(WATCH_LOOK_FOR_MAX),
  everyMinutes: z.number().int().min(5).max(60),
  // When it stops watching (ms)
  until: z.number().int(),
  // Checks done since he started it or last pressed Resume
  checks: z.number().int().nonnegative(),
});
export type JobWatch = z.infer<typeof jobWatchSchema>;

export const jobSchema = z.object({
  id: z.string().regex(/^job_[A-Za-z0-9_-]{8,40}$/),
  title: z.string().max(JOB_TITLE_MAX),
  instructions: z.string().max(JOB_INSTRUCTIONS_MAX),
  origin: z.enum(JOB_ORIGINS),
  status: z.enum(JOB_STATUSES),
  schedule: jobScheduleSchema.nullable(),
  // His pause of a repeating job: it does not run until he resumes it
  paused: z.boolean(),
  // When it runs next (null: not planned)
  nextAt: z.number().nullable(),
  // Tries of the current run that failed
  attempts: z.number().int(),
  // Why it is not running yet, or why it failed, in plain words
  note: z.string().max(500).nullable(),
  // The newest result
  result: z.string().max(JOB_RESULT_MAX).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  // Where its browser tasks are said: the live card reads this conversation
  conversation: z.string().max(100),
  // How the newest run stands: notifications and the badge read this, since a repeating job goes back to queued
  lastRun: z.object({ id: z.number().int(), status: jobRunSchema.shape.status }).nullable().default(null),
  // The task on his board this job was given from: ticked done when a one-off job finishes
  taskId: z.string().max(200).nullable().default(null),
  // A watch on one of his chats (#434); null for any other job
  watch: jobWatchSchema.nullable().default(null),
});
export type Job = z.infer<typeof jobSchema>;

export const DESKTOP_JOB_ROUTES = {
  list: '/desktop/v1/jobs/list',
  get: '/desktop/v1/jobs/get',
  create: '/desktop/v1/jobs/create',
  command: '/desktop/v1/jobs/command',
  // "Keep watching" on a chat (#434): start one, and the chat's watch if any
  watch: '/desktop/v1/jobs/watch',
  watching: '/desktop/v1/jobs/watching',
} as const;
export const desktopJobWatchRequestSchema = z.object({
  requestId: requestIdSchema,
  chatId: jobWatchSchema.shape.chatId,
  lookFor: z.string().trim().min(3).max(WATCH_LOOK_FOR_MAX),
  everyMinutes: z
    .number()
    .int()
    .refine(minutes => (WATCH_EVERY_MINUTES as readonly number[]).includes(minutes)),
  forHours: z
    .number()
    .int()
    .refine(hours => (WATCH_FOR_HOURS as readonly number[]).includes(hours)),
});
export const desktopJobWatchingRequestSchema = z.object({ chatId: jobWatchSchema.shape.chatId });
export const desktopJobWatchingReplySchema = z.object({ ok: z.literal(true), job: jobSchema.nullable() });
export const desktopJobsReplySchema = z.object({
  ok: z.literal(true),
  jobs: z.array(jobSchema).max(500),
  // Whether Ava has a model to work with: without one, nothing runs
  ready: z.boolean(),
});
export type DesktopJobsReply = z.infer<typeof desktopJobsReplySchema>;
export const desktopJobGetRequestSchema = z.object({ id: jobSchema.shape.id });
export const desktopJobReplySchema = z.object({
  ok: z.literal(true),
  job: jobSchema,
  runs: z.array(jobRunSchema).max(50),
});
export type DesktopJobReply = z.infer<typeof desktopJobReplySchema>;
export const desktopJobCreateRequestSchema = z.object({
  requestId: requestIdSchema,
  title: z.string().trim().min(2).max(JOB_TITLE_MAX),
  instructions: z.string().trim().max(JOB_INSTRUCTIONS_MAX).default(''),
  // Null: now
  schedule: jobScheduleSchema.nullable(),
  // "Ava, do this" on a task of his board
  taskId: z.string().min(1).max(200).optional(),
});
export const JOB_COMMANDS = ['start', 'run', 'stop', 'retry', 'pause', 'resume', 'delete'] as const;
export const desktopJobCommandRequestSchema = z.object({
  id: jobSchema.shape.id,
  command: z.enum(JOB_COMMANDS),
});

// The Ava window's chats (docs/desktop-chat-parity.md)
export * from './chats';

// Brief answers (#44): one rule for the extension and Ava Brain
export * from './brief';

// The twin: the Twin page in the Ava window, and what the extension tells and asks it (docs/twin)
export * from './twin';
export * from './mail';

// The team (#47): rules every agent gets, routing by name, agent DMs in the Inbox
export * from './agent-dms';

// ── Today in the Ava app (docs/desktop-parity.md, Home / Today) ────────────────────────────────────────────────────
// The day in numbers Ava Brain really has: what he asked (in the app and on WhatsApp), the steps Ava took for him, her
// own tasks' runs, calls, and what waits on him now. Cost is not counted in Ava Brain, so it is not shown as a number.
export const DESKTOP_TODAY_ROUTES = { read: '/desktop/v1/today' } as const;

/**
 * The diagnostics ring (#177): what failed quietly in Ava Brain, as kinds, names code chose and counts. Never a
 * message, an address or anything read from outside.
 * - tools_cut: a connector's tools past the list's cap, which Ava never sees by name;
 * - tell_failed: a notice to him on WhatsApp (a task's result, a waiting click) that could not be sent;
 * - start_failed: a part of Ava Brain that did not start (connectors, MCP servers, the agent engine);
 * - job_stuck: a task of Ava's still running long after it should have ended (read live, not kept).
 */
export const DIAGNOSTIC_KINDS = ['tools_cut', 'tell_failed', 'start_failed', 'job_stuck'] as const;
export const diagnosticEntrySchema = z.object({
  kind: z.enum(DIAGNOSTIC_KINDS),
  name: z.string().max(120),
  detail: z.string().max(200).nullable(),
  count: z.number().int(),
  firstAt: z.number(),
  lastAt: z.number(),
});
export type DiagnosticEntry = z.infer<typeof diagnosticEntrySchema>;
export type DiagnosticKind = DiagnosticEntry['kind'];
export const DESKTOP_DIAGNOSTICS_ROUTES = {
  list: '/desktop/v1/diagnostics',
  dismiss: '/desktop/v1/diagnostics/dismiss',
  analyse: '/desktop/v1/diagnostics/analyse',
} as const;
/**
 * A finding (#192): a rule over the content-free run log says something is slow, failing or retrying. Code decides it;
 * no model. `id` is stable per rule and reason, so the same problem is one finding and one issue, not many.
 */
export const diagnosticFindingSchema = z.object({
  id: z.string().max(80),
  title: z.string().max(160),
  // Numbers and codes only
  evidence: z.string().max(400),
  fix: z.string().max(300),
});
export type DiagnosticFinding = z.infer<typeof diagnosticFindingSchema>;
// Sightings (one an hour at most) that make a finding "keeps coming back": his model may read it, Ava may file it
export const FINDING_REPEAT_MIN = 3;
const findingIssueSchema = z.object({
  number: z.number().int(),
  url: z.string().max(300),
  state: z.enum(['open', 'closed']),
});
/**
 * A finding with what Ava Brain's findings book knows of it (#192): how often it was seen (once an hour at most), his
 * model's reading when he asked for one, and the `self-report` issue filed for it. Older Brains send none of these.
 */
export const findingStateSchema = diagnosticFindingSchema.extend({
  seen: z.number().int().default(0),
  firstAt: z.number().nullable().default(null),
  analysis: z
    .object({ text: z.string().max(1500), at: z.number() })
    .nullable()
    .default(null),
  issue: findingIssueSchema.nullable().default(null),
});
export type FindingState = z.infer<typeof findingStateSchema>;
/** The weekly review (#192): each filed finding and how often it fired in the last seven days. */
export const findingReviewItemSchema = z.object({
  id: z.string().max(80),
  title: z.string().max(160),
  thisWeek: z.number().int(),
  seen: z.number().int(),
  lastAt: z.number(),
  issue: findingIssueSchema,
});
export type FindingReviewItem = z.infer<typeof findingReviewItemSchema>;
export const desktopDiagnosticsReplySchema = z.object({
  ok: z.literal(true),
  entries: z.array(diagnosticEntrySchema).max(100),
  findings: z.array(findingStateSchema).max(40).default([]),
  review: z.array(findingReviewItemSchema).max(100).default([]),
  // Ava files her own issues here (her GitHub token is connected); otherwise he opens a pre-filled page
  filesItself: z.boolean().default(false),
});
export const desktopDiagnosticsAnalyseSchema = z.object({ id: z.string().min(1).max(80) });
export const desktopDiagnosticsAnalyseReplySchema = z.object({ ok: z.literal(true), finding: findingStateSchema });
export const desktopDiagnosticsDismissSchema = z.object({
  kind: z.enum(DIAGNOSTIC_KINDS),
  name: z.string().max(120),
});

/**
 * The local run log (#179): one content-free line per model run on this Mac (model, tokens, time, outcome, steps,
 * why it was tried again), always on and never sent anywhere. Never what was asked or answered.
 */
export const RUN_KINDS = ['chat', 'whatsapp', 'job', 'agent', 'helper'] as const;
export const RUN_OUTCOMES = ['done', 'failed', 'stopped'] as const;
export const RUN_LOG_READ_MAX = 500;
export const runLogEntrySchema = z.object({
  id: z.number().int(),
  at: z.number(),
  kind: z.enum(RUN_KINDS),
  provider: z.string().max(60),
  model: z.string().max(200),
  tokensIn: z.number().int().nullable(),
  tokensOut: z.number().int().nullable(),
  ms: z.number().int(),
  outcome: z.enum(RUN_OUTCOMES),
  failure: failureKindSchema.nullable(),
  steps: z.number().int(),
  // Why the model was asked again inside the run (busy, rate-limit, unreachable), and how many times
  retries: z.number().int(),
  retryWhy: z.enum(['rate-limit', 'busy', 'unreachable']).nullable(),
});
export type RunLogEntry = z.infer<typeof runLogEntrySchema>;
export const DESKTOP_RUNS_ROUTES = { list: '/desktop/v1/runs' } as const;
export const desktopRunsRequestSchema = z.object({ limit: z.number().int().min(1).max(RUN_LOG_READ_MAX).default(200) });
export const desktopRunsReplySchema = z.object({
  ok: z.literal(true),
  runs: z.array(runLogEntrySchema).max(RUN_LOG_READ_MAX),
  // Over the runs kept (not only the ones shown)
  totals: z.object({
    runs: z.number().int(),
    failed: z.number().int(),
    tokensIn: z.number().int(),
    tokensOut: z.number().int(),
    since: z.number().nullable(),
  }),
});
export type DesktopRunsReply = z.infer<typeof desktopRunsReplySchema>;
export const desktopTodayRequestSchema = z.object({
  // Midnight where the window is, in ms; within the last 36 hours
  dayStart: z.number().int().min(0),
});
export type DesktopTodayRequest = z.infer<typeof desktopTodayRequestSchema>;
/** The last check that Ava's model still answers (#181): the free list-models call, at start-up and daily. */
export const desktopModelHealthSchema = z.object({
  answering: z.boolean(),
  // Why not, in plain words (never the provider's own)
  message: z.string().max(300),
  at: z.number(),
  provider: z.string().max(60),
});
export type DesktopModelHealth = z.infer<typeof desktopModelHealthSchema>;
export const desktopTodayReplySchema = z.object({
  ok: z.literal(true),
  // 24 hours: what he asked, Ava's steps, and whether a call ran
  hours: z.array(z.object({ asks: z.number().int(), steps: z.number().int(), call: z.boolean() })).length(24),
  asks: z.object({ app: z.number().int(), whatsapp: z.number().int() }),
  answers: z.number().int(),
  steps: z.number().int(),
  // Tools Ava used most, largest first, as shares of all steps
  tools: z.array(z.object({ name: z.string(), share: z.number() })).max(8),
  runs: z.object({ done: z.number().int(), failed: z.number().int(), other: z.number().int() }),
  calls: z.number().int(),
  callMinutes: z.number().int(),
  waiting: z.object({ approvals: z.number().int(), tasks: z.number().int() }),
  // The model's last daily check (#181); null before one, or from an older Ava Brain
  model: desktopModelHealthSchema.nullable().default(null),
  // What Ava did for him today, newest first (#434); an older Ava Brain sends none
  done: z
    .array(
      z.object({ title: z.string(), at: z.number(), status: z.enum(['done', 'open']), chatId: z.string().nullable() }),
    )
    .max(30)
    .default([]),
});
export type DesktopTodayReply = z.infer<typeof desktopTodayReplySchema>;

// Every setting's store, owner and version, and the migrations between versions (docs/settings.md)
export * from './settings-ledger';
