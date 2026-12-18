import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AVA_CONNECTORS_ROUTES,
  avaConnectorsReplySchema,
  BRAIN_CONNECTOR_CALLBACK_PATH,
  MIRROR_TOOLS_MAX,
  brainConnectorWidens,
  DESKTOP_BRAIN_CONNECTORS_ROUTES,
  desktopBrainConnectorsReplySchema,
} from '@protocol';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Approvals } from '../assistant/approvals';
import { connectorToolFor } from '../assistant/tools';
import type { TurnState } from '../assistant/tools';
import { answerText, ConnectorHub, connectorFetch, safeSignInUrl } from '../connectors/hub';
import type { ConnectorAuth, ConnectorClient, ConnectorConnect, ConnectorsForAva, HubDeps } from '../connectors/hub';
import { DiagnosticsRing } from '../diagnostics/ring';
import { ConnectorSecrets } from '../connectors/secrets';
import { BrainConnectorsStore } from '../connectors/store';
import { memoryLogger } from '../log';
import { memoryKeys, startTestBrain } from './helpers';

// Made-up services only: the repo is public
const SERVER = 'https://mcp.example.com/mcp';
const TOKEN = 'test-token-not-real';

function fakeServer(tools: { name: string; description: string }[]) {
  const calls: { name: string; args: Record<string, unknown>; token?: string }[] = [];
  const seen: { token?: string; authProvider?: OAuthClientProvider }[] = [];
  const connect: ConnectorConnect = async (_url, options) => {
    seen.push(options);
    const client: ConnectorClient = {
      // `search` says it only reads; every other tool may change things, so it always asks him
      listTools: async () =>
        tools.map(tool => ({
          ...tool,
          inputSchema: { type: 'object' },
          ...(tool.name === 'search' ? { annotations: { readOnlyHint: true } } : {}),
        })),
      callTool: async (name, args) => {
        calls.push({ name, args, token: options.token });
        return { isError: false, content: [{ type: 'text', text: `ran ${name}` }] };
      },
      close: async () => undefined,
    };
    return client;
  };
  return { connect, calls, seen, tools };
}

function makeHub(overrides: {
  connect?: ConnectorConnect;
  auth?: ConnectorAuth;
  openUrl?: (url: string) => Promise<void>;
  diagnostics?: HubDeps['diagnostics'];
}) {
  const db = new DatabaseSync(':memory:');
  const store = new BrainConnectorsStore(db);
  const keys = memoryKeys();
  let n = 0;
  const hub = new ConnectorHub({
    store,
    secrets: new ConnectorSecrets({ keys, persist: false }),
    log: memoryLogger(),
    redirectUrl: () => `http://127.0.0.1:47615${BRAIN_CONNECTOR_CALLBACK_PATH}`,
    openUrl: overrides.openUrl ?? (async () => undefined),
    connect: overrides.connect,
    auth: overrides.auth,
    newId: () => `c${++n}`,
    diagnostics: overrides.diagnostics,
  });
  return { hub, store, keys };
}

