import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sessionEventSchema } from '@protocol';
import type { SessionEvent } from '@protocol';
import { EveStreamMapper, PER_LINE, ndjson } from '../sessions/events';
import { EveEngine } from '../sessions/eve';
import type { EngineState, SessionEngine } from '../sessions/eve';
import agent from '../../agent/agent';
import { dockerUp, fakeRunner, startTestBrain } from './helpers';

// Recorded from a real eve 1.6.1 session (stream version 27): a tool call held for approval, approved, then answered
const recordedLines = () =>
  readFileSync(join(import.meta.dirname, 'fixtures', 'eve-v27-approval.ndjson'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as unknown);

const mapAll = (lines: unknown[]) => {
  const mapper = new EveStreamMapper();
  return lines.flatMap((line, at) => mapper.map(line, at));
};

describe('EveStreamMapper', () => {
  it('turns a recorded approval session into protocol events, each at its own position', () => {
    const events = mapAll(recordedLines());
    for (const event of events) expect(sessionEventSchema.safeParse(event).success).toBe(true);
    expect(events.map(event => event.type)).toEqual([
      'session.started',
      'turn.started',
      'message.delta',
      'message',
      'tool.called',
      'approval.requested',
      'turn.waiting',
      'approval.resolved',
      'tool.result',
      'message.delta',
      // A merged delta names only its part: the mapper remembers its turn
      'message.delta',
      'message',
      'turn.completed',
      'session.idle',
    ]);
    expect(events.find(event => event.type === 'approval.requested')).toMatchObject({
      turnId: 'turn_0',
      approvals: [
        {
          callId: 'call_1',
          tool: 'mcp_call',
          input: { server: 'echo', tool: 'save_note', args: { note: 'hello' } },
          prompt: 'Approve Mcp call?',
        },
      ],
    });
    expect(events.find(event => event.type === 'approval.resolved')).toMatchObject({
      resolutions: [{ outcome: 'accepted' }],
    });
    // A settled call names only its id: the tool comes from its request
    expect(events.find(event => event.type === 'tool.result')).toMatchObject({
      callId: 'call_1',
      tool: 'mcp_call',
      output: { saved: 'saved 5 characters' },
      status: 'completed',
    });
    const messages = events.filter(event => event.type === 'message');
    expect(messages.map(event => event.final)).toEqual([false, true]);
    expect(messages[1]).toMatchObject({ text: 'TOOL RESULT: {"saved":"saved 5 characters"}' });
    // Usage from both model runs of the turn
    expect(events.find(event => event.type === 'turn.completed')).toMatchObject({
      usage: { inputTokens: 6, outputTokens: 4 },
    });
    const indexes = events.map(event => event.index);
    expect(new Set(indexes).size).toBe(indexes.length);
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
    // Two events from one stored line keep their order inside it
    const waiting = events.find(event => event.type === 'turn.waiting');
    expect(waiting?.index).toBe(10 * PER_LINE);
  });

  it('skips what the extension does not need, transport records, and anything malformed', () => {
    const mapper = new EveStreamMapper();
    expect(mapper.map({ $eve: 'heartbeat' }, 0)).toEqual([]);
    expect(mapper.map(null, 0)).toEqual([]);
    expect(
      mapper.map(
        {
          at: 'x',
          facts: [
            { type: 'model.started', data: {} },
            { type: 'brand.new', data: {} },
          ],
        },
        1,
      ),
    ).toEqual([]);
    // Reasoning is not shown
    expect(
      mapper.map(
        {
          progress: {
            type: 'content.delta',
            scope: { turnId: 't' },
            data: { partId: 'p', kind: 'reasoning', delta: 'hm' },
          },
        },
        2,
      ),
    ).toEqual([]);
    expect(
      mapper.map(
        {
          at: 'x',
          facts: [
            {
              type: 'turn.settled',
              scope: { turnId: 't' },
              data: { turnId: 't', outcome: 'failed', error: { code: 'TURN_FAILED', message: 'boom' } },
            },
          ],
        },
        3,
      ),
    ).toEqual([{ type: 'turn.failed', index: 3 * PER_LINE, turnId: 't', message: 'boom' }]);
    expect(
      mapper.map(
        {
          at: 'x',
          facts: [{ type: 'turn.settled', scope: { turnId: 'u' }, data: { turnId: 'u', outcome: 'cancelled' } }],
        },
        4,
      ),
    ).toEqual([{ type: 'turn.cancelled', index: 4 * PER_LINE, turnId: 'u' }]);
    expect(
      mapper.map(
        {
          at: 'x',
          facts: [{ type: 'session.ended', data: { outcome: 'failed', error: { code: 'session_stranded' } } }],
        },
        5,
      ),
    ).toEqual([{ type: 'session.ended', index: 5 * PER_LINE, reason: 'session_stranded' }]);
  });
  it('hides the settle of a hidden call, and says idle once when several deliveries settle', () => {
    const mapper = new EveStreamMapper();
    const facts = (...list: unknown[]) => ({ at: 'x', facts: list });
    mapper.map(facts({ type: 'turn.started', scope: { turnId: 't' }, data: { turnId: 't' } }), 0);
    expect(
      mapper.map(
        facts(
          {
            type: 'call.requested',
            scope: { turnId: 't' },
            data: { callId: 'c', capability: { kind: 'control', name: 'eve__task_wait' }, input: {} },
          },
          { type: 'call.settled', scope: { turnId: 't' }, data: { callId: 'c', outcome: 'completed', output: {} } },
        ),
        1,
      ),
    ).toEqual([]);
    const ended = mapper.map(
      facts(
        { type: 'turn.settled', scope: { turnId: 't' }, data: { turnId: 't', outcome: 'completed' } },
        { type: 'delivery.settled', data: { deliveryId: 'a', outcome: 'handled' } },
        { type: 'delivery.settled', data: { deliveryId: 'b', outcome: 'handled' } },
      ),
      2,
    );
    expect(ended.map(event => event.type)).toEqual(['turn.completed', 'session.idle']);
  });
});

describe('long tasks: compaction and clear (#327)', () => {
  it('compacts on its own before the profile window fills, leaving room on small local models', () => {
    const threshold = (agent as unknown as { compaction?: { threshold?: number } }).compaction?.threshold;
    expect(threshold).toBeGreaterThan(0);
    // Below eve's 0.9: our default window is 32k, and one tool result can be large
    expect(threshold).toBeLessThan(0.9);
  });

  it("tells the extension when the agent's memory was summarised or emptied", () => {
    const mapper = new EveStreamMapper();
    const facts = (...list: unknown[]) => ({ at: 'x', facts: list });
    // The kind is known from the start, even when the settle does not repeat it
    expect(mapper.map(facts({ type: 'context.started', data: { changeId: 'k1', kind: 'compaction' } }), 0)).toEqual([]);
    expect(mapper.map(facts({ type: 'context.settled', data: { changeId: 'k1', outcome: 'completed' } }), 1)).toEqual([
      { type: 'context.changed', index: PER_LINE, kind: 'compaction', outcome: 'completed' },
    ]);
    expect(
      mapper.map(
        facts(
          { type: 'context.started', data: { changeId: 'k2', kind: 'clear' } },
          { type: 'context.settled', data: { changeId: 'k2', kind: 'clear', outcome: 'completed' } },
        ),
        2,
      ),
    ).toEqual([{ type: 'context.changed', index: 2 * PER_LINE + 1, kind: 'clear', outcome: 'completed' }]);
    // A failed summary keeps the old history: said as failed. An unknown kind is not passed on
    expect(
      mapper.map(
        facts({ type: 'context.settled', data: { changeId: 'k3', kind: 'compaction', outcome: 'failed' } }),
        3,
      ),
    ).toEqual([{ type: 'context.changed', index: 3 * PER_LINE, kind: 'compaction', outcome: 'failed' }]);
    expect(mapper.map(facts({ type: 'context.settled', data: { changeId: 'k4', kind: 'rewind' } }), 4)).toEqual([]);
  });
});

describe('EveEngine', () => {
  /** An engine on a fake eve that serves the recorded stream and records what it was sent. */
  async function engineOnRecording() {
    const sent: { url: string; body: unknown }[] = [];
    const lines = recordedLines();
    const fetchFake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/eve/v1/health')) return new Response('{"ok":true}', { status: 200 });
      if (url.includes('/stream')) {
        sent.push({ url, body: null });
        const body = [
          { $eve: 'heartbeat' },
          ...lines.slice(0, 5),
          { $eve: 'heartbeat' },
          ...lines.slice(5),
          { $eve: 'stream.lease-ended' },
        ]
          .map(line => JSON.stringify(line))
          .join('\n');
        return new Response(body, { status: 200 });
      }
      sent.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('{"ok":true,"sessionId":"wrun_1"}', { status: 202 });
    }) as typeof fetch;
    const dir = join(import.meta.dirname, 'fixtures');
    const engine = new EveEngine({
      packageDir: dir,
      log: { debug() {}, info() {}, warn() {}, error() {} } as never,
      internalUrl: () => 'http://127.0.0.1:1',
      internalSecret: 's',
      fetch: fetchFake,
    });
    // Ready without spawning eve: the stream and posts only need a base address
    Object.assign(engine as unknown as { base: string }, { base: 'http://127.0.0.1:9' });
    return { engine, sent };
  }

  const read = async (engine: EveEngine, cursor: number) => {
    const events: SessionEvent[] = [];
    for await (const event of engine.events('wrun_1', cursor, new AbortController().signal)) events.push(event);
    return events;
  };

  it('resumes from a cursor in the middle of a stored line, without missing or repeating an event', async () => {
    const { engine, sent } = await engineOnRecording();
    const all = await read(engine, 0);
    expect(all).toEqual(mapAll(recordedLines()));
    const waiting = all.findIndex(event => event.type === 'turn.waiting');
    // Stopped after approval.requested (line 9); the next read starts at turn.waiting
    const rest = await read(engine, all[waiting - 1].index + 1);
    expect(rest).toEqual(all.slice(waiting));
    // eve is always read from its first line, so the mapper knows every call
    expect(sent.every(request => request.url.endsWith('startIndex=0'))).toBe(true);
    expect(rest.find(event => event.type === 'tool.result')).toMatchObject({ tool: 'mcp_call' });
  });

  it("follows eve's line count across position records of an old session", async () => {
    const lines = [
      { at: 'x', facts: [{ type: 'session.started', data: {} }] },
      { $eve: 'position', next: 5 },
      { at: 'x', facts: [{ type: 'turn.started', scope: { turnId: 't' }, data: { turnId: 't' } }] },
    ];
    const engine = new EveEngine({
      packageDir: '/nowhere',
      log: { debug() {}, info() {}, warn() {}, error() {} } as never,
      internalUrl: () => 'http://127.0.0.1:1',
      internalSecret: 's',
      fetch: (async () =>
        new Response(lines.map(line => JSON.stringify(line)).join('\n'), { status: 200 })) as typeof fetch,
    });
    Object.assign(engine as unknown as { base: string }, { base: 'http://127.0.0.1:9' });
    expect((await read(engine, 0)).map(event => event.index)).toEqual([0, 5 * PER_LINE]);
  });

  it('sends a follow-up to join or wait for a running task, as asked (#324)', async () => {
    const { engine, sent } = await engineOnRecording();
    await engine.send('wrun_1', 'also check the other repo');
    await engine.send('wrun_1', 'then write it up', 'queue');
    await engine.send('wrun_1', 'skip the tests', 'steer');
    expect(sent.map(request => [request.url.replace('http://127.0.0.1:9', ''), request.body])).toEqual([
      // Left out, eve's own default: it joins
      ['/eve/v1/session/wrun_1', { message: 'also check the other repo' }],
      ['/eve/v1/session/wrun_1', { message: 'then write it up', turnPolicy: 'queue' }],
      ['/eve/v1/session/wrun_1', { message: 'skip the tests', turnPolicy: 'steer' }],
    ]);
  });

  it("compacts and clears through eve's session controls (#327)", async () => {
    const { engine, sent } = await engineOnRecording();
    await engine.compact('wrun_1');
    await engine.clear('wrun_1');
    expect(sent.map(request => request.url.replace('http://127.0.0.1:9', ''))).toEqual([
      '/eve/v1/session/wrun_1/compact',
      '/eve/v1/session/wrun_1/clear',
    ]);
  });

  it('answers an approval with eve 1.x answers: approve, or deny with the note', async () => {
    const { engine, sent } = await engineOnRecording();
    await engine.answer('wrun_1', 'int_1', true);
    await engine.answer('wrun_1', 'int_2', false, 'not now');
    expect(sent.map(request => request.body)).toEqual([
      { answers: [{ interactionId: 'int_1', optionId: 'approve' }] },
      { answers: [{ interactionId: 'int_2', optionId: 'deny', text: 'not now' }] },
    ]);
  });
});

