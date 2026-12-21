import { createHash } from 'node:crypto';
import type { z } from 'zod';
import {
  ARTIFACT_HEADERS,
  artifactCreateRequestSchema,
  COMPANION_PROTOCOL_VERSION,
  COMPANION_ROUTES,
  cursorRequestSchema,
  ghRequestSchema,
  healthRequestSchema,
  APP_ROUTES,
  DOCKER_ROUTES,
  MEET_ROUTES,
  MEET_SAY_MAX_BODY_BYTES,
  appOpenRequestSchema,
  meetJoinRequestSchema,
  meetSayRequestSchema,
  pairRequestSchema,
  autoPairRequestSchema,
  sandboxRunRequestSchema,
  sessionAnswerRequestSchema,
  sessionCreateRequestSchema,
  sessionMessageRequestSchema,
  STUDIO_SCRIPT,
  STUDIO_STYLE,
  studioCsp,
  studioPageHtml,
  studioSessionRequestSchema,
  toolCallRequestSchema,
  workflowAckRequestSchema,
  workflowAnswerRequestSchema,
  workflowPutRequestSchema,
  workflowRunRequestSchema,
  WHATSAPP_ROUTES,
  whatsappAckRequestSchema,
  whatsappMediaRequestSchema,
  whatsappOwnerRequestSchema,
  whatsappQuietRequestSchema,
  whatsappPresenceRequestSchema,
  whatsappReactRequestSchema,
  whatsappReviseRequestSchema,
  whatsappSendRequestSchema,
  WHATSAPP_VOICE_MAX_BODY_BYTES,
  WHATSAPP_SEND_MEDIA_MAX_BODY_BYTES,
  whatsappSendMediaRequestSchema,
  whatsappFilesRequestSchema,
  whatsappFoldersRequestSchema,
  whatsappSendFileRequestSchema,
  whatsappGuestsRequestSchema,
  whatsappJoinCodesRequestSchema,
  whatsappGuestReplyRequestSchema,
  whatsappGroupsRequestSchema,
  whatsappGroupReplyRequestSchema,
  whatsappGroupAdminRequestSchema,
  whatsappOutreachRequestSchema,
  whatsappVoiceRequestSchema,
} from '@protocol';
import type { HealthReply, MacApp, SessionEvent } from '@protocol';
import type { ArtifactStore, StudioKeys } from './artifacts/store';
import type { PairingStore } from './auth/pairing';
import type { GhRunner } from './cli/gh';
import type { BrainConfig } from './config';
import { fail } from './errors';
import type { BrainServer, Route, RouteResult } from './http/server';
import { json } from './http/server';
import type { McpManager } from './mcp/manager';
import type { MeetBot } from './meet/bot';
import type { SandboxManager } from './sandbox/manager';
import type { SessionEngine } from './sessions/eve';
import type { ProfileRegistry } from './sessions/registry';
import { approvalHash, isToolName, runTool } from './sessions/tools';
import type { ApprovalLedger } from './sessions/guard';
import type { WhatsAppService } from './whatsapp/service';
import type { MacWorkflows } from './workflows/service';

export interface RouteDeps {
  config: BrainConfig;
  server: BrainServer;
  pairing: PairingStore;
  sandbox: SandboxManager;
  gh: GhRunner;
  mcp: McpManager;
  artifacts: ArtifactStore;
  studio: StudioKeys;
  workflows: MacWorkflows;
  meet: MeetBot;
  // Opens one of the apps the setup needs (open -a), never anything named by the request
  openApp: (app: MacApp) => Promise<void>;
  whatsapp: WhatsAppService;
  registry: ProfileRegistry;
  // His answers to agents' held calls, checked on every call (sessions/guard.ts)
  approvals: ApprovalLedger;
  engine: SessionEngine | null;
  startedAt: number;
  now: () => number;
}

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    fail(
      'invalid',
      `The request is not valid${issue ? ` (${issue.path.join('.') || 'body'}: ${issue.message})` : ''}.`,
    );
  }
  return parsed.data;
}