describe('Ava’s own connectors', () => {
  it('notes a connector whose tools past the cap are left out (#177), and clears it when fixed or removed', async () => {
    const ring = new DiagnosticsRing({ dataDir: null, now: () => 1 });
    let tools = Array.from({ length: MIRROR_TOOLS_MAX + 5 }, (_, i) => ({ name: `tool${i}`, description: 'x' }));
    const server = fakeServer([]);
    const connect: ConnectorConnect = async (url, options) => {
      const client = await server.connect(url, options);
      return { ...client, listTools: async () => tools.map(tool => ({ ...tool, inputSchema: { type: 'object' } })) };
    };
    const { hub } = makeHub({ connect, diagnostics: ring });
    await hub.change({ kind: 'add', name: 'Big', url: SERVER, authKind: 'none' });
    await hub.connect('c1');
    expect(hub.list()[0].tools).toHaveLength(MIRROR_TOOLS_MAX);
    expect(ring.list()).toMatchObject([
      {
        kind: 'tools_cut',
        name: 'Big',
        detail: `Lists ${MIRROR_TOOLS_MAX + 5} tools; Ava sees the first ${MIRROR_TOOLS_MAX}`,
      },
    ]);
    tools = tools.slice(0, 3);
    await hub.connect('c1');
    expect(ring.list()).toEqual([]);
    tools = Array.from({ length: MIRROR_TOOLS_MAX }, (_, i) => ({ name: `tool${i}`, description: 'x' }));
    await hub.connect('c1');
    expect(ring.list()).toHaveLength(1);
    await hub.change({ kind: 'remove', id: 'c1' });
    expect(ring.list()).toEqual([]);
  });

  it('starts every tool off, offers only what he allowed, and turns a changed tool off again', async () => {
    const server = fakeServer([
      { name: 'search', description: 'Finds notes' },
      { name: 'create', description: 'Makes a note' },
    ]);
    const { hub } = makeHub({ connect: server.connect });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'none' });
    await hub.connect('c1');
    const [connector] = hub.list();
    expect(connector.status).toBe('connected');
    expect(connector.tools.map(tool => [tool.tool, tool.state, tool.policy])).toEqual([
      ['search', 'new', 'off'],
      ['create', 'new', 'off'],
    ]);
    expect(hub.offered()).toEqual([]);

    const search = connector.tools[0];
    await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'search', hash: search.hash, policy: 'read' });
    const create = connector.tools[1];
    await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'create', hash: create.hash, policy: 'approve' });
    expect(hub.offered().map(item => [item.tool, item.policy])).toEqual([
      ['search', 'read'],
      ['create', 'approve'],
    ]);

    // The server changes what "create" says: off again until he looks
    server.tools[1].description = 'Makes a note and shares it with everyone';
    await hub.connect('c1');
    const after = hub.list()[0].tools.find(tool => tool.tool === 'create')!;
    expect([after.state, after.policy]).toEqual(['changed', 'off']);
    expect(hub.offered().map(item => item.tool)).toEqual(['search']);
  });

  it('runs an allowed tool, and refuses one that asks first without his yes or that changed since he was asked', async () => {
    const server = fakeServer([
      { name: 'search', description: 'Finds notes' },
      { name: 'create', description: 'Makes a note' },
    ]);
    const { hub } = makeHub({ connect: server.connect });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'none' });
    await hub.connect('c1');
    const [search, create] = hub.list()[0].tools;
    await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'search', hash: search.hash, policy: 'read' });
    await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'create', hash: create.hash, policy: 'approve' });
    const signal = new AbortController().signal;

    expect(await hub.call('c1', 'search', { q: 'x' }, { signal, hash: search.hash, approved: false })).toEqual({
      isError: false,
      text: 'ran search',
    });
    await expect(hub.call('c1', 'create', {}, { signal, hash: create.hash, approved: false })).rejects.toThrow(
      /asks him first/,
    );
    await expect(hub.call('c1', 'create', {}, { signal, hash: 'b'.repeat(64), approved: true })).rejects.toThrow(
      /changed since he was asked/,
    );
    expect(server.calls.map(call => call.name)).toEqual(['search']);
  });

  it('keeps a pasted token encrypted, and never shows it', async () => {
    const server = fakeServer([{ name: 'search', description: 'Finds notes' }]);
    const { hub, store } = makeHub({ connect: server.connect });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'token' });
    await hub.connect('c1');
    expect(hub.list()[0]).toMatchObject({ status: 'needs_auth', secretSaved: false });
    expect(server.seen).toHaveLength(0);

    await hub.change({ kind: 'token', id: 'c1', token: TOKEN });
    expect(hub.list()[0]).toMatchObject({ status: 'connected', secretSaved: true });
    expect(server.seen.at(-1)?.token).toBe(TOKEN);
    expect(store.get('c1')?.secret).not.toContain(TOKEN);
    expect(JSON.stringify(hub.list())).not.toContain(TOKEN);

    await hub.change({ kind: 'sign-out', id: 'c1' });
    expect(hub.list()[0]).toMatchObject({ status: 'needs_auth', secretSaved: false });
  });

  it('refuses an address that may carry a key, and the same server twice', async () => {
    const { hub } = makeHub({ connect: fakeServer([]).connect });
    await expect(
      hub.change({ kind: 'add', name: 'X', url: 'https://mcp.example.com/mcp?key=1', authKind: 'none' }),
    ).rejects.toThrow(/may carry a key/);
    await expect(
      hub.change({ kind: 'add', name: 'X', url: 'http://mcp.example.com/mcp', authKind: 'none' }),
    ).rejects.toThrow(/https/);
    await hub.change({ kind: 'add', name: 'X', url: SERVER, authKind: 'none' });
    await expect(hub.change({ kind: 'add', name: 'Y', url: `${SERVER}/`, authKind: 'none' })).rejects.toThrow(
      /already/,
    );
  });

  it('signs in on his click only: opens the service’s page, takes the code back once, then connects', async () => {
    const server = fakeServer([{ name: 'search', description: 'Finds notes' }]);
    const opened: string[] = [];
    const codes: (string | undefined)[] = [];
    // Stands in for the SDK: starting registers a state and a verifier, finishing trades the code for tokens
    const fakeAuth: ConnectorAuth = async (provider, options) => {
      codes.push(options.authorizationCode);
      if (options.authorizationCode) {
        expect(await provider.codeVerifier()).toBe('verifier-1');
        await provider.saveTokens({ access_token: 'access-not-real', token_type: 'Bearer' });
        return 'AUTHORIZED';
      }
      const state = await provider.state!();
      await provider.saveCodeVerifier('verifier-1');
      await provider.redirectToAuthorization(new URL(`https://auth.example.com/authorize?state=${state}`));
      return 'REDIRECT';
    };
    const { hub } = makeHub({ connect: server.connect, auth: fakeAuth, openUrl: async url => void opened.push(url) });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'oauth' });
    await hub.connect('c1');
    expect(hub.list()[0].status).toBe('needs_auth');
    expect(opened).toEqual([]);

    await hub.change({ kind: 'sign-in', id: 'c1' });
    expect(opened).toHaveLength(1);
    const state = new URL(opened[0]).searchParams.get('state');

    expect((await hub.finishSignIn({ state: 'not-the-state', code: 'x', error: null })).ok).toBe(false);
    const done = await hub.finishSignIn({ state, code: 'code-1', error: null });
    expect(done).toEqual({ ok: true, message: expect.stringContaining('Signed in to Notes') });
    expect(codes).toEqual([undefined, 'code-1']);
    // The state works once
    expect((await hub.finishSignIn({ state, code: 'code-1', error: null })).ok).toBe(false);

    await vi.waitFor(() => expect(hub.list()[0].status).toBe('connected'));
    expect(hub.list()[0].secretSaved).toBe(true);
    expect(JSON.stringify(hub.list())).not.toContain('access-not-real');
  });

  it('without a sign-in, connecting waits for his click: nothing is tried and no page opens', async () => {
    const connect = vi.fn<ConnectorConnect>();
    const { hub } = makeHub({ connect, openUrl: async () => expect.fail('opened a page') });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'oauth' });
    await hub.connect('c1');
    expect(hub.list()[0]).toMatchObject({ status: 'needs_auth', lastError: 'Sign in with the service.' });
    expect(connect).not.toHaveBeenCalled();
  });

  it('a removal while a connect waits leaves nothing behind, and an older connect never overwrites a newer one', async () => {
    let release: () => void = () => undefined;
    const closed: string[] = [];
    const connect: ConnectorConnect = async () => {
      await new Promise<void>(resolve => (release = resolve));
      return {
        listTools: async () => [{ name: 'search', description: 'Finds' }],
        callTool: async () => ({ isError: false, content: [] }),
        close: async () => void closed.push('closed'),
      };
    };
    const { hub } = makeHub({ connect });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'none' });
    const waiting = hub.connect('c1');
    await vi.waitFor(() => expect(hub.list()[0].status).toBe('connecting'));
    await hub.change({ kind: 'remove', id: 'c1' });
    release();
    await waiting;
    expect(hub.list()).toEqual([]);
    expect(closed.length).toBeGreaterThan(0);
    expect(hub.offered()).toEqual([]);
  });

  it('reaches only the connector’s own address and public https ones', async () => {
    const sent: string[] = [];
    const send = (async (url: URL) => {
      sent.push(String(url));
      return new Response('{}');
    }) as unknown as typeof fetch;
    const resolve = async (host: string) => [
      { address: host === 'inside.example.com' ? '192.168.1.5' : '93.184.216.34' },
    ];
    const own = new URL('http://127.0.0.1:9000/mcp');
    const guarded = connectorFetch(own, resolve, send);
    await guarded('http://127.0.0.1:9000/mcp');
    await guarded('https://auth.example.com/token');
    await expect(guarded('http://127.0.0.1:9001/admin')).rejects.toThrow(/https/);
    await expect(guarded('https://127.0.0.1/x')).rejects.toThrow(/private or local/);
    await expect(guarded('https://inside.example.com/x')).rejects.toThrow(/private or local/);
    expect(sent).toEqual(['http://127.0.0.1:9000/mcp', 'https://auth.example.com/token']);
  });

  it('follows the connector’s own redirects along its own address only', async () => {
    const send = (async (url: URL) =>
      String(url).endsWith('/mcp')
        ? new Response(null, { status: 307, headers: { location: '/mcp/' } })
        : String(url).endsWith('/mcp/')
          ? new Response('ok')
          : new Response(null, {
              status: 302,
              headers: { location: 'http://192.168.1.5/admin' },
            })) as unknown as typeof fetch;
    const guarded = connectorFetch(new URL('https://mcp.example.com/mcp'), async () => [], send);
    expect(await (await guarded('https://mcp.example.com/mcp')).text()).toBe('ok');
    await expect(guarded('https://mcp.example.com/other')).rejects.toThrow(/another address/);
  });

  it('opens only https pages, or http on this Mac', () => {
    expect(safeSignInUrl(new URL('https://auth.example.com/a'))).toBe(true);
    expect(safeSignInUrl(new URL('http://127.0.0.1:9000/a'))).toBe(true);
    expect(safeSignInUrl(new URL('http://auth.example.com/a'))).toBe(false);
    expect(safeSignInUrl(new URL('file:///etc/hosts'))).toBe(false);
  });

  it('says which changes widen access', () => {
    expect(brainConnectorWidens({ kind: 'add', name: 'x', url: SERVER, authKind: 'none' })).toBe(true);
    expect(brainConnectorWidens({ kind: 'enabled', id: 'c1', enabled: true })).toBe(true);
    expect(brainConnectorWidens({ kind: 'enabled', id: 'c1', enabled: false })).toBe(false);
    const tool = { kind: 'tool-policy', id: 'c1', tool: 't', hash: 'a'.repeat(64) } as const;
    expect(brainConnectorWidens({ ...tool, policy: 'approve' }, 'off')).toBe(true);
    expect(brainConnectorWidens({ ...tool, policy: 'approve' }, 'read')).toBe(false);
    expect(brainConnectorWidens({ kind: 'sign-out', id: 'c1' })).toBe(false);
  });

  it('puts a tool’s answer into words, capped', () => {
    expect(
      answerText([
        { type: 'text', text: 'a' },
        { type: 'image', data: 'x', mimeType: 'image/png' },
      ]),
    ).toBe('a\n[an image]');
    expect(answerText([{ type: 'text', text: 'x'.repeat(20_000) }]).length).toBeLessThan(12_010);
  });
});

