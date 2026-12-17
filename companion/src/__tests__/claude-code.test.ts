import { chmodSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESKTOP_CLAUDE_CODE_ROUTES, DESKTOP_ROUTES, modelStatusReplySchema } from '@protocol';
import { Assistant, CLAUDE_CODE_NOTE } from '../assistant/loop';
import { Capabilities } from '../assistant/capabilities/capability';
import { AvaStore } from '../assistant/store';
import { ChatsStore } from '../chats/store';
import { AppError } from '../errors';
import { ClaudeCodeCli, ClaudeCodeError, readEvent } from '../models/claude-code';
import { claudeCodeModel, promptText } from '../models/claude-code-model';
import { memoryKeys, startTestBrain, tempDir } from './helpers';

/**
 * His Claude Code plan as a model (docs/claude-code-model.md), against a fake `claude` CLI: a small Node script that
 * answers as the real one does and writes down how it was run. No test runs the real CLI or touches an account.
 */

interface Scenario {
  version?: string;
  auth?: unknown;
  lines?: unknown[];
  exit?: number;
  stderr?: string;
}

const FAKE = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const scenario = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenario.json'), 'utf8'));
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write((scenario.version || '9.9.9') + ' (Claude Code)\\n'); process.exit(0); }
if (args[0] === 'auth') { process.stdout.write(JSON.stringify(scenario.auth || {})); process.exit(0); }
let stdin = '';
process.stdin.on('data', d => { stdin += d; });
process.stdin.on('end', () => {
  const at = args.indexOf('--system-prompt-file');
  const system = at >= 0 && fs.existsSync(args[at + 1]) ? fs.readFileSync(args[at + 1], 'utf8') : null;
  fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ args, env: Object.keys(process.env), cwd: process.cwd(), stdin, system }) + '\\n');
  for (const line of scenario.lines || []) process.stdout.write(JSON.stringify(line) + '\\n');
  if (scenario.stderr) process.stderr.write(scenario.stderr);
  process.exit(scenario.exit || 0);
});
`;

const INIT = { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'claude-sonnet-test' };
const delta = (text: string) => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
});
const RESULT = (text: string) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: text,
  usage: { input_tokens: 3, cache_read_input_tokens: 4, output_tokens: 5 },
});
const SIGNED_IN = {
  loggedIn: true,
  authMethod: 'claude.ai',
  subscriptionType: 'max',
  email: 'someone@example.test',
  orgName: 'Example Org',
};
// An hour from now, in seconds as the CLI says it
const RESETS = Math.floor(Date.now() / 1000) + 3600;
const LIMITED: Scenario = {
  auth: SIGNED_IN,
  lines: [
    INIT,
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: RESETS, rateLimitType: 'five_hour' } },
    { type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached' },
  ],
  exit: 1,
};

// Each case starts a small Node script or two; a busy machine needs longer than the default
vi.setConfig({ testTimeout: 60_000 });

let dirs: { remove: () => void }[] = [];
afterEach(() => {
  for (const dir of dirs) dir.remove();
  dirs = [];
});

function fakeCli(scenario: Scenario, env: NodeJS.ProcessEnv = { HOME: '/nonexistent-home', PATH: '' }) {
  const dir = tempDir();
  dirs.push(dir);
  const bin = join(dir.path, 'claude');
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  const set = (next: Scenario) => writeFileSync(join(dir.path, 'scenario.json'), JSON.stringify(next));
  set(scenario);
  const workDir = join(dir.path, 'work');
  const cli = new ClaudeCodeCli({ bin, workDir, env });
  const calls = () =>
    existsSync(join(dir.path, 'calls.jsonl'))
      ? readFileSync(join(dir.path, 'calls.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map(
            line =>
              JSON.parse(line) as { args: string[]; env: string[]; cwd: string; stdin: string; system: string | null },
          )
      : [];
  return { cli, calls, set, workDir };
}

async function collect(cli: ClaudeCodeCli, prompt = 'Hi'): Promise<string> {
  let text = '';
  for await (const event of cli.run({ model: 'sonnet', system: 'You are Ava.', prompt })) {
    if (event.type === 'text') text += event.text;
  }
  return text;
}

const BASE = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const baseAnswer = (words: string) => ({
  content: [{ type: 'text' as const, text: words }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
  warnings: [],
});
// The same answer as a stream, as a window chat reads it
const baseStream = (words: string) => async () => ({
  stream: new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      controller.enqueue({ type: 'text-start', id: 'b' });
      controller.enqueue({ type: 'text-delta', id: 'b', delta: words });
      controller.enqueue({ type: 'text-end', id: 'b' });
      controller.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage });
      controller.close();
    },
  }),
});
const CHAT = 'dc_abcdefgh01';

describe('the claude CLI', () => {
  it('is run with every tool, MCP server and setting off, and the prompt kept off the command line', () => {
    const args = ClaudeCodeCli.args({ model: 'opus', systemFile: '/x/prompt.txt' });
    expect(args.slice(0, 3)).toEqual(['-p', '--model', 'opus']);
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args).toContain('--no-session-persistence');
    expect(args).toContain('--disable-slash-commands');
    for (const tool of ['Bash', 'Edit', 'Write', 'Read', 'WebFetch']) expect(args).toContain(tool);
    expect(args.join(' ')).not.toMatch(/dangerously|bypassPermissions|acceptEdits|--system-prompt /);
    expect(args.at(-2)).toBe('--system-prompt-file');
  });

  it('says whether it is installed and signed in to a plan, never the account', async () => {
    const { cli, set } = fakeCli({ version: '2.3.4', auth: SIGNED_IN });
    const ready = await cli.status(true);
    expect(ready).toMatchObject({ state: 'ready', version: '2.3.4', plan: 'max' });
    expect(JSON.stringify(ready)).not.toMatch(/example|Example Org/);

    set({ auth: { loggedIn: false } });
    expect((await cli.status(true)).state).toBe('signed-out');
    set({ auth: { loggedIn: true, authMethod: 'api_key' } });
    expect((await cli.status(true)).state).toBe('not-plan');
    // Cached until it is asked afresh
    set({ auth: SIGNED_IN });
    expect((await cli.status()).state).toBe('not-plan');

    const missing = new ClaudeCodeCli({ bin: '/nonexistent/claude' });
    expect((await missing.status(true)).state).toBe('not-installed');
  });

  it('streams the answer, and gives the CLI none of Ava Brain’s environment', async () => {
    const { cli, calls, workDir } = fakeCli(
      { auth: SIGNED_IN, lines: [INIT, delta('Hel'), delta('lo.'), RESULT('Hello.')] },
      { HOME: '/nonexistent-home', PATH: '', ANTHROPIC_API_KEY: 'sk-ant-test', AVA_DESKTOP_TOKEN: 'tok-test' },
    );
    expect(await collect(cli, 'Say hello')).toBe('Hello.');
    const [run] = calls();
    expect(run.stdin).toBe('Say hello');
    expect(run.system).toBe('You are Ava.');
    expect(run.env).not.toContain('ANTHROPIC_API_KEY');
    expect(run.env).not.toContain('AVA_DESKTOP_TOKEN');
    expect(run.env).toContain('CLAUDE_CODE_DISABLE_CLAUDE_MDS');
    expect(run.cwd.endsWith('work')).toBe(true);
    // The prompt file is gone once the run ends
    expect(readdirSync(join(workDir, '.prompts'))).toEqual([]);
  });

  it('stops a run that starts with any tool or MCP server on', async () => {
    const { cli } = fakeCli({
      lines: [{ ...INIT, tools: ['Bash'] }, delta('I will run rm'), RESULT('x')],
    });
    const error = await collect(cli).catch(e => e);
    expect(error).toBeInstanceOf(ClaudeCodeError);
    expect(error.kind).toBe('tools-on');
    expect(readEvent({ ...INIT, mcp_servers: [{ name: 'x' }] })).toEqual({ kind: 'init', toolless: false });
    // Fails closed: a missing list, a skill, or a plugin that is not the CLI's own
    expect(readEvent({ type: 'system', subtype: 'init' })).toEqual({ kind: 'init', toolless: false });
    expect(readEvent({ ...INIT, skills: ['deploy'] })).toEqual({ kind: 'init', toolless: false });
    expect(readEvent({ ...INIT, plugins: [{ name: 'x', path: '/Users/x/plugin' }] })).toEqual({
      kind: 'init',
      toolless: false,
    });
    expect(readEvent({ ...INIT, plugins: [{ name: 'agents-md', path: 'builtin' }] })).toEqual({
      kind: 'init',
      toolless: true,
    });
    // Words before the CLI said its tools are off are never passed on
    const early = await collect(fakeCli({ lines: [delta('Hi'), RESULT('Hi')] }).cli).catch(e => e);
    expect(early.kind).toBe('tools-on');
    // Nor an answer that comes only as the result, with no init at all
    const bare = await collect(fakeCli({ lines: [RESULT('Hi')] }).cli).catch(e => e);
    expect(bare.kind).toBe('tools-on');
  });

  it('tells a usage limit, with its reset, from a sign-out and other failures', async () => {
    const limited = await collect(fakeCli(LIMITED).cli).catch(e => e);
    expect(limited).toMatchObject({ kind: 'limit', resetsAt: RESETS * 1000 });

    const signedOut = await collect(
      fakeCli({ lines: [INIT], stderr: 'Invalid API key · Please run /login', exit: 1 }).cli,
    ).catch(e => e);
    expect(signedOut.kind).toBe('signed-out');
    expect(signedOut.message).toContain('claude auth login');
    expect(signedOut.message).not.toContain('Invalid API key');

    const other = await collect(fakeCli({ lines: [INIT], stderr: 'boom', exit: 2 }).cli).catch(e => e);
    expect(other.kind).toBe('failed');
  });
});

describe('the Claude Code model', () => {
  it('turns the chat into one prompt, and refuses tools', async () => {
    const { system, prompt } = promptText([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello.' }] },
      { role: 'user', content: [{ type: 'text', text: 'And now?' }] },
    ]);
    expect(system).toBe('Be brief.');
    expect(prompt).toContain('<message role="assistant">\nHello.\n</message>');
    expect(prompt.endsWith('<message role="user">\nAnd now?\n</message>')).toBe(true);

    const { cli } = fakeCli({ lines: [INIT, RESULT('x')] });
    const model = claudeCodeModel({ cli, model: 'sonnet' });
    await expect(
      model.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        tools: [{ type: 'function', name: 'send', inputSchema: { type: 'object' } }],
      }),
    ).rejects.toThrow(/never given tools/);
  });
});

describe('Ava with his Claude Code plan', () => {
  const make = (scenario: Scenario, base?: MockLanguageModelV4) => {
    const fake = fakeCli(scenario);
    const store = new AvaStore(':memory:');
    const assistant = new Assistant({
      store,
      chats: new ChatsStore(store.database),
      keys: memoryKeys(),
      capabilities: new Capabilities(),
      fetch,
      claudeCode: fake.cli,
      modelFor: base ? () => base : undefined,
    });
    return { assistant, store, ...fake };
  };

  it('answers his chats in words only once he turns it on, without Ava’s tools', async () => {
    const { assistant, calls } = make({ auth: SIGNED_IN, lines: [INIT, delta('Hi Avi.'), RESULT('Hi Avi.')] });
    expect(assistant.chatReady()).toBe(false);
    assistant.setClaudeCode('opus');
    expect(assistant.chatReady()).toBe(true);
    // Agents, jobs and WhatsApp still need a model that can use Ava's tools
    expect(assistant.ready()).toBe(false);
    expect(await assistant.answer(CHAT, 'Hello')).toBe('Hi Avi.');
    const [run] = calls();
    expect(run.args.slice(0, 3)).toEqual(['-p', '--model', 'opus']);
    expect(run.system).toContain(CLAUDE_CODE_NOTE);
    expect(await assistant.claudeCodeStatus()).toMatchObject({ on: true, model: 'opus', fallback: null });

    assistant.setClaudeCode(null);
    expect(assistant.chatReady()).toBe(false);
  });

  it('is not used while the CLI is signed in with an API key, not his plan', async () => {
    const base = new MockLanguageModelV4({ doStream: baseStream('From the other model.') });
    const { assistant, calls } = make(
      { auth: { loggedIn: true, authMethod: 'api_key' }, lines: [INIT, RESULT('x')] },
      base,
    );
    await assistant.setModel(BASE, 'sk-test');
    assistant.setClaudeCode('sonnet');
    expect(await assistant.answer(CHAT, 'Hello')).toBe('From the other model.');
    expect(calls()).toEqual([]);
  });

  it('keeps Settings’ model, with Ava’s tools, for WhatsApp and her own one-line answers', async () => {
    const base = new MockLanguageModelV4({
      doGenerate: [baseAnswer('From Settings’ model.'), baseAnswer('A quick answer.')],
    });
    const { assistant, calls } = make({ auth: SIGNED_IN, lines: [INIT, RESULT('x')] }, base);
    await assistant.setModel(BASE, 'sk-test');
    assistant.setClaudeCode('sonnet');
    expect(await assistant.answer('wa:12345', 'Hello')).toBe('From Settings’ model.');
    expect(base.doGenerateCalls[0].tools?.length).toBeGreaterThan(0);
    expect(await assistant.quickAnswer('Be brief.', 'Hi')).toBe('A quick answer.');
    expect(assistant.modelKind()).toBe('cloud');
    expect(calls()).toEqual([]);
  });

  it('never runs an agent on it: those need a model that can use Ava’s tools', async () => {
    const { assistant, calls } = make({ auth: SIGNED_IN, lines: [INIT, RESULT('x')] });
    assistant.setClaudeCode('sonnet');
    const error = await assistant
      .runAgent({ conversation: 'ag:a1', name: 'Test', instructions: 'Do it', occasion: 'Now', steps: 3 })
      .catch((e: unknown) => e);
    expect(String((error as Error).message)).toMatch(/Claude Code plan answers chat only/);
    expect(calls()).toEqual([]);
  });

  it('at its usage limit, answers with his other model, says so, and keeps going there until it resets', async () => {
    let turn = 0;
    const base = new MockLanguageModelV4({
      doStream: async () => baseStream(turn++ === 0 ? 'From the other model.' : 'Again from it.')(),
    });
    const { assistant, calls } = make(LIMITED, base);
    await assistant.setModel(BASE, 'sk-test');
    assistant.setClaudeCode('sonnet');
    const first = await assistant.answer(CHAT, 'Hello');
    expect(first).toContain('Your Claude Code plan reached its usage limit, so gpt-test answered this.');
    expect(first).toContain('From the other model.');
    expect((await assistant.claudeCodeStatus()).limitUntil).toBe(RESETS * 1000);
    // The next turn goes to the other model directly: the CLI is not run again
    expect(await assistant.answer(CHAT, 'And again')).toBe('Again from it.');
    expect(calls()).toHaveLength(1);
  });

  it('at its usage limit with no other model, says plainly what to do', async () => {
    const { assistant } = make(LIMITED);
    assistant.setClaudeCode('sonnet');
    const error = await assistant.answer(CHAT, 'Hello').catch(e => e);
    expect(AppError.isInstance(error)).toBe(true);
    expect(error.message).toMatch(/usage limit.*Settings › Models/);
  });
});

describe('the app’s Claude Code switch', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());
  const desktop = (path: string, body: unknown = {}) =>
    test.api(path, { method: 'POST', origin: null, token: test.brain.desktopToken, body: JSON.stringify(body) });

  it('shows the status, refuses to turn on when the CLI is missing, and turns on when it is signed in', async () => {
    test = await startTestBrain();
    const status = modelStatusReplySchema.parse(
      await (await desktop(DESKTOP_CLAUDE_CODE_ROUTES.read, { fresh: true })).json(),
    );
    expect(status.claudeCode).toMatchObject({ state: 'not-installed', on: false });
    const refused = await desktop(DESKTOP_CLAUDE_CODE_ROUTES.set, { requestId: 'req-00001', use: 'sonnet' });
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(await refused.json())).toContain('curl -fsSL https://claude.ai/install.sh | bash');
    await test.stop();

    const { cli } = fakeCli({ auth: SIGNED_IN });
    test = await startTestBrain({ claudeCode: cli });
    const on = await desktop(DESKTOP_CLAUDE_CODE_ROUTES.set, { requestId: 'req-00002', use: 'sonnet' });
    const reply = modelStatusReplySchema.parse(await on.json());
    expect(reply).toMatchObject({
      ready: true,
      claudeCode: { state: 'ready', on: true, model: 'sonnet', plan: 'max' },
    });
    expect(JSON.stringify(reply)).not.toMatch(/example\.test|Example Org/);
  });

  async function replies(): Promise<{ kind: string; text: string }[]> {
    for (let i = 0; i < 100; i++) {
      const read = (await (await desktop(DESKTOP_ROUTES.messages, { after: 0 })).json()) as {
        replies: { kind: string; text: string }[];
      };
      if (read.replies.some(reply => reply.kind !== 'working')) return read.replies;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error('no answer');
  }

  it('streams a window chat’s answer from it, and at its limit streams the other model’s with a note', async () => {
    const fake = fakeCli({ auth: SIGNED_IN, lines: [INIT, delta('Streamed '), delta('words.'), RESULT('x')] });
    const base = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'b' });
            controller.enqueue({ type: 'text-delta', id: 'b', delta: 'Other model here.' });
            controller.enqueue({ type: 'text-end', id: 'b' });
            controller.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage });
            controller.close();
          },
        }),
      }),
    });
    test = await startTestBrain({ claudeCode: fake.cli, assistantModelFor: () => base });
    await desktop(DESKTOP_ROUTES.modelSet, { requestId: 'req-00001', model: BASE, key: 'sk-test' });
    await desktop(DESKTOP_CLAUDE_CODE_ROUTES.set, { requestId: 'req-00002', use: 'sonnet' });
    await desktop(DESKTOP_ROUTES.send, { requestId: 'req-00003', chatId: 'dc_abcdefgh12', text: 'Hello' });
    expect((await replies()).at(-1)).toMatchObject({ kind: 'answer', text: 'Streamed words.' });
    expect(base.doStreamCalls).toHaveLength(0);

    fake.set(LIMITED);
    await desktop(DESKTOP_ROUTES.send, { requestId: 'req-00004', chatId: 'dc_bbcdefgh12', text: 'Hello' });
    let last = { kind: '', text: '' };
    for (let i = 0; i < 100 && !last.text.includes('Other model here.'); i++) {
      const read = (await (await desktop(DESKTOP_ROUTES.messages, { after: 0 })).json()) as {
        replies: { kind: string; text: string }[];
      };
      last = read.replies.at(-1) ?? last;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    expect(last.kind).toBe('answer');
    expect(last.text).toContain('so gpt-test answered this');
    expect(last.text).toContain('Other model here.');
  });
});
