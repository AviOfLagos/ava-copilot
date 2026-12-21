import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAIN_CONNECTOR_CALLBACK_PATH, MAIL_NEW_PEOPLE_PER_DAY } from '@protocol';
import { connectorToolFor } from '../assistant/tools';
import type { TurnState } from '../assistant/tools';
import { ConnectorHub } from '../connectors/hub';
import type { ConnectorConnect, ConnectorsForAva } from '../connectors/hub';
import { isMailConnector, MailLimits } from '../connectors/mail-limits';
import type { MailCaller } from '../connectors/mail-limits';
import { ConnectorSecrets } from '../connectors/secrets';
import { BrainConnectorsStore } from '../connectors/store';
import { memoryLogger } from '../log';
import { memoryKeys } from './helpers';

// Made-up people and companies only: the repo is public
const AGENT = { agent: 'ag:growth' };
const person = (n: number) => `person${n}@example.com`;
const DAY = 24 * 60 * 60_000;
const NOON = new Date(2026, 11, 21, 12).getTime();
const SEND_SCHEMA = { properties: { to: {}, from: {}, idempotency_key: {} } };

const send = (limits: MailLimits, args: Record<string, unknown>, caller: MailCaller = AGENT) =>
  limits.admit(caller, 'send_email', args, SEND_SCHEMA);