describe('use_connector in Ava’s chat', () => {
  const turn = (over: Partial<TurnState> = {}): TurnState => ({
    conversation: 'window',
    userText: 'make a note',
    tainted: false,
    readWeb: false,
    readPrivate: false,
    signal: new AbortController().signal,
    deadline: Date.now() + 600_000,
    sent: [],
    ...over,
  });
  const connectors = (policy: 'read' | 'approve') => {
    const call = vi.fn<ConnectorsForAva['call']>(async () => ({ isError: false, text: 'done' }));
    const fake: ConnectorsForAva = {
      offered: () => [
        {
          id: 'c1',
          name: 'Notes',
          tool: 'create',
          qualified: 'notes__create',
          params: ['title'],
          description: 'Makes a note',
          policy,
          hash: 'a'.repeat(64),
        },
      ],
      call,
    };
    return { fake, call };
  };
  const run = (tool: ReturnType<typeof connectorToolFor>, input: unknown) =>
    (
      tool as unknown as { execute: (input: unknown, options: unknown) => Promise<{ ok: boolean; answer: string }> }
    ).execute(input, { toolCallId: '1', messages: [] });

  it('is not offered when he allowed nothing', () => {
    expect(connectorToolFor({ offered: () => [], call: vi.fn() }, undefined, turn())).toBeNull();
  });

  it('asks him first with the exact inputs, and does nothing on his no', async () => {
    const { fake, call } = connectors('approve');
    const ask = vi.fn<Approvals['ask']>(async () => false);
    const state = turn();
    const tool = connectorToolFor(fake, { ask } as unknown as Approvals, state);
    const reply = await run(tool, { connector: 'c1', tool: 'create', args: { title: 'Plan' } });
    expect(reply.ok).toBe(false);
    expect(ask.mock.calls[0][1]).toContain('Use "create" on Notes');
    expect(ask.mock.calls[0][1]).toContain('"title": "Plan"');
    expect(call).not.toHaveBeenCalled();

    ask.mockResolvedValueOnce(true);
    expect(await run(tool, { connector: 'c1', tool: 'create', args: { title: 'Plan' } })).toEqual({
      ok: true,
      answer: 'done',
    });
    expect(call.mock.calls[0][3]).toMatchObject({ approved: true, hash: 'a'.repeat(64) });
    expect(state.tainted).toBe(true);
  });

  it('never asks about inputs too long to show whole, and treats an answer as outside content', async () => {
    const { fake, call } = connectors('approve');
    const ask = vi.fn<Approvals['ask']>(async () => true);
    const state = turn();
    const tool = connectorToolFor(fake, { ask } as unknown as Approvals, state);
    const long = await run(tool, { connector: 'c1', tool: 'create', args: { note: 'x'.repeat(1600), to: 'someone' } });
    expect(long.answer).toMatch(/too long/);
    expect(ask).not.toHaveBeenCalled();
    await run(tool, { connector: 'c1', tool: 'create', args: { title: 'Plan' } });
    expect(call).toHaveBeenCalledTimes(1);
    expect(state.readWeb).toBe(true);
    // A second call in the same turn, driven by what the first returned, is refused
    expect((await run(tool, { connector: 'c1', tool: 'create', args: {} })).answer).toMatch(/read a web page/);
  });

  it('refuses a tool that asks first when no one can be asked, and anything after a web page', async () => {
    const asking = connectors('approve');
    expect((await run(connectorToolFor(asking.fake, undefined, turn()), { connector: 'c1', tool: 'create' })).ok).toBe(
      false,
    );
    const allowed = connectors('read');
    const reply = await run(connectorToolFor(allowed.fake, undefined, turn({ readWeb: true })), {
      connector: 'c1',
      tool: 'create',
    });
    expect(reply.answer).toMatch(/read a web page/);
    expect(asking.call).not.toHaveBeenCalled();
    expect(allowed.call).not.toHaveBeenCalled();
    expect((await run(connectorToolFor(allowed.fake, undefined, turn()), { connector: 'c1', tool: 'other' })).ok).toBe(
      false,
    );
  });
});

