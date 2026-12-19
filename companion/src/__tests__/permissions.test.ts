import { MockLanguageModelV4 } from 'ai/test';
import { tool } from 'ai';
import type { ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Approvals } from '../assistant/approvals';
import { AvaStore } from '../assistant/store';
import { gateTools, logSummary, refusesAnyway } from '../permissions/gate';
import { PermissionsStore, RULE_TTL_MS } from '../permissions/store';

const MODEL = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };
const CHAT = 'dc_abcdefgh12';
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

type Part = Record<string, unknown>;
const textParts = (words: string, id = 't1'): Part[] => [
  { type: 'text-start', id },
  ...words.split(/(?<= )/).map(delta => ({ type: 'text-delta', id, delta })),
  { type: 'text-end', id },
];
const finish = (reason: 'stop' | 'tool-calls'): Part => ({
  type: 'finish',
  finishReason: { unified: reason, raw: reason },
  usage,
});
const toolCall = (toolName: string, input: unknown): Part => ({
  type: 'tool-call',
  toolCallId: `call-${toolName}`,
  toolName,
  input: JSON.stringify(input),
});

const stream = (parts: Part[]) => ({
  stream: new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  }),
});

// A route's JSON reply, read loosely
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

function setup() {
  const store = new AvaStore(':memory:');
  const permissions = new PermissionsStore(store.database, () => 1000);
  const told: { conversation: string; text: string }[] = [];
  const approvals = new Approvals({ tell: async (conversation, text) => void told.push({ conversation, text }) });
  const ran: string[] = [];
  const make = (name: string) =>
    tool({
      description: name,
      inputSchema: z.object({ note: z.string().optional(), name: z.string().optional(), text: z.string().optional() }),
      execute: async () => {
        ran.push(name);
        return name === 'send_whatsapp' ? { sent: true } : { ok: true };
      },
    });
  const tools: ToolSet = { recall: make('recall'), remember: make('remember'), send_whatsapp: make('send_whatsapp') };
  const turn = { conversation: CHAT, signal: new AbortController().signal, deadline: Date.now() + 5 * 60_000 };
  const gated = gateTools(tools, { permissions, approvals, turn });
  const run = (name: string, input: unknown = {}) =>
    gated[name].execute!(input as never, { toolCallId: 'c1', messages: [] } as never) as Promise<
      Record<string, unknown>
    >;
  return { permissions, approvals, told, ran, run, tools, turn };
}