describe('An agent’s email limits (#79)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

  it('refuses the 21st new person of the day, counts a known person as known, and starts again tomorrow', () => {
    let now = NOON;
    const limits = new MailLimits(null, () => now);
    const acme = { agent: 'ag:growth', sender: 'hello@acme.example' };
    for (let n = 1; n <= MAIL_NEW_PEOPLE_PER_DAY; n++) send(limits, { to: [person(n)] }, acme);
    expect(limits.newToday('hello@acme.example')).toBe(20);
    // Another agent of the same product shares the product's 20
    expect(() => send(limits, { to: [person(21)] }, { ...acme, agent: 'ag:social' })).toThrow(/At most 20 new people/);
    // Someone already written to is not new
    expect(() => send(limits, { to: [person(3)] }, acme)).not.toThrow();
    // Another product has its own 20
    expect(() =>
      send(limits, { to: [person(21)] }, { agent: 'ag:growth', sender: 'team@other.example' }),
    ).not.toThrow();
    now += DAY;
    expect(() => send(limits, { to: [person(21)] }, acme)).not.toThrow();
  });

  it('counts per agent when no product sender is known, so moving between mailboxes gives no more people', () => {
    const limits = new MailLimits(null, () => NOON);
    for (let n = 1; n <= 20; n++) send(limits, { to: [person(n)], from: `box${n}@acme.example` });
    expect(() => send(limits, { to: [person(21)], from: 'another@acme.example' })).toThrow(/At most 20 new people/);
  });

  it('counts an agent whose id looks like an address the same way it stores it', () => {
    const limits = new MailLimits(null, () => NOON);
    const odd = { agent: 'ag:Growth@Acme.example' };
    for (let n = 1; n <= 20; n++) send(limits, { to: [person(n)] }, odd);
    expect(() => send(limits, { to: [person(21)] }, odd)).toThrow(/At most 20 new people/);
    expect(limits.newToday('agent:ag:Growth@Acme.example')).toBe(20);
  });

  it('refuses every send while the list cannot be read, and never writes over it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-limits-'));
    dirs.push(dir);
    // A folder where the file should be: there, but not readable as a file
    mkdirSync(join(dir, 'mail-limits.json'));
    const limits = new MailLimits(dir, () => NOON);
    expect(() => send(limits, { to: [person(1)] })).toThrow(/could not read the do-not-write list/);
    expect(() => limits.stop('ada@example.com', 'asked')).toThrow(/could not read/);
  });

  it('keeps a place another send in flight also counted on, when the first send fails', () => {
    const limits = new MailLimits(null, () => NOON);
    const first = send(limits, { to: [person(1)] });
    const second = send(limits, { to: [person(1)] });
    first.release();
    second.went();
    expect(limits.newToday('agent:ag:growth')).toBe(1);
    // Both failed: the place goes back
    const third = send(limits, { to: [person(2)] });
    const fourth = send(limits, { to: [person(2)] });
    third.release();
    fourth.release();
    expect(limits.newToday('agent:ag:growth')).toBe(1);
  });

  it('checks without taking a place, and takes many stops at once', () => {
    const limits = new MailLimits(null, () => NOON);
    const args: Record<string, unknown> = { to: [person(1)] };
    limits.admit({ agent: 'ag:x', sender: 'hello@acme.example' }, 'send_email', args, SEND_SCHEMA, { dry: true });
    expect(args).toMatchObject({ from: 'hello@acme.example', idempotency_key: expect.stringMatching(/^ava-/) });
    expect(limits.newToday('hello@acme.example')).toBe(0);
    expect(
      limits.stopAll([
        { address: 'A@example.com', why: 'replied', at: 1 },
        { address: 'a@example.com', why: 'bounced', at: 2 },
        { address: 'nope', why: 'asked', at: 3 },
      ]),
    ).toBe(1);
    expect(limits.stoppedWhy('a@example.com')).toBe('replied');
  });

  it('counts every new person in one send, so a batch cannot pass the limit at once', () => {
    const limits = new MailLimits(null, () => NOON);
    const batch = Array.from({ length: 21 }, (_, n) => person(n));
    expect(() => send(limits, { to: batch.slice(0, 20), cc: [batch[20]] })).toThrow(/At most 20/);
    expect(limits.newToday('agent:ag:growth')).toBe(0);
  });

  it('refuses an address on the do-not-write list for every agent and sender, in any spelling', () => {
    const limits = new MailLimits(null, () => NOON);
    expect(limits.stop('Ada+news@Example.com', 'unsubscribed')).toMatch(/ada@example.com is on the do-not-write list/);
    expect(() => send(limits, { to: ['ada@example.com'] })).toThrow(/asked not to be written to \(unsubscribed\)/);
    expect(() => send(limits, { to: [person(1)], bcc: ['Ada <ADA@example.com>'] }, { agent: 'hp:other' })).toThrow(
      /asked not to be written to/,
    );
    expect(() => limits.stop('not an address', 'asked')).toThrow(/not an email address/);
  });

  it('refuses a new person at a personal mailbox, and a malformed list', () => {
    const limits = new MailLimits(null, () => NOON);
    expect(() => send(limits, { to: ['someone@gmail.com'] })).toThrow(/personal mailbox/);
    expect(() => send(limits, { to: 'not-an-address' })).toThrow(/not an email address/);
    expect(() => send(limits, { to: [{ address: person(1) }] })).toThrow(/must be a list/);
  });

  it('sends from the product’s address only: fills it in, refuses another', () => {
    const limits = new MailLimits(null, () => NOON);
    const caller = { agent: 'ag:x', sender: 'Hello@Acme.example' };
    const args: Record<string, unknown> = { to: [person(1)] };
    send(limits, args, caller);
    expect(args.from).toBe('hello@acme.example');
    expect(() => send(limits, { to: [person(2)], from: 'ceo@acme.example' }, caller)).toThrow(
      /sends from the product's address, hello@acme.example/,
    );
  });

  it('asks a reply to name who it goes to', () => {
    const limits = new MailLimits(null, () => NOON);
    expect(() => limits.admit(AGENT, 'reply_to_conversation', { conversation_id: 'c1', text: 'Hi' })).toThrow(
      /names who its reply goes to/,
    );
    expect(() =>
      limits.admit(AGENT, 'reply_to_conversation', { conversation_id: 'c1', text: 'Hi', to: [person(1)] }),
    ).not.toThrow();
  });

  it('leaves tools that do not send alone, and gives a retried send the same do-once key', () => {
    const limits = new MailLimits(null, () => NOON);
    const draft: Record<string, unknown> = { to: ['someone@gmail.com'] };
    limits.admit(AGENT, 'draft_email', draft, SEND_SCHEMA);
    expect(draft).toEqual({ to: ['someone@gmail.com'] });
    const first: Record<string, unknown> = { to: [person(1)], subject: 'Hi', text: 'Hello' };
    const again: Record<string, unknown> = { text: 'Hello', subject: 'Hi', to: [person(1)] };
    send(limits, first);
    send(limits, again);
    expect(first.idempotency_key).toMatch(/^ava-[0-9a-f]{40}$/);
    expect(again.idempotency_key).toBe(first.idempotency_key);
    const own: Record<string, unknown> = { to: [person(1)], idempotency_key: 'mine-123456' };
    send(limits, own);
    expect(own.idempotency_key).toBe('mine-123456');
  });

  it('gives the places back when the send surely did not happen', () => {
    const limits = new MailLimits(null, () => NOON);
    const { release } = send(limits, { to: [person(1), person(2)] });
    expect(limits.newToday('agent:ag:growth')).toBe(2);
    release();
    expect(limits.newToday('agent:ag:growth')).toBe(0);
  });

  it('keeps the list and the day’s people across a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-limits-'));
    dirs.push(dir);
    const first = new MailLimits(dir, () => NOON);
    first.stop('ada@example.com', 'bounced');
    send(first, { to: [person(1)] });
    const second = new MailLimits(dir, () => NOON);
    expect(second.stoppedWhy('ada@example.com')).toBe('bounced');
    expect(second.newToday('agent:ag:growth')).toBe(1);
  });

  it('knows NexMail by its name or its address', () => {
    expect(isMailConnector({ name: 'NexMail', url: 'https://mail.example.com/mcp' })).toBe(true);
    expect(isMailConnector({ name: 'Mail', url: 'https://app.nexmail.nexprove.com/api/mcp' })).toBe(true);
    expect(isMailConnector({ name: 'Notes', url: 'https://mcp.example.com/mcp' })).toBe(false);
  });
});