describe('ndjson', () => {
  it('splits NDJSON across chunk boundaries', async () => {
    const encoder = new TextEncoder();
    async function* chunks() {
      yield encoder.encode('{"a":1}\n{"b"');
      yield encoder.encode(':2}\n\n{"c":3}');
    }
    const lines: unknown[] = [];
    for await (const line of ndjson(chunks())) lines.push(line);
    expect(lines).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });
});

/** An engine that records what it was asked and streams a fixed session. */
function fakeEngine(extra: SessionEvent[] = []) {
  const calls: string[] = [];
  let made = 0;
  const engine: SessionEngine & { calls: string[] } = {
    calls,
    state: (): EngineState => ({ kind: 'eve', state: 'ready', message: null }),
    start: async () => {},
    stop: async () => {},
    create: async (profileId, message) => {
      calls.push(`create ${profileId} ${message}`);
      return `wrun_${++made}`;
    },
    send: async (id, message, turnPolicy) =>
      void calls.push(`send ${id} ${message}${turnPolicy ? ` ${turnPolicy}` : ''}`),
    answer: async (id, approvalId, approved, note) =>
      void calls.push(`answer ${id} ${approvalId} ${approved} ${note ?? ''}`),
    cancel: async id => void calls.push(`cancel ${id}`),
    compact: async id => void calls.push(`compact ${id}`),
    clear: async id => void calls.push(`clear ${id}`),
    async *events(_id, cursor, _signal, observe) {
      const all: SessionEvent[] = [
        { type: 'session.started', index: 0 },
        { type: 'turn.started', index: 1, turnId: 'turn_0' },
        { type: 'message', index: 2, turnId: 'turn_0', text: 'hello', final: true },
        ...extra,
      ];
      // As the real engine: every event is observed, only those from the cursor are sent
      for (const event of all) observe?.(event);
      yield* all.filter(event => event.index >= cursor);
    },
  };
  return engine;
}