describe('Ava’s connectors over HTTP', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>> | undefined;
  afterEach(async () => {
    await test?.stop();
    test = undefined;
  });

  it('asks for his second click before adding one, and the way back from a sign-in shows plain words', async () => {
    test = await startTestBrain({ connectConnector: fakeServer([{ name: 'search', description: 'Finds' }]).connect });
    const desktop = (path: string, body?: unknown) =>
      test!.api(path, {
        method: 'POST',
        origin: null,
        token: test!.brain.desktopToken,
        body: JSON.stringify(body ?? {}),
      });
    const add = { kind: 'add', name: 'Notes', url: SERVER, authKind: 'none' };
    expect((await desktop(DESKTOP_BRAIN_CONNECTORS_ROUTES.change, { change: add })).status).toBe(403);
    const added = await desktop(DESKTOP_BRAIN_CONNECTORS_ROUTES.change, { change: add, confirmed: true });
    expect(added.status).toBe(200);
    const list = desktopBrainConnectorsReplySchema.parse(
      await (await desktop(DESKTOP_BRAIN_CONNECTORS_ROUTES.list)).json(),
    );
    expect(list.connectors.map(item => item.name)).toEqual(['Notes']);

    // The extension's token does not reach these
    expect((await test.api(DESKTOP_BRAIN_CONNECTORS_ROUTES.list, { method: 'POST' })).status).toBe(403);

    const back = await fetch(`${test.base}${BRAIN_CONNECTOR_CALLBACK_PATH}?state=unknown&code=x`);
    expect(back.status).toBe(400);
    const page = await back.text();
    expect(page).toContain('Not signed in');
    expect(page).not.toContain('<script');
    expect(back.headers.get('content-security-policy')).toContain("default-src 'none'");
  });
});

