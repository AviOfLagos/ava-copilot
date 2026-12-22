import type { ReplyPrompt } from '../shared/lib/chat-watcher';
import type { WorkerEnv } from './handler';
import { handleSlack } from './slack';
import { handleWhatsapp } from './whatsapp-cloud';

/** Cloudflare Worker entry: POST /slack/events, GET+POST /whatsapp. Free tier; the model is Workers AI (free quota). */
const MODEL = '@cf/meta/llama-3.1-8b-instruct';

function generator(env: WorkerEnv) {
  return async (prompt: ReplyPrompt): Promise<string> => {
    if (!env.AI) throw new Error('no model');
    const result = await env.AI.run(MODEL, {
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      max_tokens: 200,
    });
    return result.response ?? '';
  };
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    const deps = { generate: generator(env) };
    if (pathname === '/slack/events' && request.method === 'POST') return handleSlack(request, env, deps);
    if (pathname === '/whatsapp' && (request.method === 'GET' || request.method === 'POST')) {
      return handleWhatsapp(request, env, deps);
    }
    return new Response('not found', { status: 404 });
  },
};
