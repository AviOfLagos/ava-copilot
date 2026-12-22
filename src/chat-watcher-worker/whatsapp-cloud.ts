import { handleEvents, hmacHex, safeEqual } from './handler';
import type { HandlerDeps, Transport, WorkerEnv } from './handler';
import type { ChatEvent } from '../shared/lib/chat-watcher';

/** Meta signs the raw body with the app secret: `sha256=<hex>`. */
export async function verifyMeta(request: Request, body: string, env: WorkerEnv): Promise<boolean> {
  const secret = env.WHATSAPP_APP_SECRET;
  const signature = request.headers.get('x-hub-signature-256') ?? '';
  if (!secret || !signature) return false;
  return safeEqual(`sha256=${await hmacHex(secret, body)}`, signature);
}

interface MetaPayload {
  entry?: {
    changes?: {
      value?: {
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: {
          from?: string;
          id?: string;
          timestamp?: string;
          type?: string;
          text?: { body?: string };
          context?: unknown;
          group_id?: string;
        }[];
      };
    }[];
  }[];
}

/** Text messages only. In a group the chat is the group id, otherwise the sender's number. */
export function whatsappEvents(payload: MetaPayload, env: WorkerEnv): ChatEvent[] {
  const out: ChatEvent[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      for (const message of value?.messages ?? []) {
        if (message.type !== 'text' || typeof message.text?.body !== 'string' || !message.from) continue;
        const name = value?.contacts?.find(c => c.wa_id === message.from)?.profile?.name;
        out.push({
          platform: 'whatsapp-cloud',
          chatId: message.group_id ?? message.from,
          sender: name ?? message.from,
          fromSelf: message.from === env.WHATSAPP_PHONE_NUMBER_ID,
          text: message.text.body,
          time: message.timestamp ? Number(message.timestamp) * 1000 : Date.now(),
        });
      }
    }
  }
  return out;
}

function transport(env: WorkerEnv, doFetch: typeof fetch): Transport {
  const post = async (to: string, text: string, group: boolean) => {
    await doFetch(`https://graph.facebook.com/v21.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: group ? 'group' : 'individual',
        to,
        type: 'text',
        text: { body: text, preview_url: false },
      }),
    });
  };
  return {
    send: (event, text) => post(event.chatId, text, false),
    // Draft mode: WhatsApp Business has no draft box, so the suggestion stays in the Worker log for the owner
    draft: async () => undefined,
  };
}

export async function handleWhatsapp(request: Request, env: WorkerEnv, deps: HandlerDeps): Promise<Response> {
  if (request.method === 'GET') {
    const url = new URL(request.url);
    const ok =
      url.searchParams.get('hub.mode') === 'subscribe' &&
      !!env.WHATSAPP_VERIFY_TOKEN &&
      safeEqual(url.searchParams.get('hub.verify_token') ?? '', env.WHATSAPP_VERIFY_TOKEN);
    return ok
      ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 })
      : new Response('no', { status: 403 });
  }
  const body = await request.text();
  if (!(await verifyMeta(request, body, env))) return new Response('bad signature', { status: 401 });
  let payload: MetaPayload;
  try {
    payload = JSON.parse(body) as MetaPayload;
  } catch {
    return new Response('bad request', { status: 400 });
  }
  await handleEvents(whatsappEvents(payload, env), env, transport(env, deps.fetch ?? fetch), deps);
  return new Response('ok', { status: 200 });
}