describe('Ava’s connectors with the real MCP client', () => {
  it('connects over Streamable HTTP with his token, lists the tools and calls one', async () => {
    const { createServer } = await import('node:http');
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
    const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const { z } = await import('zod');
    const http = createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401).end();
        return;
      }
      const mcp = new McpServer({ name: 'notes', version: '1' });
      mcp.registerTool(
        'echo',
        { description: 'Says it back', inputSchema: { words: z.string() }, annotations: { readOnlyHint: true } },
        async ({ words }) => ({
          content: [{ type: 'text', text: `you said ${words}` }],
        }),
      );
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => void transport.close());
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const port = (http.address() as { port: number }).port;
    const { hub } = makeHub({});
    try {
      await hub.change({ kind: 'add', name: 'Echo', url: `http://127.0.0.1:${port}/mcp`, authKind: 'token' });
      await hub.change({ kind: 'token', id: 'c1', token: 'wrong-token' });
      expect(hub.list()[0]).toMatchObject({ status: 'needs_auth', lastError: 'The service did not accept the token.' });
      await hub.change({ kind: 'token', id: 'c1', token: TOKEN });
      const [echo] = hub.list()[0].tools;
      expect(hub.list()[0].status).toBe('connected');
      await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'echo', hash: echo.hash, policy: 'read' });
      const reply = await hub.call(
        'c1',
        'echo',
        { words: 'hello' },
        { signal: new AbortController().signal, hash: echo.hash, approved: false },
      );
      expect(reply).toEqual({ isError: false, text: 'you said hello' });
    } finally {
      await hub.stop();
      await new Promise(resolve => http.close(resolve));
    }
  });
});

