import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP_ROUTES, KEYS_ROUTES, keysViewReplySchema } from '@protocol';
import { KeysBridge } from '../keys/bridge';
import { KeysDesk } from '../keys/desk';
import { isAgentOff, listAgents, logActivity, parseVaultLog, readActivity, setAgentOff } from '../keys/registry';
import { createKeysServer } from '../keys/server';
import { fakeRunner, startTestBrain, tempDir } from './helpers';

// Ava Keys in the desktop app (#61): asks in the Keys view, live runs, the activity log, an off switch per agent

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  while (dirs.length) dirs.pop()!.remove();
});
const home = () => {
  const dir = tempDir();
  dirs.push(dir);
  return dir.path;
};

const VAULT_LOG = `2026-11-20T12:43:20.976Z  run     ok      fresh-reads/local  [SUPABASE_URL]  mask
2026-11-14T09:09:46.560Z  run     denied  go-solar-me/prod  [DATABASE_URL, AGENT_SECRET]  mask
not a log line`;

describe('Keys registry', () => {
  it('keeps agents seen, his off switch, and a log of names only', () => {
    const h = home();
    setAgentOff(h, 'cursor', true);
    expect(isAgentOff(h, 'cursor')).toBe(true);
    expect(listAgents(h).map(agent => [agent.name, agent.off])).toEqual([['cursor', true]]);
    setAgentOff(h, 'cursor', false);
    expect(isAgentOff(h, 'cursor')).toBe(false);
    logActivity(h, {
      at: 1,
      agent: 'claude-code',
      tool: 'run_with_secrets',
      outcome: 'ok',
      what: 'p/local: migrate',
      names: ['A'],
    });
    logActivity(h, { at: 2, agent: 'claude-code', tool: 'ask_human', outcome: 'done', what: 'Enter\u0007 the code' });
    const log = readActivity(h, 10);
    expect(log.map(entry => [entry.at, entry.action, entry.outcome])).toEqual([
      [2, 'ask_human', 'done'],
      [1, 'run_with_secrets', 'ok'],
    ]);
    expect(log[0].what).toBe('Enter  the code');
  });

  it('counts every agent as off when the off list is there but broken', () => {
    const h = home();
    expect(isAgentOff(h, 'cursor')).toBe(false);
    setAgentOff(h, 'claude-code', true);
    writeFileSync(join(h, '.ava-keys', 'agents-off.json'), '{not json');
    expect(isAgentOff(h, 'cursor')).toBe(true);
    writeFileSync(join(h, '.ava-keys', 'agents-off.json'), '[1]');
    expect(isAgentOff(h, 'cursor')).toBe(true);
  });

  it("reads offboard's own log and skips what does not read as one", () => {
    const entries = parseVaultLog(VAULT_LOG);
    expect(entries.map(entry => [entry.outcome, entry.what, entry.names])).toEqual([
      ['ok', 'fresh-reads/local', ['SUPABASE_URL']],
      ['denied', 'go-solar-me/prod', ['DATABASE_URL', 'AGENT_SECRET']],
    ]);
    expect(entries[0].source).toBe('vault');
  });
});

describe('KeysDesk', () => {
  const ask = {
    agent: 'claude-code',
    purpose: 'Enter the 2FA code',
    steps: [{ text: 'Type the code' }],
    timeoutSeconds: 60,
  };

  it('shows an ask only while the window is open, and passes his answer back once', () => {
    let now = 1_000_000;
    const desk = new KeysDesk(() => now);
    expect(desk.ask(ask).shown).toBe(false);
    desk.appSeen();
    const { id, shown } = desk.ask(ask);
    expect(shown).toBe(true);
    expect(desk.view().asks.map(item => item.purpose)).toEqual(['Enter the 2FA code']);
    expect(desk.wait(id)).toBe('pending');
    expect(desk.answer(id, 'done')).toBe(true);
    expect(desk.answer(id, 'cant')).toBe(false);
    expect(desk.wait(id)).toBe('done');
    expect(desk.view().asks).toEqual([]);
    // One not answered in time times out
    const late = desk.ask(ask).id;
    now += 61_000;
    expect(desk.wait(late)).toBe('timeout');
    expect(desk.wait('ka_unknown')).toBe('gone');
  });

  it('hands an ask back to the dialog when the window stops reading', () => {
    let now = 1_000_000;
    const desk = new KeysDesk(() => now);
    desk.appSeen();
    const { id } = desk.ask({ ...ask, timeoutSeconds: 600 });
    now += 16_000;
    expect(desk.wait(id)).toBe('gone');
    expect(desk.view().asks).toEqual([]);
  });

  it('keeps one agent from pushing the others out of the live list', () => {
    const desk = new KeysDesk(() => 0);
    desk.event({ id: 'mine', agent: 'cursor', tool: 'run_with_secrets', label: 'p/local: seed', state: 'waiting' });
    for (let i = 0; i < 40; i++) {
      desk.event({ id: `x${i}`, agent: 'noisy', tool: 'run_with_secrets', label: 'p/local: x', state: 'waiting' });
    }
    const runs = desk.view().runs;
    expect(runs.filter(run => run.agent === 'noisy')).toHaveLength(5);
    expect(runs.some(run => run.id === 'mine')).toBe(true);
  });

  it('keeps runs live while waiting, and for a while after they end', () => {
    let now = 0;
    const desk = new KeysDesk(() => now);
    desk.event({
      id: 'r1',
      agent: 'claude-code',
      tool: 'run_with_secrets',
      label: 'p/local: migrate',
      state: 'waiting',
    });
    desk.event({ id: 'r1', agent: 'claude-code', tool: 'run_with_secrets', label: 'p/local: migrate', state: 'ok' });
    expect(desk.view().runs.map(run => run.state)).toEqual(['ok']);
    now += 11 * 60_000;
    expect(desk.view().runs).toEqual([]);
  });
});