describe('NexMail through Ava’s connectors (#79)', () => {
  function mailHub() {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    let answer: 'ok' | 'error' = 'ok';
    const connect: ConnectorConnect = async () => ({
      listTools: async () => [
        {
          name: 'send_email',
          description: 'Sends an email',
          inputSchema: { type: 'object', properties: { to: { type: 'array' }, idempotency_key: { type: 'string' } } },
        },
      ],
      callTool: async (name, args) => {
        calls.push({ name, args });
        return { isError: answer === 'error', content: [{ type: 'text', text: answer === 'error' ? 'no' : 'queued' }] };
      },
      close: async () => undefined,
    });
    let n = 0;
    const mail = new MailLimits(null, () => NOON);
    const hub = new ConnectorHub({
      store: new BrainConnectorsStore(new DatabaseSync(':memory:')),
      secrets: new ConnectorSecrets({ keys: memoryKeys(), persist: false }),
      log: memoryLogger(),
      redirectUrl: () => `http://127.0.0.1:47615${BRAIN_CONNECTOR_CALLBACK_PATH}`,
      openUrl: async () => undefined,
      connect,
      newId: () => `c${++n}`,
      mail,
      now: () => NOON,
    });
    return { hub, calls, mail, fail: () => void (answer = 'error') };
  }

  async function ready() {
    const made = mailHub();
    await made.hub.change({ kind: 'add', name: 'NexMail', url: 'https://mail.example.com/mcp', authKind: 'none' });
    await made.hub.connect('c1');
    const tool = made.hub.list()[0].tools[0];
    await made.hub.change({ kind: 'tool-policy', id: 'c1', tool: 'send_email', hash: tool.hash, policy: 'approve' });
    const call = (to: string, caller?: { agent: string; sender?: string | null }) =>
      made.hub.call(
        'c1',
        'send_email',
        { to: [to] },
        { signal: new AbortController().signal, hash: tool.hash, approved: true, caller },
      );
    return { ...made, call, hash: tool.hash };
  }

  it('sends an approved batch once with a do-once key, and refuses the 21st new person and a stopped address', async () => {
    const { hub, call, calls, mail } = await ready();
    for (let n = 1; n <= 20; n++) await call(person(n), AGENT);
    expect(calls).toHaveLength(20);
    expect(calls[0].args.idempotency_key).toMatch(/^ava-/);
    await expect(call(person(21), AGENT)).rejects.toThrow(/At most 20 new people/);
    hub.stopMail('person2@example.com', 'replied');
    await expect(call(person(2), AGENT)).rejects.toThrow(/asked not to be written to \(replied\)/);
    expect(calls).toHaveLength(20);
    expect(hub.list()[0].calls[0]).toMatchObject({ outcome: 'refused' });
    expect(mail.newToday('agent:ag:growth')).toBe(20);
    // What he sends himself is his: no limit
    await call(person(22));
    expect(calls).toHaveLength(21);
    expect(calls[20].args).toEqual({ to: [person(22)] });
  });

  it('gives the place back when NexMail refuses the send', async () => {
    const { call, mail, fail } = await ready();
    fail();
    await call(person(1), AGENT);
    expect(mail.newToday('agent:ag:growth')).toBe(0);
  });

  it('passes the agent’s caller from the browser', async () => {
    const { hub, calls, hash } = await ready();
    await expect(
      hub.callForBrowser(
        'c1',
        'send_email',
        { to: [person(1)], from: 'ceo@acme.example' },
        {
          signal: new AbortController().signal,
          approved: true,
          hash,
          caller: { agent: 'browser-agent', sender: 'hello@acme.example' },
        },
      ),
    ).rejects.toThrow(/product's address/);
    expect(calls).toHaveLength(0);
  });

  it('marks an agent’s or a helper’s use_connector calls, and not his own', async () => {
    const seen: unknown[] = [];
    const connectors: ConnectorsForAva = {
      offered: () => [
        {
          id: 'c1',
          name: 'NexMail',
          tool: 'send_email',
          qualified: 'nexmail__send_email',
          description: 'Sends',
          params: ['to*'],
          policy: 'read',
          hash: 'h',
        } as ReturnType<ConnectorsForAva['offered']>[number],
      ],
      call: async (_id, _tool, _args, options) => {
        seen.push(options.caller);
        return { isError: false, text: 'queued' };
      },
    };
    const turn = { conversation: 'ag:growth', readWeb: false, signal: new AbortController().signal } as TurnState;
    const run = (caller?: { agent: string }) =>
      (
        connectorToolFor(connectors, undefined, { ...turn }, caller) as unknown as {
          execute: (input: unknown, options: unknown) => Promise<unknown>;
        }
      ).execute({ tool: 'nexmail__send_email', args: { to: [person(1)] } }, { toolCallId: 't', messages: [] });
    await run({ agent: 'ag:growth' });
    await run();
    expect(seen).toEqual([{ agent: 'ag:growth' }, undefined]);
  });

  it('refuses an agent’s send before he is asked, and adds the browser’s list to Ava’s', async () => {
    const { hub } = await ready();
    expect(hub.stopMailFromBrowser([{ address: 'ada@example.com', why: 'unsubscribed', at: 1 }])).toBe(1);
    let asked = 0;
    const tool = connectorToolFor(
      hub,
      { ask: async () => ((asked += 1), true) },
      {
        conversation: 'ag:growth',
        readWeb: false,
        signal: new AbortController().signal,
        deadline: NOON + DAY,
      } as TurnState,
      { agent: 'ag:growth' },
    ) as unknown as { execute: (input: unknown, options: unknown) => Promise<{ ok: boolean; answer: string }> };
    const result = await tool.execute(
      { tool: 'nexmail__send_email', args: { to: ['ada@example.com'] } },
      { toolCallId: 't', messages: [] },
    );
    expect(result).toMatchObject({ ok: false, answer: expect.stringMatching(/asked not to be written to/) });
    expect(asked).toBe(0);
  });
});
