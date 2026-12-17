import {
  browserDoneRequestSchema,
  browserFrameRequestSchema,
  browserPullRequestSchema,
  browserRequestSettledSchema,
  browserProgressRequestSchema,
  CAPABILITY_ROUTES,
  DESKTOP_BROWSER_ROUTES,
  DESKTOP_ROUTES,
  DESKTOP_CLAUDE_CODE_ROUTES,
  desktopBrowserCommandRequestSchema,
  desktopBrowserLiveRequestSchema,
  desktopBrowserWatchRequestSchema,
  modelSetRequestSchema,
  claudeCodeCheckRequestSchema,
  claudeCodeSetRequestSchema,
} from '@protocol';
import { INSTALL_LINE, SIGN_IN_LINE } from '../models/claude-code';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { BrowserHands } from './capabilities/browser';
import type { BrowserFrames } from './capabilities/browser-frames';
import type { Capabilities } from './capabilities/capability';
import type { BrowserRequests } from '../interactions/browser';
import type { Assistant } from './loop';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

/**
 * Ava's own loop (D7a): the window reads and sets the model (auth 'desktop'; the key goes to the Keychain and is never
 * sent back), and the paired extension pulls browser tasks and answers them (auth 'api').
 */
export function assistantRoutes(deps: {
  assistant: Assistant;
  capabilities: Capabilities;
  browser: BrowserHands;
  browserFrames?: BrowserFrames;
  browserRequests?: Pick<BrowserRequests, 'settled'>;
}): Route[] {
  const status = async (fresh = false) => ({
    ok: true,
    ...deps.assistant.model(),
    ready: deps.assistant.chatReady(),
    capabilities: deps.capabilities.list().map(item => ({ id: item.id, label: item.label, ...item.status() })),
    claudeCode: await deps.assistant.claudeCodeStatus(fresh),
  });
  return [
    {
      method: 'POST',
      path: DESKTOP_ROUTES.model,
      name: 'desktop.model',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        // Read the kept key once, so "kept" here means the Keychain has it now (#349)
        await deps.assistant.modelKey().catch(() => null);
        return json(await status());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.modelSet,
      name: 'desktop.modelSet',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const request = parse(modelSetRequestSchema, body);
        if (request.model) await deps.assistant.setModel(request.model, request.key?.trim() || null);
        else await deps.assistant.clearModel();
        return json(await status());
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CLAUDE_CODE_ROUTES.read,
      name: 'desktop.claudeCode',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(claudeCodeCheckRequestSchema, body ?? {});
        return json(await status(Boolean(request.fresh)));
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CLAUDE_CODE_ROUTES.set,
      name: 'desktop.claudeCodeSet',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const request = parse(claudeCodeSetRequestSchema, body);
        if (request.use) {
          // Turned on only when the CLI is here and signed in to a plan, checked now
          const seen = await deps.assistant.claudeCodeStatus(true);
          if (seen.state === 'not-installed')
            fail('unavailable', `Claude Code is not installed. Open Terminal and run: ${INSTALL_LINE}`);
          if (seen.state === 'signed-out')
            fail('unavailable', `Claude Code is not signed in. Open Terminal and run: ${SIGN_IN_LINE}`);
          if (seen.state === 'not-plan')
            fail(
              'unavailable',
              `Claude Code is signed in with an API key, not your plan. Open Terminal and run: ${SIGN_IN_LINE}`,
            );
        }
        deps.assistant.setClaudeCode(request.use);
        return json(await status());
      },
    },
    {
      method: 'POST',
      path: CAPABILITY_ROUTES.browserPull,
      name: 'capabilities.browserPull',
      auth: 'api',
      rate: 'desktop',
      async handler({ body }) {
        // An older extension sends nothing: it takes no answers
        const can = browserPullRequestSchema.safeParse(body ?? {});
        return json({ ok: true, ...deps.browser.pull(can.success ? can.data : {}) });
      },
    },
    {
      method: 'POST',
      path: CAPABILITY_ROUTES.browserDone,
      name: 'capabilities.browserDone',
      auth: 'api',
      rate: 'desktop',
      dedupe: false,
      // 20,000 characters may be 4 bytes each, and JSON escapes make some 6
      maxBodyBytes: 170_000,
      async handler({ body }) {
        const request = parse(browserDoneRequestSchema, body);
        return json({
          ok: true,
          kept: deps.browser.done(request.id, {
            ok: request.ok,
            answer: request.answer,
            waiting: request.waiting,
            request: request.request,
          }),
        });
      },
    },
    {
      method: 'POST',
      path: CAPABILITY_ROUTES.browserProgress,
      name: 'capabilities.browserProgress',
      auth: 'api',
      rate: 'browserLive',
      dedupe: false,
      // Up to 10 tasks, each with a small picture of its page
      maxBodyBytes: 1_400_000,
      async handler({ body }) {
        deps.browser.progress(parse(browserProgressRequestSchema, body).items);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_BROWSER_ROUTES.live,
      name: 'desktop.browserLive',
      auth: 'desktop',
      rate: 'browserLive',
      async handler({ body }) {
        const { conversation, have } = parse(desktopBrowserLiveRequestSchema, body);
        let ended: ReturnType<BrowserFrames['forChat']> = [];
        try {
          ended = deps.browserFrames?.forChat(conversation) ?? [];
        } catch {
          // The cards of ended tasks are a nicety: the live card never waits on them
        }
        return json({
          ok: true,
          connected: deps.browser.connected(),
          needed: deps.browser.needed(conversation),
          tasks: deps.browser.live(conversation, have),
          ended,
        });
      },
    },
    {
      method: 'POST',
      path: CAPABILITY_ROUTES.browserRequestSettled,
      name: 'capabilities.browserRequestSettled',
      auth: 'api',
      rate: 'desktop',
      dedupe: false,
      async handler({ body }) {
        const request = parse(browserRequestSettledSchema, body);
        deps.browser.answerSettled(request.id, request.requestId);
        deps.browserRequests?.settled(request.id, request.requestId, request.outcome);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: CAPABILITY_ROUTES.browserFrame,
      name: 'capabilities.browserFrame',
      auth: 'api',
      rate: 'browserFrames',
      dedupe: false,
      maxBodyBytes: 260_000,
      async handler({ body }) {
        const request = parse(browserFrameRequestSchema, body);
        return json({ ok: true, watched: deps.browser.frame(request.id, request.frame) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_BROWSER_ROUTES.watch,
      name: 'desktop.browserWatch',
      auth: 'desktop',
      rate: 'browserFrames',
      dedupe: false,
      async handler({ body }) {
        return json({ ok: true, found: deps.browser.watch(parse(desktopBrowserWatchRequestSchema, body).id) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_BROWSER_ROUTES.command,
      name: 'desktop.browserCommand',
      auth: 'desktop',
      rate: 'browserLive',
      async handler({ body }) {
        const request = parse(desktopBrowserCommandRequestSchema, body);
        return json({ ok: true, found: deps.browser.command(request.id, request.command) });
      },
    },
  ];
}