describe('Permissions', () => {
  it('keeps a mode and a rule per tool; a send can be off but never always', () => {
    const { permissions } = setup();
    expect(permissions.mode()).toBe('ask');
    expect(permissions.policy('remember')).toBe('always');
    expect(permissions.policy('send_whatsapp')).toBe('ask');
    permissions.setPolicy('send_whatsapp', 'always');
    expect(permissions.policy('send_whatsapp')).toBe('ask');
    permissions.setPolicy('send_whatsapp', 'off');
    expect(permissions.policy('send_whatsapp')).toBe('off');
    permissions.setMode('read-only');
    permissions.reset();
    expect(permissions.mode()).toBe('ask');
    expect(permissions.list().find(item => item.name === 'send_whatsapp')).toMatchObject({
      policy: 'ask',
      locked: true,
    });
  });

  it('refuses a tool that is off, and anything but reading in Read-only mode, and logs it', async () => {
    const { permissions, ran, run } = setup();
    permissions.setPolicy('remember', 'off');
    expect((await run('remember', { note: 'likes tea' })).ok).toBe(false);
    permissions.setPolicy('remember', null);
    permissions.setMode('read-only');
    expect((await run('remember', { note: 'likes tea' })).ok).toBe(false);
    expect((await run('recall')).ok).toBe(true);
    expect(ran).toEqual(['recall']);
    expect(permissions.recent().map(entry => entry.outcome)).toEqual(['ran', 'read-only', 'off']);
  });

  it('asks first where he said so: once, always (remembered), or no', async () => {
    const { permissions, approvals, told, ran, run } = setup();
    permissions.setPolicy('remember', 'ask');
    const first = run('remember', { note: 'likes tea' });
    await new Promise(resolve => setTimeout(resolve, 5));
    const [ask] = approvals.pending(CHAT);
    expect(ask).toMatchObject({ canAlways: true });
    expect(ask.action).toContain('likes tea');
    expect(told).toHaveLength(1);
    expect(approvals.decide('dc_otherchat01', ask.code, 'once')).toBe(false);
    expect(approvals.decide(CHAT, ask.code, 'deny')).toBe(true);
    expect((await first).ok).toBe(false);
    const second = run('remember', { note: 'likes tea' });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(approvals.decide(CHAT, approvals.pending(CHAT)[0].code, 'always')).toBe(true);
    expect((await second).ok).toBe(true);
    // The card's Always is a rule of its own that ends (#169): the tool's own rule in Settings stays Ask first
    expect(permissions.policy('remember')).toBe('ask');
    expect(permissions.rules()).toMatchObject([{ tool: 'remember', scope: '*', expiresAt: 1000 + RULE_TTL_MS }]);
    await run('remember', { note: 'likes coffee' });
    expect(ran).toEqual(['remember', 'remember']);
    expect(permissions.recent().map(entry => entry.outcome)).toEqual(['ran', 'allowed-always', 'denied']);
    // Why each went so (#176): his rule answered the last; the two before asked him
    expect(permissions.recent().map(entry => entry.reason)).toEqual(['rule', 'asked', 'asked']);
    await run('recall');
    permissions.setPolicy('remember', 'off');
    await run('remember', { note: 'x' });
    expect(permissions.reasonCounts()).toEqual({ rule: 1, asked: 2, default: 1, off: 1 });
    expect(permissions.reasonCounts('recall')).toEqual({ default: 1 });
  });

  it('does not ask about a step the tool will refuse anyway, so no card waits on a no', async () => {
    const { permissions, approvals, tools } = setup();
    permissions.setPolicy('remember', 'ask');
    expect(refusesAnyway('forget', 'change', { tainted: true })).toBe(true);
    expect(refusesAnyway('forget', 'change', {})).toBe(false);
    expect(refusesAnyway('use_browser', 'act', { readWeb: true })).toBe(true);
    expect(refusesAnyway('use_connector', 'act', { readWeb: true })).toBe(true);
    expect(refusesAnyway('some_new_tool', 'act', { readWeb: true })).toBe(false);
    expect(refusesAnyway('remember', 'change', { tainted: true, readWeb: true })).toBe(false);
    const turn = { conversation: CHAT, signal: new AbortController().signal, deadline: Date.now() + 5 * 60_000 };
    let ranForget = 0;
    const refusing: ToolSet = {
      forget: tool({
        description: 'forget',
        inputSchema: z.object({ note: z.string().optional() }),
        execute: async () => {
          ranForget += 1;
          return { ok: true };
        },
      }),
      remember: tools.remember,
    };
    permissions.setPolicy('forget', 'ask');
    // The flag is read when the tool is called, not when the gate is built
    const live: typeof turn & { tainted?: boolean } = { ...turn };
    const gated = gateTools(refusing, { permissions, approvals, turn: live });
    live.tainted = true;
    const done = (await gated.forget.execute!(
      { note: 'tea' } as never,
      {
        toolCallId: 'c1',
        messages: [],
      } as never,
    )) as Record<string, unknown>;
    expect(done.ok).toBe(false);
    // Refused by the gate itself: the tool never ran
    expect(ranForget).toBe(0);
    expect(approvals.pending(CHAT)).toHaveLength(0);
    expect(permissions.recent()[0]).toMatchObject({ tool: 'forget', outcome: 'not-done', reason: 'tainted' });
  });

  it('lets a change go ahead in Auto-accept mode, and a run that cannot ask does nothing', async () => {
    const { permissions, tools, turn, run } = setup();
    permissions.setPolicy('remember', 'ask');
    permissions.setMode('auto');
    expect((await run('remember', { note: 'likes tea' })).ok).toBe(true);
    // Auto-accept let it through, not a rule or a default (#176)
    expect(permissions.recent()[0]).toMatchObject({ outcome: 'ran', reason: 'auto' });
    permissions.setMode('ask');
    const unattended = gateTools(tools, { permissions, turn, unattended: true });
    const options = { toolCallId: 'c2', messages: [] } as never;
    const result = (await unattended.remember.execute!({ note: 'x' } as never, options)) as Record<string, unknown>;
    expect(result.ok).toBe(false);
    expect(permissions.recent()[0].outcome).toBe('could-not-ask');
  });

  it('keeps a run nobody watches out of his browser unless he set it to Always', async () => {
    const { permissions, turn } = setup();
    let ranBrowser = 0;
    const browser: ToolSet = {
      use_browser: tool({
        description: 'use_browser',
        inputSchema: z.object({ task: z.string() }),
        execute: async () => {
          ranBrowser += 1;
          return { ok: true };
        },
      }),
    };
    const options = { toolCallId: 'c3', messages: [] } as never;
    const job = gateTools(browser, { permissions, turn, unattended: true });
    const refused = (await job.use_browser.execute!({ task: 'Open GitHub' } as never, options)) as Record<
      string,
      unknown
    >;
    expect(refused.ok).toBe(false);
    expect(String(refused.answer)).toMatch(/Settings › Permissions/);
    expect(ranBrowser).toBe(0);
    expect(permissions.recent()[0]).toMatchObject({ tool: 'use_browser', outcome: 'could-not-ask', reason: 'unattended' });
    // His own chat still hands the browser a task, as before
    const chat = gateTools(browser, { permissions, turn });
    expect(((await chat.use_browser.execute!({ task: 'Open GitHub' } as never, options)) as { ok: boolean }).ok).toBe(true);
    expect(ranBrowser).toBe(1);
    // His Always lets a job use it
    permissions.setPolicy('use_browser', 'always');
    expect(((await job.use_browser.execute!({ task: 'Open GitHub' } as never, options)) as { ok: boolean }).ok).toBe(true);
    expect(ranBrowser).toBe(2);
  });

  it('never keeps a message’s words or a number in the log', async () => {
    expect(logSummary('send_whatsapp', { name: '+15550100123', text: 'secret words' })).toBe('to a contact');
    expect(logSummary('find_contact', { query: '+15550100' })).toBe('a contact');
    const browser = logSummary('use_browser', { task: 'Reply to Ada: see you at 5, call +1 555 010 0123' });
    expect(browser).toMatch(/^task: \d+ characters$/);
    expect(logSummary('find_people', { query: '+447700900123', limit: 5 })).not.toMatch(/7700|limit: 5/);
    expect(logSummary('use_connector', { connector: 'crm', tool: 'find_1234567', input: { q: 'x' } })).toBe(
      'crm / find_…',
    );
    const { permissions, run } = setup();
    await run('send_whatsapp', { name: 'Sam', text: 'secret words' });
    await run('remember', { note: 'likes tea' });
    const entries = permissions.recent().map(entry => entry.summary);
    expect(entries.join(' ')).not.toMatch(/Sam|secret|tea/);
  });

  it('logs a tool that threw as failed, and offers no Always for inputs too long to show', async () => {
    const { permissions, approvals, turn } = setup();
    const broken = gateTools(
      {
        remember: tool({
          inputSchema: z.object({ note: z.string() }),
          execute: async (): Promise<{ ok: boolean }> => {
            throw new Error('disk');
          },
        }),
      },
      { permissions, approvals, turn },
    );
    const options = { toolCallId: 'c3', messages: [] } as never;
    await expect(broken.remember.execute!({ note: 'x' } as never, options)).rejects.toThrow('disk');
    expect(permissions.recent()[0].outcome).toBe('failed');
    permissions.setPolicy('remember', 'ask');
    const long = broken.remember.execute!({ note: 'y'.repeat(3000) } as never, options).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 5));
    const [ask] = approvals.pending(CHAT);
    // The ask's words are cut, so a card drawn from them offers no Always (the kept card shows it whole: card.test.ts)
    expect(ask.canAlways).toBe(false);
    expect(approvals.decide(CHAT, ask.code, 'always')).toBe(false);
    expect(ask.action).toContain('shortened');
    approvals.decide(CHAT, ask.code, 'deny');
    await long;
  });

  it('shows the ask on the chat and takes his click through the window’s token', async () => {
    const { startTestBrain } = await import('./helpers');
    const { DESKTOP_CHATS_ROUTES, DESKTOP_PERMISSIONS_ROUTES, DESKTOP_ROUTES } = await import('@protocol');
    const model = new MockLanguageModelV4({
      doStream: [
        stream([toolCall('remember', { note: 'He likes green tea' }), finish('tool-calls')]),
        stream([...textParts('Noted.'), finish('stop')]),
      ] as never,
    });
    const test = await startTestBrain({ assistantModelFor: () => model });
    try {
      const token = test.brain.desktopToken;
      const call = async (path: string, body: unknown) => {
        const response = await test.api(path, { method: 'POST', origin: null, token, body: JSON.stringify(body) });
        return { status: response.status, body: (await response.json()) as Body };
      };
      await call(DESKTOP_ROUTES.modelSet, { requestId: 'req-model1', model: MODEL, key: 'sk-test' });
      const set = await call(DESKTOP_PERMISSIONS_ROUTES.tool, {
        requestId: 'req-perm01',
        tool: 'remember',
        policy: 'ask',
      });
      expect(set.body.tools.find((item: { name: string }) => item.name === 'remember').policy).toBe('ask');
      const locked = await call(DESKTOP_PERMISSIONS_ROUTES.tool, {
        requestId: 'req-perm02',
        tool: 'send_whatsapp',
        policy: 'always',
      });
      expect(locked.status).toBe(400);
      await call(DESKTOP_CHATS_ROUTES.send, {
        requestId: 'req-send01',
        chatId: CHAT,
        text: 'Remember I like green tea',
      });
      let asks: { code: string; action: string; canAlways: boolean }[] = [];
      for (let i = 0; i < 50 && !asks.length; i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        const read = await call(DESKTOP_CHATS_ROUTES.live, { chatId: CHAT });
        if (!read.body.asks) throw new Error(JSON.stringify(read));
        asks = read.body.asks;
      }
      expect(asks[0]).toMatchObject({ canAlways: true });
      expect(asks[0].action).toContain('green tea');
      const decided = await call(DESKTOP_PERMISSIONS_ROUTES.decide, {
        requestId: 'req-decide1',
        chatId: CHAT,
        code: asks[0].code,
        decision: 'once',
      });
      expect(decided.body.settled).toBe(true);
      for (let i = 0; i < 50; i++) {
        const live = await call(DESKTOP_CHATS_ROUTES.live, { chatId: CHAT });
        if (!live.body.busy) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const log = await call(DESKTOP_PERMISSIONS_ROUTES.log, {});
      expect(log.body.entries[0]).toMatchObject({ tool: 'remember', outcome: 'allowed-once' });
      const read = await call(DESKTOP_PERMISSIONS_ROUTES.read, {});
      expect(read.body.mode).toBe('ask');
    } finally {
      await test.stop();
    }
  });
});