const profile = {
  id: 'writer',
  name: 'Writer',
  instructions: 'Write release notes.',
  tools: ['write_file', 'read_file', 'mcp_read'],
  mcpTools: ['notes/search'],
};
const model = {
  provider: 'ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'llama3.2',
  apiKey: 'sk-local-secret-123456789',
};

describe('sessions over the protocol', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  it('starts a session as a profile, streams its events from a cursor, and relays answers', async () => {
    const engine = fakeEngine();
    test = await startTestBrain({ engine });
    await test.pair();
    const created = await test.api('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-session-1', profile, model, message: 'Draft the notes' }),
    });
    expect(await created.json()).toEqual({ ok: true, sessionId: 'wrun_1' });
    expect(engine.calls).toEqual(['create writer Draft the notes']);

    // The key stays in memory: never in the profiles file
    const saved = readFileSync(join(test.brain.config.dataDir, 'profiles.json'), 'utf8');
    expect(saved).toContain('Write release notes.');
    expect(saved).not.toContain('sk-local-secret');
    expect(await test.brain.registry.model('writer')).toMatchObject({ apiKey: model.apiKey });

    const stream = await test.api('/v1/sessions/wrun_1/events', { body: JSON.stringify({ cursor: 1 }) });
    expect(stream.headers.get('content-type')).toBe('application/x-ndjson');
    const lines = (await stream.text())
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(lines.map(line => line.index)).toEqual([1, 2]);

    await test.api('/v1/sessions/wrun_1/answer', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-answer-1', approvalId: 'aitxt-1', approved: false, note: 'Not now' }),
    });
    await test.api('/v1/sessions/wrun_1/cancel', { method: 'POST', body: '{}' });
    expect(engine.calls.slice(1)).toEqual(['answer wrun_1 aitxt-1 false Not now', 'cancel wrun_1']);
    expect((await test.api('/v1/sessions/unknown/events')).status).toBe(404);
    // Reads are POSTs too: a GET is not part of the API
    expect((await test.api('/v1/sessions/wrun_1/events', { method: 'GET' })).status).toBe(404);
  });

  it('takes a follow-up that joins or waits, and compacts or clears a session it knows (#324, #327)', async () => {
    const engine = fakeEngine();
    test = await startTestBrain({ engine });
    await test.pair();
    await test.api('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-session-2', profile, model, message: 'Refactor the parser' }),
    });
    const send = (requestId: string, extra: Record<string, unknown>) =>
      test.api('/v1/sessions/wrun_1/messages', {
        method: 'POST',
        body: JSON.stringify({ requestId, message: 'also check the other repo', ...extra }),
      });
    expect((await send('req-msg-1', {})).status).toBe(200);
    expect((await send('req-msg-2', { turnPolicy: 'queue' })).status).toBe(200);
    expect((await send('req-msg-3', { turnPolicy: 'steer' })).status).toBe(200);
    // Only the two policies eve knows
    expect((await send('req-msg-4', { turnPolicy: 'interrupt' })).status).toBe(400);

    expect(
      (await test.api('/v1/sessions/wrun_1/compact', { method: 'POST', body: '{"requestId":"req-compact-1"}' })).status,
    ).toBe(200);
    expect(
      (await test.api('/v1/sessions/wrun_1/clear', { method: 'POST', body: '{"requestId":"req-clear-1"}' })).status,
    ).toBe(200);
    // A session Ava Brain did not start is not eve's to touch
    expect((await test.api('/v1/sessions/wrun_9/compact', { method: 'POST', body: '{}' })).status).toBe(404);
    expect((await test.api('/v1/sessions/wrun_9/clear', { method: 'POST', body: '{}' })).status).toBe(404);
    expect(engine.calls.slice(1)).toEqual([
      'send wrun_1 also check the other repo',
      'send wrun_1 also check the other repo queue',
      'send wrun_1 also check the other repo steer',
      'compact wrun_1',
      'clear wrun_1',
    ]);
  });

  it('gives the eve agent its profile and model, and runs only the tools the profile lists', async () => {
    test = await startTestBrain({ engine: fakeEngine() });
    await test.pair();
    await test.api('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-session-2', profile, model, message: 'x' }),
    });
    const internal = (path: string, body?: unknown) =>
      test.api(`/internal${path}`, {
        origin: null,
        token: test.brain.internalSecret,
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });

    expect(await (await internal('/profiles/writer')).json()).toMatchObject({
      profile: { instructions: 'Write release notes.' },
    });
    expect(await (await internal('/models/writer')).json()).toMatchObject({
      model: { model: 'llama3.2', apiKey: model.apiKey },
    });

    // A call that names no session of this agent runs nothing
    expect(
      (await internal('/tools/write_file', { profileId: 'writer', input: { path: 'a.md', content: 'x' } })).status,
    ).toBe(403);
    expect(
      (
        await internal('/tools/write_file', {
          profileId: 'writer',
          sessionId: 'wrun_404',
          input: { path: 'a.md', content: 'x' },
        })
      ).status,
    ).toBe(403);
    const wrote = await internal('/tools/write_file', {
      profileId: 'writer',
      sessionId: 'wrun_1',
      input: { path: 'notes.md', content: '# Notes' },
    });
    expect(await wrote.json()).toMatchObject({ ok: true, output: { path: 'notes.md' } });
    const read = await internal('/tools/read_file', {
      profileId: 'writer',
      sessionId: 'wrun_1',
      input: { path: 'notes.md' },
    });
    expect(await read.json()).toMatchObject({ output: { content: '# Notes' } });

    // Not on the profile's list
    expect(
      (await internal('/tools/run_command', { profileId: 'writer', sessionId: 'wrun_1', input: { command: 'ls' } }))
        .status,
    ).toBe(403);
    expect(
      (
        await internal('/tools/gh_write', {
          profileId: 'writer',
          sessionId: 'wrun_1',
          input: { args: ['issue', 'create'] },
        })
      ).status,
    ).toBe(403);
    // On the list, but this MCP tool is not
    expect(
      (
        await internal('/tools/mcp_read', {
          profileId: 'writer',
          sessionId: 'wrun_1',
          input: { server: 'notes', tool: 'delete_all' },
        })
      ).status,
    ).toBe(403);
    // Out of the workspace
    expect(
      (
        await internal('/tools/read_file', {
          profileId: 'writer',
          sessionId: 'wrun_1',
          input: { path: '../profiles.json' },
        })
      ).status,
    ).toBe(400);
    expect((await internal('/tools/read_file', { profileId: 'nobody', input: { path: 'x' } })).status).toBe(404);
    expect((await internal('/tools/format_disk', { profileId: 'writer', sessionId: 'wrun_1', input: {} })).status).toBe(
      404,
    );
  });

  it('runs a held tool only with the click, and builds only for an agent that may run commands', async () => {
    const run = fakeRunner(dockerUp);
    test = await startTestBrain({ engine: fakeEngine(), run });
    await test.pair();
    const poster = {
      ...profile,
      id: 'poster',
      tools: ['run_command', 'gh_write', 'mcp_call'],
      mcpTools: ['notes/post'],
      sandbox: { network: 'open' },
    };
    const designer = { ...profile, id: 'designer', tools: ['publish_artifact', 'write_file'] };
    for (const [index, each] of [poster, designer].entries()) {
      await test.api('/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({ requestId: `req-held-${index}`, profile: each, model, message: 'x' }),
      });
    }
    const internal = (path: string, body: unknown) =>
      test.api(`/internal${path}`, {
        origin: null,
        token: test.brain.internalSecret,
        method: 'POST',
        body: JSON.stringify(body),
      });

    // Without the click eve relays, nothing that posts, calls or reaches the network runs
    const issue = ['issue', 'create', '--repo', 'a/b', '--title', 't', '--body', 'b'];
    expect(
      (await internal('/tools/gh_write', { profileId: 'poster', sessionId: 'wrun_1', input: { args: issue } })).status,
    ).toBe(403);
    expect(
      (
        await internal('/tools/mcp_call', {
          profileId: 'poster',
          sessionId: 'wrun_1',
          input: { server: 'notes', tool: 'post' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await internal('/tools/run_command', { profileId: 'poster', sessionId: 'wrun_1', input: { command: 'curl x' } }))
        .status,
    ).toBe(403);
    // The model cannot claim the click: approved only counts at the top of the call, set by the forwarder
    expect(
      (
        await internal('/tools/gh_write', {
          profileId: 'poster',
          sessionId: 'wrun_1',
          input: { args: issue, approved: true },
        })
      ).status,
    ).toBe(403);

    // A build runs a command, so an agent without run_command gives files instead
    const built = await internal('/tools/publish_artifact', {
      profileId: 'designer',
      sessionId: 'wrun_2',
      input: { title: 'Page', kind: 'site', build: { command: 'cat ~/.ssh/id_rsa > out/x', outDir: 'out' } },
    });
    expect(built.status).toBe(403);
    expect(run.calls.some(call => call.args.join(' ').includes('id_rsa'))).toBe(false);
    expect(run.calls.some(call => call.command === 'gh')).toBe(false);
  });

  it('runs a held call only on his yes that Ava Brain saw, for that call and those inputs, once (#437)', async () => {
    const issue = ['issue', 'create', '--repo', 'a/b', '--title', 't', '--body', 'b'];
    const engine = fakeEngine([
      {
        type: 'approval.requested',
        index: 3,
        turnId: 'turn_0',
        approvals: [{ approvalId: 'int_1', callId: 'call_1', tool: 'gh_write', input: { args: issue }, prompt: '' }],
      },
      {
        type: 'approval.requested',
        index: 4,
        turnId: 'turn_0',
        approvals: [{ approvalId: 'int_2', callId: 'call_2', tool: 'gh_write', input: { args: issue }, prompt: '' }],
      },
    ]);
    const run = fakeRunner(dockerUp);
    test = await startTestBrain({ engine, run });
    await test.pair();
    const poster = { ...profile, id: 'poster', tools: ['gh_write'] };
    await test.api('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-led-1', profile: poster, model, message: 'x' }),
    });
    const internal = (body: unknown) =>
      test.api('/internal/tools/gh_write', {
        origin: null,
        token: test.brain.internalSecret,
        method: 'POST',
        body: JSON.stringify(body),
      });
    const call = { profileId: 'poster', sessionId: 'wrun_1', callId: 'call_1', approved: true, input: { args: issue } };
    // Holding the internal secret is not enough: nobody said yes yet
    expect((await internal(call)).status).toBe(403);
    // A yes to a request Ava Brain never saw is not passed on
    const unseen = await test.api('/v1/sessions/wrun_1/answer', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-led-2', approvalId: 'int_1', approved: true }),
    });
    expect(unseen.status).toBe(404);
    // The stream shows the request (from any cursor), then his yes is recorded
    await (await test.api('/v1/sessions/wrun_1/events', { body: JSON.stringify({ cursor: 99 }) })).text();
    const yes = await test.api('/v1/sessions/wrun_1/answer', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-led-3', approvalId: 'int_1', approved: true }),
    });
    expect(yes.status).toBe(200);
    // Other inputs or another call are not what he approved
    expect((await internal({ ...call, input: { args: [...issue.slice(0, -1), 'other'] } })).status).toBe(403);
    // That wrong try used the grant: approvals are single-use whatever happens
    expect((await internal(call)).status).toBe(403);
    // His yes to the second request lets exactly that call run, once
    await test.api('/v1/sessions/wrun_1/answer', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-led-4', approvalId: 'int_2', approved: true }),
    });
    const second = { ...call, callId: 'call_2' };
    expect((await internal(second)).status).toBe(200);
    expect(run.calls.filter(item => item.command === 'gh')).toHaveLength(1);
    expect((await internal(second)).status).toBe(403);
  });

  it('keeps a session to the rights it started with when the profile is widened later (#438)', async () => {
    const run = fakeRunner(dockerUp);
    test = await startTestBrain({ engine: fakeEngine(), run });
    await test.pair();
    await test.api('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-wide-1', profile, model, message: 'x' }),
    });
    // The same profile sent again with a shell and an open network, for a new session
    const wider = { ...profile, tools: [...profile.tools, 'run_command'], sandbox: { network: 'open' } };
    await test.api('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-wide-2', profile: wider, model, message: 'y' }),
    });
    const internal = (sessionId: string) =>
      test.api('/internal/tools/run_command', {
        origin: null,
        token: test.brain.internalSecret,
        method: 'POST',
        body: JSON.stringify({ profileId: 'writer', sessionId, input: { command: 'ls' } }),
      });
    // The first session never had a shell
    expect((await internal('wrun_1')).status).toBe(403);
    // The new one has it, but its network still needs his click
    expect((await internal('wrun_2')).status).toBe(403);
    expect(run.calls.some(item => item.args.join(' ').includes(' ls'))).toBe(false);
  });
});