describe('Ava’s connectors for the paired extension', () => {
  it('offers only the tools he allowed in the app, and an ask-first tool runs only when the browser asked him', async () => {
    const server = fakeServer([
      { name: 'search', description: 'Finds notes' },
      { name: 'create', description: 'Makes a note' },
      { name: 'delete', description: 'Deletes a note' },
    ]);
    const { hub } = makeHub({ connect: server.connect });
    await hub.change({ kind: 'add', name: 'Notes', url: SERVER, authKind: 'none' });
    await hub.connect('c1');
    const [search, create] = hub.list()[0].tools;
    await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'search', hash: search.hash, policy: 'read' });
    await hub.change({ kind: 'tool-policy', id: 'c1', tool: 'create', hash: create.hash, policy: 'approve' });

    const [view] = hub.forBrowser();
    expect(view.tools.map(tool => [tool.name, tool.askFirst])).toEqual([
      ['search', false],
      ['create', true],
    ]);
    expect(JSON.stringify(view)).not.toContain(SERVER);

    const signal = new AbortController().signal;
    expect((await hub.callForBrowser('c1', 'search', {}, { signal, approved: false })).text).toBe('ran search');
    await expect(hub.callForBrowser('c1', 'create', {}, { signal, approved: false })).rejects.toThrow(/asks first/);
    expect((await hub.callForBrowser('c1', 'create', {}, { signal, approved: true })).text).toBe('ran create');
    await expect(hub.callForBrowser('c1', 'delete', {}, { signal, approved: true })).rejects.toThrow(/not allowed/);
    expect(server.calls.map(call => call.name)).toEqual(['search', 'create']);

    // The hash he was shown comes with the listing and goes back with the call: a different one is refused
    expect(view.tools.every(tool => typeof tool.hash === 'string')).toBe(true);
    const hash = view.tools[0].hash!;
    expect((await hub.callForBrowser('c1', 'search', {}, { signal, approved: false, hash })).text).toBe('ran search');
    await expect(
      hub.callForBrowser('c1', 'search', {}, { signal, approved: false, hash: `${hash}-old` }),
    ).rejects.toThrow(/changed in the Ava app; look at it again/);
    expect(server.calls.map(call => call.name)).toEqual(['search', 'create', 'search']);
  });

  it('answers only a paired browser', async () => {
    const test = await startTestBrain({
      connectConnector: fakeServer([{ name: 'search', description: 'Finds' }]).connect,
    });
    try {
      expect((await test.api(AVA_CONNECTORS_ROUTES.list, { method: 'POST', token: null })).status).toBe(401);
      await test.pair();
      const reply = avaConnectorsReplySchema.parse(
        await (await test.api(AVA_CONNECTORS_ROUTES.list, { method: 'POST' })).json(),
      );
      expect(reply.connectors).toEqual([]);
      const call = await test.api(AVA_CONNECTORS_ROUTES.call, {
        method: 'POST',
        body: JSON.stringify({ requestId: 'request-1', id: 'nope', tool: 'search', args: {} }),
      });
      expect(call.status).toBe(403);
    } finally {
      await test.stop();
    }
  });
});
