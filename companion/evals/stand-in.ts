import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * An offline stand-in for everything the eve agent reaches over the network: Ava Brain's internal API (profile,
 * model, tool calls) and an OpenAI-compatible model that gives scripted replies. Nothing here is real data, and
 * nothing leaves 127.0.0.1, so the evals run in CI without a key.
 */

export const PROFILE_ID = 'eval-profile';
/** Ava Brain names the agent profile in this header on every request; the evals do the same. */
export const AS_PROFILE = { 'x-avi-profile': PROFILE_ID };
export const PROFILE_MARK = 'PROFILE-MARK: answer in plain words.';

export interface ModelCall {
  system: string;
  /** user and assistant text, in order, as the model read it */
  messages: { role: string; text: string }[];
  tools: string[];
}

export interface StandIn {
  secret: string;
  url: string;
  modelCalls: ModelCall[];
  /** Tools Ava Brain was asked to run (an approval-held tool never shows up here until approved) */
  toolRuns: string[];
  close(): Promise<void>;
}

const text = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(part => (part as { text?: string }).text ?? '').join('')
      : '';

/**
 * The scripted model. After a tool result it says DONE. A message that starts with POST asks to run `gh_write`
 * (needs approval), one that starts with READ asks to run `read_file` (known safe). Anything else is answered
 * with what the model could see, so an eval can tell exactly what the saved conversation put in front of it.
 */
function scripted(messages: ModelCall['messages'], lastRole: string, lastText: string) {
  if (lastRole === 'tool') return { text: `DONE: ${lastText}` };
  const user = [...messages].reverse().find(m => m.role === 'user')?.text ?? '';
  if (user.startsWith('POST')) return { tool: { name: 'gh_write', args: { args: ['issue', 'comment', '1'] } } };
  if (user.startsWith('READ')) return { tool: { name: 'read_file', args: { path: 'notes.txt' } } };
  return { text: `SEEN ${messages.length} earlier-or-current messages. LAST: ${user}` };
}

export async function startStandIn(): Promise<StandIn> {
  const secret = randomBytes(12).toString('hex');
  const modelCalls: ModelCall[] = [];
  const toolRuns: string[] = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const path = req.url ?? '';
    if (path.startsWith('/v1/chat/completions')) {
      const request = JSON.parse(body) as {
        model: string;
        messages: { role: string; content: unknown }[];
        tools?: { function?: { name?: string } }[];
      };
      const readable = request.messages
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .map(m => ({ role: m.role, text: text(m.content) }))
        .filter(m => m.text);
      const last = request.messages[request.messages.length - 1];
      modelCalls.push({
        system: request.messages
          .filter(m => m.role === 'system')
          .map(m => text(m.content))
          .join('\n'),
        messages: readable,
        tools: (request.tools ?? []).map(tool => tool.function?.name ?? '').sort(),
      });
      const reply = scripted(readable, last?.role ?? '', text(last?.content));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      const base = { id: 'x', object: 'chat.completion.chunk', created: 1, model: request.model };
      if ('tool' in reply && reply.tool) {
        const call = {
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) },
        };
        send({
          ...base,
          choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }],
        });
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        send({
          ...base,
          choices: [{ index: 0, delta: { role: 'assistant', content: reply.text }, finish_reason: null }],
        });
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
      send({ ...base, choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
      res.end('data: [DONE]\n\n');
      return;
    }
    // Ava Brain's internal API: only with the per-run secret, as the real one
    if (req.headers.authorization !== `Bearer ${secret}`) return json(401, { ok: false });
    if (req.method === 'GET' && path === `/profiles/${PROFILE_ID}`) {
      return json(200, {
        ok: true,
        profile: {
          id: PROFILE_ID,
          name: 'Eval profile',
          instructions: PROFILE_MARK,
          tools: ['read_file', 'gh', 'gh_write'],
          mcpTools: [],
          sandbox: { network: 'none', timeoutSec: 30 },
        },
      });
    }
    if (req.method === 'GET' && path === `/models/${PROFILE_ID}`) {
      const address = server.address() as AddressInfo;
      return json(200, {
        ok: true,
        model: {
          provider: 'stand-in',
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          model: 'scripted',
          contextWindow: 32768,
        },
      });
    }
    const tool = /^\/tools\/([a-z_]+)$/.exec(path);
    if (req.method === 'POST' && tool) {
      toolRuns.push(tool[1]);
      return json(200, { ok: true, output: { ran: tool[1] } });
    }
    return json(404, { ok: false });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    secret,
    url,
    modelCalls,
    toolRuns,
    close: () => new Promise<void>(done => server.close(() => done())),
  };
}
