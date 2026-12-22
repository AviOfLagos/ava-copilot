import { hmacHex, safeEqual } from './handler';
import type { HandlerDeps, Transport, WorkerEnv } from './handler';
import { handleEvents } from './handler';
import type { ChatEvent } from '../shared/lib/chat-watcher';

const MAX_AGE_SECONDS = 5 * 60;

/** Slack signs `v0:<timestamp>:<body>` with the signing secret. Old timestamps are refused (replay). */
export async function verifySlack(request: Request, body: string, env: WorkerEnv, nowMs: number): Promise<boolean> {
  const secret = env.SLACK_SIGNING_SECRET;
  const timestamp = request.headers.get('x-slack-request-timestamp') ?? '';
  const signature = request.headers.get('x-slack-signature') ?? '';
  if (!secret || !timestamp || !signature) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > MAX_AGE_SECONDS) return false;
  return safeEqual(`v0=${await hmacHex(secret, `v0:${timestamp}:${body}`)}`, signature);
}

interface SlackPayload {
  type?: string;
  challenge?: string;
  event?: {
    type?: string;
    subtype?: string;
    bot_id?: string;
    user?: string;
    text?: string;
    channel?: string;
    ts?: string;
  };
}

/** A channel message becomes an event; edits, bot posts and everything else are not events. */
export function slackEvent(payload: SlackPayload, env: WorkerEnv): ChatEvent | null {
  const e = payload.event;
  if (
    !e ||
    (e.type !== 'message' && e.type !== 'app_mention') ||
    e.subtype ||
    !e.channel ||
    typeof e.text !== 'string'
  ) {
    return null;
  }
  const botId = env.SLACK_BOT_USER_ID;
  return {
    platform: 'slack',
    chatId: e.channel,
    sender: e.user ?? '',
    fromSelf: Boolean(e.bot_id) || (botId !== undefined && e.user === botId),
    mentionsAva: e.type === 'app_mention' || (botId !== undefined && e.text.includes(`<@${botId}>`)),
    text: e.text.replace(botId ? new RegExp(`<@${botId}>`, 'g') : /$^/, 'Ava'),
    time: e.ts ? Math.round(Number(e.ts) * 1000) : Date.now(),
  };
}

/** Slack reads &, < and > as control characters (<!channel>, <@U...>, links): model text is escaped. */
export const escapeSlack = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function slackTransport(env: WorkerEnv, doFetch: typeof fetch, ts: (e: ChatEvent) => string | undefined): Transport {
  const post = async (channel: string, text: string, threadTs?: string) => {
    await doFetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel, text, thread_ts: threadTs, unfurl_links: false }),
    });
  };
  return {
    send: (event, text) => post(event.chatId, escapeSlack(text), ts(event)),
    // Draft mode: the suggestion goes to the owner privately, the channel sees nothing
    draft: async (event, text) => {
      if (env.SLACK_OWNER_ID)
        await post(env.SLACK_OWNER_ID, `Suggested reply for <#${event.chatId}>:\n${escapeSlack(text)}`);
    },
  };
}

export async function handleSlack(request: Request, env: WorkerEnv, deps: HandlerDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  const body = await request.text();
  if (!(await verifySlack(request, body, env, now))) return new Response('bad signature', { status: 401 });
  let payload: SlackPayload;
  try {
    payload = JSON.parse(body) as SlackPayload;
  } catch {
    return new Response('bad request', { status: 400 });
  }
  if (payload.type === 'url_verification') return new Response(payload.challenge ?? '', { status: 200 });
  // Slack retries slow answers; the retry is acknowledged and not handled twice
  if (request.headers.get('x-slack-retry-num')) return new Response('ok', { status: 200 });
  const event = slackEvent(payload, env);
  if (event) {
    const threadTs = payload.event?.ts;
    await handleEvents(
      [event],
      env,
      slackTransport(env, deps.fetch ?? fetch, () => threadTs),
      deps,
    );
  }
  return new Response('ok', { status: 200 });
}