describe('Keys MCP with the app', () => {
  const connect = async (h: string, bridge: KeysBridge | null, osascript = 'Done\n') => {
    const runner = fakeRunner(call => (call.command === '/usr/bin/osascript' ? { stdout: osascript } : { stdout: '' }));
    const server = createKeysServer({
      runner,
      packageDir: h,
      nodePath: process.execPath,
      home: h,
      version: 'test',
      bridge,
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(b);
    return { client, runner };
  };
  const call = async (client: Client, name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { result, body: JSON.parse((result.content as { text: string }[])[0].text) };
  };
  const askArgs = { purpose: 'Enter the 2FA code', steps: [{ text: 'Type the code from your phone' }] };

  it('refuses an agent he switched off, before anything runs', async () => {
    const h = home();
    setAgentOff(h, 'claude-code', true);
    const { client, runner } = await connect(h, null);
    const { result, body } = await call(client, 'ask_human', askArgs);
    expect(result.isError).toBe(true);
    expect(body.message).toMatch(/switched claude-code off/);
    expect(runner.calls).toEqual([]);
    await client.close();
  });

  it('asks in the Keys view when it is open, falls back to the dialog when not, and logs both', async () => {
    const h = home();
    const asked: unknown[] = [];
    const bridge = {
      ask: async (request: unknown) => (
        asked.push(request),
        { answer: 'cant', seconds: 3, message: "Avi pressed I can't in Ava" }
      ),
      event: async () => {},
    } as unknown as KeysBridge;
    const viaApp = await connect(h, bridge);
    expect((await call(viaApp.client, 'ask_human', askArgs)).body.answer).toBe('cant');
    // The dialog was not shown; a notification was
    expect(viaApp.runner.calls.map(c => c.args[1])).not.toContainEqual(expect.stringContaining('display dialog'));
    await viaApp.client.close();
    const closed = { ask: async () => null, event: async () => {} } as unknown as KeysBridge;
    const viaDialog = await connect(h, closed);
    expect((await call(viaDialog.client, 'ask_human', askArgs)).body.answer).toBe('done');
    await viaDialog.client.close();
    expect(asked).toHaveLength(1);
    expect(readActivity(h, 10).map(entry => [entry.agent, entry.action, entry.outcome])).toEqual([
      ['claude-code', 'ask_human', 'done'],
      ['claude-code', 'ask_human', 'cant'],
    ]);
    expect(listAgents(h).map(agent => agent.name)).toEqual(['claude-code']);
  });
});

describe('Keys routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  it('take asks with the keys token only, and the app sees and answers them with its own', async () => {
    const h = home();
    test = await startTestBrain({
      home: h,
      run: fakeRunner(c => (c.args[0] === 'log' ? { stdout: VAULT_LOG } : { stdout: '' })),
    });
    const post = (path: string, token: string | null, body: unknown = {}) =>
      test.api(path, { method: 'POST', origin: null, token, body: JSON.stringify(body) });
    const keys = test.brain.keysToken;
    const app = test.brain.desktopToken;
    const ask = {
      requestId: 'req-000001',
      agent: 'claude-code',
      purpose: 'Enter the code',
      steps: [{ text: 'Type it' }],
      timeoutSeconds: 60,
    };
    // Each token opens its own routes only
    expect((await post(KEYS_ROUTES.ask, app, ask)).status).toBe(401);
    expect((await post(DESKTOP_ROUTES.keys, keys)).status).toBe(401);
    expect(
      (
        await test.api(KEYS_ROUTES.ask, {
          method: 'POST',
          origin: 'https://evil.example',
          token: keys,
          body: JSON.stringify(ask),
        })
      ).status,
    ).toBe(403);
    // The window has not looked yet: not shown
    expect(await (await post(KEYS_ROUTES.ask, keys, ask)).json()).toMatchObject({ shown: false });
    const view = keysViewReplySchema.parse(await (await post(DESKTOP_ROUTES.keys, app)).json());
    expect(view.activity.map(entry => entry.what)).toEqual(['fresh-reads/local', 'go-solar-me/prod']);
    const shown = (await (await post(KEYS_ROUTES.ask, keys, { ...ask, requestId: 'req-000002' })).json()) as {
      id: string;
      shown: boolean;
    };
    expect(shown.shown).toBe(true);
    expect(keysViewReplySchema.parse(await (await post(DESKTOP_ROUTES.keys, app)).json()).asks).toHaveLength(1);
    expect(
      (await post(DESKTOP_ROUTES.keysAnswer, app, { requestId: 'req-000003', id: shown.id, answer: 'done' })).status,
    ).toBe(200);
    expect(await (await post(KEYS_ROUTES.wait, keys, { id: shown.id })).json()).toMatchObject({ answer: 'done' });
    // His off switch
    await post(DESKTOP_ROUTES.keysAgent, app, { requestId: 'req-000004', name: 'cursor', off: true });
    expect(isAgentOff(h, 'cursor')).toBe(true);
  });

  it('the Keys process waits on an answer through the bridge', async () => {
    const h = home();
    test = await startTestBrain({ home: h });
    const post = (path: string, token: string, body: unknown = {}) =>
      test.api(path, { method: 'POST', origin: null, token, body: JSON.stringify(body) });
    await post(DESKTOP_ROUTES.keys, test.brain.desktopToken);
    const bridge = new KeysBridge({
      base: test.base,
      dataDir: test.brain.config.dataDir,
      sleep: async () => {
        const view = keysViewReplySchema.parse(await (await post(DESKTOP_ROUTES.keys, test.brain.desktopToken)).json());
        for (const ask of view.asks) {
          await post(DESKTOP_ROUTES.keysAnswer, test.brain.desktopToken, {
            requestId: `req-${ask.id}`,
            id: ask.id,
            answer: 'done',
          });
        }
      },
    });
    const result = await bridge.ask({
      agent: 'claude-code',
      purpose: 'Enter the code',
      steps: [{ text: 'Type it' }],
      timeoutSeconds: 60,
    });
    expect(result).toMatchObject({ answer: 'done' });
  });

  it('hands the ask back (null, so the dialog shows) when Ava Brain loses it, and refuses hidden characters', async () => {
    const h = home();
    test = await startTestBrain({ home: h });
    await test.api(DESKTOP_ROUTES.keys, { method: 'POST', origin: null, token: test.brain.desktopToken, body: '{}' });
    const ask = { agent: 'claude-code', purpose: 'Enter the code', steps: [{ text: 'Type it' }], timeoutSeconds: 60 };
    let clock = Date.now();
    const bridge = new KeysBridge({
      base: test.base,
      dataDir: test.brain.config.dataDir,
      now: () => clock,
      sleep: async () => {
        clock += 2000;
      },
    });
    const gone = new KeysBridge({
      base: test.base,
      dataDir: test.brain.config.dataDir,
      fetch: async (url, init) =>
        String(url).endsWith(KEYS_ROUTES.wait)
          ? new Response(JSON.stringify({ ok: true, answer: 'gone' }), { status: 200 })
          : fetch(url, init),
      sleep: async () => {},
    });
    expect(await gone.ask(ask)).toBeNull();
    expect(await bridge.ask({ ...ask, purpose: 'Enter the \u202ecode' })).toBeNull();
    const view = await test.api(DESKTOP_ROUTES.keys, {
      method: 'POST',
      origin: null,
      token: test.brain.desktopToken,
      body: '{}',
    });
    // The one with a bidi override was refused before it was shown; the other stays for the window
    expect(keysViewReplySchema.parse(await view.json()).asks.map(item => item.purpose)).toEqual(['Enter the code']);
  });
});