const base64Sha256 = (text: string) => createHash('sha256').update(text).digest('base64');
const STUDIO_CSP = studioCsp(base64Sha256(STUDIO_SCRIPT), base64Sha256(STUDIO_STYLE));

function html(body: string, status = 200, extra: Record<string, string> = {}): RouteResult {
  return {
    kind: 'raw',
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    },
    body,
  };
}

export function brainRoutes(deps: RouteDeps): Route[] {
  const engine = () => deps.engine ?? fail('unavailable', 'Agent sessions are off on this Mac.');

  return [
    // ── Pairing and health ──
    {
      method: 'POST',
      path: COMPANION_ROUTES.pair,
      name: 'pair',
      auth: 'pair',
      rate: 'pair',
      async handler({ body }) {
        const request = parse(pairRequestSchema, body);
        const { token, companionId } = await deps.pairing.redeem(request.code, request.client);
        return json({
          ok: true,
          token,
          companionId,
          version: deps.config.version,
          protocol: COMPANION_PROTOCOL_VERSION,
        });
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.autoPair,
      name: 'auto-pair',
      auth: 'pair',
      rate: 'pair',
      async handler({ body }) {
        if (deps.config.autoPair === false) {
          fail('forbidden', 'Automatic pairing is off on this Mac. Run `pnpm pair` in Ava Brain for a code.');
        }
        const request = parse(autoPairRequestSchema, body);
        const { token, companionId } = await deps.pairing.autoPair(request.client);
        return json({
          ok: true,
          token,
          companionId,
          version: deps.config.version,
          protocol: COMPANION_PROTOCOL_VERSION,
        });
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.unpair,
      name: 'unpair',
      auth: 'api',
      rate: 'read',
      async handler() {
        await deps.pairing.revoke();
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.health,
      name: 'health',
      auth: 'api',
      rate: 'health',
      async handler({ body }) {
        const request = parse(healthRequestSchema, body);
        const status = await deps.pairing.status();
        const reply: HealthReply = {
          ok: true,
          protocol: COMPANION_PROTOCOL_VERSION,
          version: deps.config.version,
          companionId: status.companionId,
          uptimeMs: deps.now() - deps.startedAt,
          docker: await deps.sandbox.docker(request.fresh),
          engine: deps.engine?.state() ?? { kind: 'none', state: 'off', message: null },
          mcp: deps.mcp.states(),
          workflows: deps.workflows.stats(),
        };
        return json(reply);
      },
    },

    // ── Sandbox and gh ──
    {
      method: 'POST',
      path: COMPANION_ROUTES.sandboxRun,
      name: 'sandbox.run',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 1_100_000,
      async handler({ body, signal }) {
        const request = parse(sandboxRunRequestSchema, body);
        return json(
          await deps.sandbox.run({
            profileId: request.profileId,
            command: request.command,
            policy: request.policy,
            stdin: request.stdin,
            signal,
          }),
        );
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.gh,
      name: 'gh',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      async handler({ body, signal }) {
        const request = parse(ghRequestSchema, body);
        const result = await deps.gh.run(request.args, { approved: request.approved, signal });
        return json({ ok: true, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
      },
    },

    // ── MCP tools (the companion as a connector) ──
    {
      method: 'POST',
      path: COMPANION_ROUTES.tools,
      name: 'tools.list',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, servers: deps.mcp.states(), tools: deps.mcp.tools() });
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.toolCall,
      name: 'tools.call',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 1_000_000,
      async handler({ body, signal }) {
        const request = parse(toolCallRequestSchema, body);
        // The schema requires the fingerprint: a call that names none is refused there, never run unchecked
        return json(
          await deps.mcp.callTool(request.server, request.tool, request.args, {
            fingerprint: request.fingerprint,
            signal,
          }),
        );
      },
    },

    // ── Agent sessions ──
    {
      method: 'POST',
      path: COMPANION_ROUTES.sessions,
      name: 'sessions.create',
      auth: 'api',
      rate: 'sessions',
      dedupe: true,
      maxBodyBytes: 400_000,
      async handler({ body }) {
        const request = parse(sessionCreateRequestSchema, body);
        await deps.registry.put(request.profile, request.model);
        const sessionId = await engine().create(request.profile.id, request.message);
        await deps.registry.bind(sessionId, request.profile.id);
        return json({ ok: true, sessionId });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/:id/messages`,
      name: 'sessions.message',
      auth: 'api',
      rate: 'sessions',
      dedupe: true,
      maxBodyBytes: 400_000,
      async handler({ body, params }) {
        const request = parse(sessionMessageRequestSchema, body);
        if (!deps.registry.profileOf(params.id)) fail('not_found', 'There is no such session.');
        await engine().send(params.id, request.message, request.turnPolicy);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/:id/answer`,
      name: 'sessions.answer',
      auth: 'api',
      rate: 'sessions',
      dedupe: true,
      async handler({ body, params }) {
        const request = parse(sessionAnswerRequestSchema, body);
        if (!deps.registry.profileOf(params.id)) fail('not_found', 'There is no such session.');
        // A yes counts only for a request Ava Brain saw on this session's stream, for that call's exact inputs (#437)
        const undo = deps.approvals.answered(params.id, request.approvalId, request.approved, approvalHash);
        if (request.approved && !undo) {
          fail('not_found', 'Ava Brain has not seen that request. Open the agent’s chat again, then answer it.');
        }
        try {
          await engine().answer(params.id, request.approvalId, request.approved, request.note);
        } catch (error) {
          // eve did not take the yes (already settled, or not running): it grants nothing
          undo?.();
          throw error;
        }
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/:id/cancel`,
      name: 'sessions.cancel',
      auth: 'api',
      rate: 'sessions',
      async handler({ params }) {
        if (!deps.registry.profileOf(params.id)) fail('not_found', 'There is no such session.');
        await engine().cancel(params.id);
        return json({ ok: true });
      },
    },
    // Long tasks: summarise now, or start fresh in the same session (#327). eve also compacts on its own (agent.ts)
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/:id/compact`,
      name: 'sessions.compact',
      auth: 'api',
      rate: 'sessions',
      dedupe: true,
      async handler({ params }) {
        if (!deps.registry.profileOf(params.id)) fail('not_found', 'There is no such session.');
        await engine().compact(params.id);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/:id/clear`,
      name: 'sessions.clear',
      auth: 'api',
      rate: 'sessions',
      dedupe: true,
      async handler({ params }) {
        if (!deps.registry.profileOf(params.id)) fail('not_found', 'There is no such session.');
        await engine().clear(params.id);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/:id/events`,
      name: 'sessions.events',
      auth: 'api',
      rate: 'stream',
      async handler({ body, params, signal }) {
        if (!deps.registry.profileOf(params.id)) fail('not_found', 'There is no such session.');
        const { cursor } = parse(cursorRequestSchema, body);
        const sessionId = params.id;
        // What eve holds for his click, kept so his answer can be checked against it (#437)
        const observe = (event: SessionEvent) => {
          if (event.type === 'approval.requested') {
            for (const item of event.approvals)
              deps.approvals.requested(sessionId, item.approvalId, item.callId, item.tool, item.input);
          } else if (event.type === 'approval.resolved') {
            for (const item of event.resolutions) deps.approvals.resolved(sessionId, item.approvalId);
          }
        };
        // eve calls observe on every event, the replayed ones before the cursor included
        const events = engine().events(params.id, cursor, signal, observe);
        async function* lines() {
          for await (const event of events) yield JSON.stringify(event);
        }
        return { kind: 'stream', contentType: 'application/x-ndjson', lines: lines() };
      },
    },

    // ── Routines on the Mac ──
    {
      method: 'PUT',
      path: `${COMPANION_ROUTES.workflows}/:id`,
      name: 'workflows.put',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 400_000,
      async handler({ body, params }) {
        const request = parse(workflowPutRequestSchema, body);
        if (request.workflow.id !== params.id) fail('invalid', 'The routine id does not match the address.');
        const workflow = await deps.workflows.put(request);
        return json({ ok: true, nextRunAt: workflow.nextRunAt });
      },
    },
    {
      method: 'DELETE',
      path: `${COMPANION_ROUTES.workflows}/:id`,
      name: 'workflows.delete',
      auth: 'api',
      rate: 'read',
      async handler({ params }) {
        await deps.workflows.remove(params.id);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.workflows}/:id/run`,
      name: 'workflows.run',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      async handler({ body, params }) {
        parse(workflowRunRequestSchema, body);
        return json({ ok: true, runId: await deps.workflows.runNow(params.id) });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.workflows}/runs/answer`,
      name: 'workflows.answer',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      async handler({ body }) {
        const request = parse(workflowAnswerRequestSchema, body);
        await deps.workflows.answer(request.runId, request.nodeId, request.approved);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.workflowSync,
      name: 'workflows.sync',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        return json(deps.workflows.sync(parse(cursorRequestSchema, body).cursor));
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.workflowAck,
      name: 'workflows.ack',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        const request = parse(workflowAckRequestSchema, body);
        await deps.workflows.ack(request.outboxIds);
        return json({ ok: true });
      },
    },

    // ── Artifacts and Avi Studio ──
    {
      method: 'POST',
      path: COMPANION_ROUTES.artifactList,
      name: 'artifacts.list',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, artifacts: await deps.artifacts.list() });
      },
    },
    {
      method: 'POST',
      path: COMPANION_ROUTES.artifacts,
      name: 'artifacts.create',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 26_000_000,
      async handler({ body }) {
        const request = parse(artifactCreateRequestSchema, body);
        return json({ ok: true, artifact: await deps.artifacts.create(request) });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.artifacts}/:id/open`,
      name: 'artifacts.open',
      auth: 'api',
      rate: 'studio',
      async handler({ params }) {
        if (!(await deps.artifacts.get(params.id))) fail('not_found', 'There is no such artifact.');
        const token = deps.studio.issueToken(params.id);
        return json({ ok: true, url: `${deps.server.selfOrigin}${COMPANION_ROUTES.studio}/${params.id}#${token}` });
      },
    },
    {
      method: 'GET',
      path: `${COMPANION_ROUTES.studio}/:id`,
      name: 'studio.page',
      auth: 'studio-page',
      rate: 'studio',
      async handler({ params }) {
        const artifact = await deps.artifacts.get(params.id);
        if (!artifact) return html('<!doctype html><title>Not found</title><p>There is no such artifact.</p>', 404);
        return html(studioPageHtml(artifact), 200, { 'Content-Security-Policy': STUDIO_CSP });
      },
    },
    {
      method: 'POST',
      path: `${COMPANION_ROUTES.studio}/:id/session`,
      name: 'studio.session',
      auth: 'studio-session',
      rate: 'studio',
      async handler({ body, params }) {
        const request = parse(studioSessionRequestSchema, body);
        const viewKey = deps.studio.redeem(params.id, request.token);
        if (!viewKey) fail('forbidden', 'This link has expired. Open the artifact again from Ava Copilot.');
        return json({ ok: true, viewKey });
      },
    },
    {
      method: 'GET',
      path: `${COMPANION_ROUTES.view}/:id/:key/*`,
      name: 'studio.view',
      auth: 'view',
      rate: 'view',
      async handler({ params }) {
        if (!deps.studio.checkView(params.id, params.key)) fail('not_found', 'There is nothing here.');
        const file = await deps.artifacts.readFile(params.id, params.rest);
        return {
          kind: 'raw',
          status: 200,
          headers: { ...ARTIFACT_HEADERS, 'Content-Type': file.contentType },
          body: file.body,
        };
      },
    },

    // ── Ava in a Google Meet call ──
    {
      method: 'POST',
      path: MEET_ROUTES.status,
      name: 'meet.status',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, status: deps.meet.status() });
      },
    },
    {
      method: 'POST',
      path: MEET_ROUTES.signin,
      name: 'meet.signin',
      auth: 'api',
      rate: 'run',
      async handler() {
        return json({ ok: true, status: await deps.meet.signin() });
      },
    },
    {
      method: 'POST',
      path: MEET_ROUTES.check,
      name: 'meet.check',
      auth: 'api',
      rate: 'run',
      async handler() {
        await deps.meet.checkSignedIn();
        return json({ ok: true, status: deps.meet.status() });
      },
    },
    {
      method: 'POST',
      path: DOCKER_ROUTES.start,
      name: 'docker.start',
      auth: 'api',
      rate: 'run',
      async handler() {
        return json({ ok: true, docker: await deps.sandbox.startDocker() });
      },
    },
    {
      method: 'POST',
      path: APP_ROUTES.open,
      name: 'apps.open',
      auth: 'api',
      rate: 'run',
      async handler({ body }) {
        const request = parse(appOpenRequestSchema, body);
        await deps.openApp(request.app);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: MEET_ROUTES.join,
      name: 'meet.join',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      async handler({ body }) {
        const request = parse(meetJoinRequestSchema, body);
        return json({ ok: true, status: await deps.meet.join(request.url) });
      },
    },
    {
      method: 'POST',
      path: MEET_ROUTES.say,
      name: 'meet.say',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: MEET_SAY_MAX_BODY_BYTES,
      async handler({ body }) {
        const request = parse(meetSayRequestSchema, body);
        const durationMs = await deps.meet.say(request.audio, request.meetingCode);
        return json({ ok: true, durationMs, status: deps.meet.status() });
      },
    },
    {
      // Stopping is never held back by a busy limit: it has a bucket of its own
      method: 'POST',
      path: MEET_ROUTES.stop,
      name: 'meet.stop',
      auth: 'api',
      rate: 'meetStop',
      async handler() {
        return json({ ok: true, status: await deps.meet.stop() });
      },
    },
    {
      method: 'POST',
      path: MEET_ROUTES.leave,
      name: 'meet.leave',
      auth: 'api',
      rate: 'meetStop',
      async handler() {
        return json({ ok: true, status: await deps.meet.leave() });
      },
    },

    // ── Ava on WhatsApp (the owner only; see whatsapp/service.ts) ──
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.status,
      name: 'whatsapp.status',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, status: deps.whatsapp.status() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.link,
      name: 'whatsapp.link',
      auth: 'api',
      rate: 'run',
      async handler() {
        return json({ ok: true, status: await deps.whatsapp.link() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.connect,
      name: 'whatsapp.connect',
      auth: 'api',
      rate: 'run',
      async handler() {
        return json({ ok: true, status: deps.whatsapp.startConnect() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.restart,
      name: 'whatsapp.restart',
      auth: 'api',
      rate: 'run',
      async handler() {
        return json({ ok: true, status: await deps.whatsapp.restart() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.unlink,
      name: 'whatsapp.unlink',
      auth: 'api',
      rate: 'run',
      async handler() {
        return json({ ok: true, status: await deps.whatsapp.unlink() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.owner,
      name: 'whatsapp.owner',
      auth: 'api',
      rate: 'run',
      async handler({ body }) {
        const request = parse(whatsappOwnerRequestSchema, body);
        return json({ ok: true, status: deps.whatsapp.setOwner(request.number) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.quiet,
      name: 'whatsapp.quiet',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        const request = parse(whatsappQuietRequestSchema, body);
        return json({ ok: true, status: deps.whatsapp.setQuietHours(request.quietStart, request.quietEnd) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.inbox,
      name: 'whatsapp.inbox',
      auth: 'api',
      rate: 'read',
      async handler() {
        const messages = deps.whatsapp.pull();
        const reactions = deps.whatsapp.pullReactions();
        return json({ ok: true, messages, reactions, status: deps.whatsapp.status() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.ack,
      name: 'whatsapp.ack',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        deps.whatsapp.ack(parse(whatsappAckRequestSchema, body).ids);
        return json({ ok: true });
      },
    },
    {
      // A queued message's voice note or picture (base64), or a document's text: only the owner's, only while it
      // waits, and never more than WHATSAPP_MEDIA_MAX_BYTES
      method: 'POST',
      path: WHATSAPP_ROUTES.media,
      name: 'whatsapp.media',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        return json(await deps.whatsapp.media(parse(whatsappMediaRequestSchema, body)));
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.send,
      name: 'whatsapp.send',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 40_000,
      async handler({ body }) {
        const request = parse(whatsappSendRequestSchema, body);
        const { status, messageId, duplicate } = await deps.whatsapp.send(request);
        return json({ ok: true, status, messageId, duplicate });
      },
    },
    {
      // A voice note made in the extension (Ogg/Opus), counted like any send
      method: 'POST',
      path: WHATSAPP_ROUTES.voice,
      name: 'whatsapp.voice',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: WHATSAPP_VOICE_MAX_BODY_BYTES,
      async handler({ body }) {
        const request = parse(whatsappVoiceRequestSchema, body);
        return json({ ok: true, status: await deps.whatsapp.sendVoice(request) });
      },
    },
    {
      // A picture, a short video or a file for him (#204), counted like any send
      method: 'POST',
      path: WHATSAPP_ROUTES.sendMedia,
      name: 'whatsapp.sendMedia',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: WHATSAPP_SEND_MEDIA_MAX_BODY_BYTES,
      async handler({ body }) {
        const request = parse(whatsappSendMediaRequestSchema, body);
        return json({ ok: true, status: await deps.whatsapp.sendMedia(request) });
      },
    },
    {
      // The folders of his Mac whose files Ava may send him: only the extension's settings change them
      method: 'POST',
      path: WHATSAPP_ROUTES.folders,
      name: 'whatsapp.folders',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 4000,
      async handler({ body }) {
        const request = parse(whatsappFoldersRequestSchema, body);
        return json({ ok: true, folders: deps.whatsapp.folders(request) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.files,
      name: 'whatsapp.files',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 2000,
      async handler({ body }) {
        const request = parse(whatsappFilesRequestSchema, body);
        return json({ ok: true, files: deps.whatsapp.findFiles(request) });
      },
    },
    {
      // People he let talk to Ava with a join code (#205): only the extension's settings and his own chat manage them
      method: 'POST',
      path: WHATSAPP_ROUTES.guests,
      name: 'whatsapp.guests',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 2000,
      async handler({ body }) {
        return json({ ok: true, guests: deps.whatsapp.guestList(parse(whatsappGuestsRequestSchema, body)) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.joinCodes,
      name: 'whatsapp.joinCodes',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 2000,
      async handler({ body }) {
        return json({ ok: true, codes: deps.whatsapp.joinCodes(parse(whatsappJoinCodesRequestSchema, body)) });
      },
    },
    {
      // Guests' words, apart from his: the extension answers them with words only
      method: 'POST',
      path: WHATSAPP_ROUTES.guestInbox,
      name: 'whatsapp.guestInbox',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, messages: deps.whatsapp.guestPull() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.guestAck,
      name: 'whatsapp.guestAck',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        deps.whatsapp.guestAck(parse(whatsappAckRequestSchema, body).ids);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.guestReply,
      name: 'whatsapp.guestReply',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 40_000,
      async handler({ body }) {
        const request = parse(whatsappGuestReplyRequestSchema, body);
        return json({ ok: true, status: await deps.whatsapp.guestReply(request) });
      },
    },
    {
      // Groups Ava's number is in (#20): only the extension's settings turn one on
      method: 'POST',
      path: WHATSAPP_ROUTES.groups,
      name: 'whatsapp.groups',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 2000,
      async handler({ body }) {
        return json({ ok: true, groups: await deps.whatsapp.groupList(parse(whatsappGroupsRequestSchema, body)) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.groupInbox,
      name: 'whatsapp.groupInbox',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, messages: deps.whatsapp.groupPull() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.groupAck,
      name: 'whatsapp.groupAck',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        deps.whatsapp.groupAck(parse(whatsappAckRequestSchema, body).ids);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.groupReply,
      name: 'whatsapp.groupReply',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 40_000,
      async handler({ body }) {
        const request = parse(whatsappGroupReplyRequestSchema, body);
        return json({ ok: true, status: await deps.whatsapp.groupReply(request) });
      },
    },
    {
      // Joining, leaving and running a group: the extension's settings send this only on his click
      method: 'POST',
      path: WHATSAPP_ROUTES.groupAdmin,
      name: 'whatsapp.groupAdmin',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 8000,
      async handler({ body }) {
        const request = parse(whatsappGroupAdminRequestSchema, body);
        return json({ ok: true, ...(await deps.whatsapp.groupAdmin(request)) });
      },
    },
    {
      // Someone else, on his say-so (#206): the extension sends this only after his click or his rule for them
      method: 'POST',
      path: WHATSAPP_ROUTES.outreach,
      name: 'whatsapp.outreach',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 40_000,
      async handler({ body }) {
        const request = parse(whatsappOutreachRequestSchema, body);
        return json({ ok: true, contacts: await deps.whatsapp.outreachRequest(request) });
      },
    },
    {
      // What they wrote back: for him, never answered by Ava
      method: 'POST',
      path: WHATSAPP_ROUTES.outreachInbox,
      name: 'whatsapp.outreachInbox',
      auth: 'api',
      rate: 'read',
      async handler() {
        return json({ ok: true, messages: deps.whatsapp.outreachPull() });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.outreachAck,
      name: 'whatsapp.outreachAck',
      auth: 'api',
      rate: 'read',
      async handler({ body }) {
        deps.whatsapp.outreachAck(parse(whatsappAckRequestSchema, body).ids);
        return json({ ok: true });
      },
    },
    {
      // A file found in his folders, to him; the first from a folder waits for his yes in the chat
      method: 'POST',
      path: WHATSAPP_ROUTES.sendFile,
      name: 'whatsapp.sendFile',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 4000,
      async handler({ body }) {
        const request = parse(whatsappSendFileRequestSchema, body);
        return json({ ok: true, ...(await deps.whatsapp.sendFile(request)) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.presence,
      name: 'whatsapp.presence',
      auth: 'api',
      rate: 'read',
      maxBodyBytes: 2000,
      async handler({ body }) {
        return json({ ok: true, status: await deps.whatsapp.presence(parse(whatsappPresenceRequestSchema, body)) });
      },
    },
    {
      method: 'POST',
      path: WHATSAPP_ROUTES.react,
      name: 'whatsapp.react',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 2000,
      async handler({ body }) {
        return json({ ok: true, status: await deps.whatsapp.react(parse(whatsappReactRequestSchema, body)) });
      },
    },
    {
      // Her own last message edited or deleted, when he says so
      method: 'POST',
      path: WHATSAPP_ROUTES.revise,
      name: 'whatsapp.revise',
      auth: 'api',
      rate: 'run',
      dedupe: true,
      maxBodyBytes: 40_000,
      async handler({ body }) {
        return json({ ok: true, status: await deps.whatsapp.revise(parse(whatsappReviseRequestSchema, body)) });
      },
    },

    // ── For the eve agent process only ──
    {
      method: 'GET',
      path: '/internal/profiles/:id',
      name: 'internal.profile',
      auth: 'internal',
      rate: 'internal',
      async handler({ params }) {
        const profile = deps.registry.profile(params.id);
        if (!profile) fail('not_found', 'Unknown profile.');
        return json({ ok: true, profile });
      },
    },
    {
      method: 'GET',
      path: '/internal/models/:id',
      name: 'internal.model',
      auth: 'internal',
      rate: 'internal',
      async handler({ params }) {
        const model = await deps.registry.model(params.id);
        if (!model) fail('not_found', 'Unknown profile.');
        return json({ ok: true, model });
      },
    },
    {
      method: 'POST',
      path: '/internal/tools/:name',
      name: 'internal.tool',
      auth: 'internal',
      rate: 'internal',
      maxBodyBytes: 26_000_000,
      async handler({ body, params, signal }) {
        if (!isToolName(params.name)) fail('not_found', 'Unknown tool.');
        const request = body as {
          profileId?: unknown;
          input?: unknown;
          approved?: unknown;
          sessionId?: unknown;
          callId?: unknown;
        };
        if (typeof request.profileId !== 'string') fail('invalid', 'Which profile?');
        const output = await runTool(deps, params.name, request.profileId, request.input, signal, {
          approved: request.approved === true,
          sessionId: typeof request.sessionId === 'string' ? request.sessionId : undefined,
          callId: typeof request.callId === 'string' ? request.callId : undefined,
        });
        return json({ ok: true, output });
      },
    },
  ];
}
