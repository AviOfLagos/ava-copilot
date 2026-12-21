import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const data: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(data, items),
        onChanged: { addListener: () => undefined },
      },
    },
    i18n: { getMessage: (key: string) => key },
  });
});

const { db, onceStore, sendScope, threadStore } = await import('@extension/storage');
const { reviewAction, settleCommit, verifyCommit } = await import('../review');
const { readCommitContent, readCommitEffect, readFocus } = await import('../probes');
const { ConfirmGate } = await import('../confirmGate');
const { ExecutionState } = await import('../../agent/event/types');
const { DOMElementNode, DOMTextNode } = await import('../../browser/dom/views');
import type { ConfirmRequest } from '@extension/storage';
import type { AgentContext } from '../../agent/types';
import type Page from '../../browser/page';
import type { FocusReading } from '../probes';

/**
 * Do-once keys on a page (docs/growth-team.md, Part 2, issue #64). The page here is a chat composer on
 * mail.example: the tests count how often the send really runs, the way the builder's click and Enter do.
 */

interface PageState {
  url: string;
  fields: { label: string; value: string }[];
  // Who the message goes to, as the probe reads it (#462)
  recipients?: string[];
  recipientsUnread?: boolean;
  // How many times a send really happened on the page
  sends: number;
}

const composerFocus: FocusReading = {
  where: 'element',
  element: { tagName: 'div', attributes: { role: 'textbox' }, text: '', editable: true, form: null, ancestry: '' },
};

function fakePage(state: PageState): Page {
  const content = () => ({
    fields: state.fields,
    context: '',
    recipients: state.recipients ?? [],
    recipientsUnread: state.recipientsUnread ?? false,
  });
  return {
    url: () => state.url,
    title: async () => 'Compose',
    evaluateInPage: async (fn: unknown, arg: unknown) => {
      if (fn === readFocus) return composerFocus;
      if (fn === readCommitContent) return content();
      if (fn === readCommitEffect) {
        const snippets = arg as string[];
        return { url: state.url, visible: snippets.map(() => state.sends), pending: snippets.map(() => false) };
      }
      throw new Error('unexpected probe');
    },
    locateElement: async () => ({
      evaluate: async (fn: unknown) => (fn === readCommitContent ? content() : 'Send'),
    }),
  } as unknown as Page;
}

function sendButton() {
  const node = new DOMElementNode({
    tagName: 'button',
    xpath: 'button',
    attributes: {},
    children: [],
    isVisible: true,
  });
  node.children = [new DOMTextNode('Send', true, node)];
  return node;
}

function fakeContext(threadId: string, answer: 'approve' | 'decline' = 'approve') {
  const confirmGate = new ConfirmGate();
  const requests: ConfirmRequest[] = [];
  const context = {
    taskId: threadId,
    confirmGate,
    controller: new AbortController(),
    stop: vi.fn(async () => confirmGate.cancelAll()),
    markForm: vi.fn(),
    emitEvent: vi.fn(async (_actor: unknown, state: string, details: string) => {
      if (state === ExecutionState.ACT_CONFIRM) {
        const request = JSON.parse(details) as ConfirmRequest;
        requests.push(request);
        setTimeout(() => confirmGate.answer(request.id, answer === 'approve'));
      }
    }),
  };
  return { context: context as unknown as AgentContext, requests, stop: context.stop, markForm: context.markForm };
}

const pressEnter = { action: 'send_keys' as const, args: { keys: 'Enter', intent: 'Send the reply' } };
const clickSend = () => ({ action: 'click_element' as const, args: { index: 3, intent: 'Send' }, node: sendButton() });

/** Does what the builder does with a reviewed action: runs it only when the gate lets it through. */
async function act(context: AgentContext, page: Page, state: PageState, gated: Parameters<typeof reviewAction>[2]) {
  const review = await reviewAction(context, page, gated);
  if (review.proceed) state.sends += 1;
  return review;
}

/** A chat with a task running in it; `restart` is the background coming back and resuming the same task. */
async function runningThread(fields: Parameters<typeof threadStore.create>[0] = { origin: 'user' }) {
  const thread = await threadStore.create(fields);
  await threadStore.update(thread.id, {
    taskRunId: `task-of-${thread.id}`,
    runStartedAt: Date.now() - 1,
    status: 'running',
  });
  return thread.id;
}
const restart = (threadId: string) => threadStore.update(threadId, { runStartedAt: Date.now() });
// The next run starts a moment later than anything recorded before it
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

let state: PageState;
let page: Page;

beforeEach(async () => {
  await db.doOnce.clear();
  state = {
    url: 'https://mail.example/compose?draft=1',
    fields: [{ label: 'Message', value: 'See you at 10.' }],
    recipients: ['bob@example.com'],
    sends: 0,
  };
  page = fakePage(state);
});

describe('do once on a page', () => {
  it('does not send again when the background is killed right after a send, before the result is recorded', async () => {
    const threadId = await runningThread();
    const first = fakeContext(threadId);
    const sent = await act(first.context, page, state, pressEnter);
    expect(sent.proceed).toBe(true);
    expect(state.sends).toBe(1);
    // Killed here: verifyCommit never ran, so the record is still at "started"
    const key = sent.proceed ? sent.commit?.onceKey : null;
    expect((await onceStore.get(key!))?.status).toBe('started');

    // The background restarts and the task is resumed. The model gets there another way (the button, a new
    // draft address) and tries the same send.
    await tick();
    await restart(threadId);
    state.url = 'https://mail.example/compose?draft=2';
    const retry = fakeContext(threadId);
    const again = await act(retry.context, page, state, clickSend());
    expect(again.proceed).toBe(false);
    expect(state.sends).toBe(1);
    // No card: the model is told to look for evidence first
    expect(retry.requests).toHaveLength(0);
    expect(again.proceed ? '' : again.result.error).toMatch(
      /not known whether it went through|cut off before its result was recorded/,
    );

    // It tries once more in the same run: only the user's click can run it, and the card says why
    const third = await act(retry.context, page, state, clickSend());
    expect(retry.requests).toHaveLength(1);
    expect(retry.requests[0].repeat?.status).toBe('started');
    expect(third.proceed).toBe(true);
    expect(state.sends).toBe(2);
  });

  it('stops the task and sends nothing when the user declines the repeat', async () => {
    const threadId = await runningThread();
    await act(fakeContext(threadId).context, page, state, pressEnter);
    const retry = fakeContext(threadId, 'decline');
    await act(retry.context, page, state, pressEnter);
    const asked = await act(retry.context, page, state, pressEnter);
    expect(asked.proceed).toBe(false);
    expect(retry.requests[0].repeat?.status).toBe('started');
    expect(retry.stop).toHaveBeenCalled();
    expect(state.sends).toBe(1);
  });

  it('holds back a reworded send on the same site while an earlier one is cut off', async () => {
    const threadId = await runningThread();
    await act(fakeContext(threadId).context, page, state, pressEnter);
    await tick();
    await restart(threadId);
    // A retry seldom writes the message the same way twice
    state.fields = [{ label: 'Message', value: 'See you at ten!' }];
    const retry = fakeContext(threadId);
    const again = await act(retry.context, page, state, pressEnter);
    expect(again.proceed).toBe(false);
    expect(state.sends).toBe(1);
  });

  it('skips a step that is done, and still lets a different one through in the same run', async () => {
    const threadId = await runningThread();
    const first = fakeContext(threadId);
    const sent = await act(first.context, page, state, pressEnter);
    expect(await verifyCommit(first.context, page, sent.proceed ? sent.commit : null)).toBe('gate_verify_shown');
    const key = sent.proceed ? sent.commit?.onceKey : null;
    const record = await onceStore.get(key!);
    expect(record?.status).toBe('done');
    // What the page showed is kept in words of ours: no address, no text
    expect(record?.result).toBe('the page showed it');

    const again = await act(first.context, page, state, clickSend());
    expect(again.proceed ? '' : again.result.error).toMatch(/Already done in this task/);
    expect(first.requests).toHaveLength(1);
    expect(state.sends).toBe(1);

    // The next message of the same run is a different step: the usual card, no repeat note
    state.fields = [{ label: 'Message', value: 'And bring the deck.' }];
    const next = await act(first.context, page, state, pressEnter);
    expect(next.proceed).toBe(true);
    expect(first.requests[1].repeat).toBeUndefined();
    expect(state.sends).toBe(2);
  });

  it('asks the user, with a note, when a retried run sends a reworded message where an earlier run already sent', async () => {
    const threadId = await runningThread();
    // The user turned the Send confirmation off: only the do-once check stands between a retry and a second send
    const { gateSettingsStore } = await import('@extension/storage');
    await gateSettingsStore.setConfirm('send', false);
    try {
      const first = fakeContext(threadId);
      const sent = await act(first.context, page, state, pressEnter);
      expect(first.requests).toHaveLength(0);
      await verifyCommit(first.context, page, sent.proceed ? sent.commit : null);

      // The background died before the result reached the chat's history, or the user pressed Retry: the
      // model writes the message again, in other words
      await tick();
      await restart(threadId);
      state.fields = [{ label: 'Message', value: 'See you at ten o’clock.' }];
      const retry = fakeContext(threadId, 'decline');
      const again = await act(retry.context, page, state, pressEnter);
      expect(retry.requests).toHaveLength(1);
      expect(retry.requests[0].repeat?.status).toBe('earlier');
      expect(again.proceed).toBe(false);
      expect(state.sends).toBe(1);
    } finally {
      await gateSettingsStore.setConfirm('send', true);
    }
  });

  it('neither calls a send done nor holds up the next one when the page shows no sign either way', async () => {
    const threadId = await runningThread();
    const first = fakeContext(threadId);
    // A short "Ok": the page gives nothing to check it by, though it went out fine
    state.fields = [{ label: 'Message', value: 'Ok' }];
    const toAda = {
      ...pressEnter,
      once: { what: 'whatsapp.send', scope: 'web.whatsapp.com', label: 'send on WhatsApp', parts: ['ada', 'Ok'] },
    };
    const toTomi = { ...toAda, once: { ...toAda.once, parts: ['tomi', 'Ok'] } };
    const sent = await act(first.context, page, state, toAda);
    state.sends = 0;
    expect(await verifyCommit(first.context, page, sent.proceed ? sent.commit : null)).toBe('gate_verify_unknown');
    const key = sent.proceed ? sent.commit?.onceKey : null;
    expect(await onceStore.get(key!)).toMatchObject({
      status: 'started',
      result: 'the page showed no sign either way',
    });

    // The next, different send is not held up and nobody is told to skip it
    const next = await act(first.context, page, state, toTomi);
    expect(next.proceed).toBe(true);
    expect(first.requests[1].repeat).toBeUndefined();
    await settleCommit(next.proceed ? next.commit : null, 'the page showed it');

    // The same send again is not called done: the model is told to look first
    const again = await act(first.context, page, state, toAda);
    expect(again.proceed ? '' : again.result.error).toMatch(/not known whether it went through/);

    // A retried run that sends there again is shown it on the card
    await tick();
    await restart(threadId);
    const retry = fakeContext(threadId);
    await act(retry.context, page, state, { ...toAda, once: { ...toAda.once, parts: ['ada', 'Okay'] } });
    expect(retry.requests[0].repeat?.status).toBe('earlier');
  });

  it('never tells the model to skip a different step that a cut-off one holds back', async () => {
    const threadId = await runningThread();
    await act(fakeContext(threadId).context, page, state, pressEnter);
    state.fields = [{ label: 'Message', value: 'A message to someone else.' }];
    const held = await act(fakeContext(threadId).context, page, state, pressEnter);
    const told = held.proceed ? '' : (held.result.error ?? '');
    expect(told).toMatch(/Not run yet/);
    expect(told).toMatch(/Do not drop a different step/);
    expect(told).not.toMatch(/skip this step and carry on/);
  });

  it('starts clean for a new request in the same chat', async () => {
    const threadId = await runningThread();
    const first = fakeContext(threadId);
    const sent = await act(first.context, page, state, pressEnter);
    await settleCommit(sent.proceed ? sent.commit : null, 'shown');
    // The user asks for the same thing again: a new task, so it is theirs to have
    await threadStore.update(threadId, { taskRunId: 'a-new-request', runStartedAt: Date.now() });
    const again = await act(fakeContext(threadId).context, page, state, pressEnter);
    expect(again.proceed).toBe(true);
    expect(state.sends).toBe(2);
  });

  it('tells two chats apart when the caller names the step', async () => {
    const threadId = await runningThread();
    const context = fakeContext(threadId);
    const toChat = (chat: string) => ({
      ...pressEnter,
      once: { what: 'whatsapp.send', scope: 'web.whatsapp.com', label: 'send on WhatsApp', parts: [chat, 'On my way'] },
    });
    const first = await act(context.context, page, state, toChat('ada'));
    await settleCommit(first.proceed ? first.commit : null, 'shown');
    expect((await act(context.context, page, state, toChat('tomi'))).proceed).toBe(true);
    expect((await act(context.context, page, state, toChat('ada'))).proceed).toBe(false);
    expect(state.sends).toBe(2);
  });

  it('keeps no message text in the record', async () => {
    const threadId = await runningThread();
    await act(fakeContext(threadId).context, page, state, pressEnter);
    const records = await db.doOnce.toArray();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain('See you');
    expect(records[0].label).toBe('send on mail.example');
  });

  it('writes nothing for an action that only fills a field', async () => {
    const threadId = await runningThread();
    const review = await reviewAction(fakeContext(threadId).context, page, { ...clickSend(), once: false });
    expect(review.proceed && review.commit?.onceKey).toBeNull();
    expect(await db.doOnce.count()).toBe(0);
  });

  it('marks the task as mid-form when it types into a field or commits, and not when the gate holds it back', async () => {
    const threadId = await runningThread();
    const typing = fakeContext(threadId);
    const field = new DOMElementNode({
      tagName: 'input',
      xpath: 'input',
      attributes: {},
      children: [],
      isVisible: true,
    });
    await reviewAction(typing.context, page, { action: 'input_text', args: { index: 1, text: 'Ada' }, node: field });
    expect(typing.markForm).toHaveBeenCalledTimes(1);

    const sending = fakeContext(threadId);
    await act(sending.context, page, state, pressEnter);
    expect(sending.markForm).toHaveBeenCalledTimes(1);

    // The same send again is held back: nothing ran, so nothing is marked
    const again = fakeContext(threadId);
    await act(again.context, page, state, pressEnter);
    expect(again.markForm).not.toHaveBeenCalled();
  });
});

describe('allow every time on a page', () => {
  // Who the composer sends to, in the chats' workspace (none): the place a send rule covers (#462)
  const TO_BOB = sendScope('mail.example/compose', ['bob@example.com'], null);

  // Answers each card the way the user would: Allow once, or Allow every time
  function answering(threadId: string, always: boolean | 'task' | 'week') {
    const made = fakeContext(threadId);
    const gate = (made.context as unknown as { confirmGate: InstanceType<typeof ConfirmGate> }).confirmGate;
    (made.context as unknown as { emitEvent: unknown }).emitEvent = vi.fn(
      async (_actor: unknown, kind: string, details: string) => {
        if (kind !== ExecutionState.ACT_CONFIRM) return;
        const request = JSON.parse(details) as ConfirmRequest;
        made.requests.push(request);
        setTimeout(() => gate.answer(request.id, true, undefined, always));
      },
    );
    return made;
  }

  beforeEach(async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    for (const rule of await permissionRulesStore.list()) await permissionRulesStore.remove(rule.id);
  });

  it('offers Allow every time, and after it the next message on the same site goes without a card', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    const threadId = await runningThread();
    const first = answering(threadId, true);
    expect((await act(first.context, page, state, pressEnter)).proceed).toBe(true);
    expect(first.requests[0].always).toMatchObject({ kind: 'send', scope: TO_BOB });
    expect(await permissionRulesStore.list()).toHaveLength(1);

    // Tomorrow, another task, another message: no card
    state.fields = [{ label: 'Message', value: 'Running late, start without me.' }];
    const later = answering(await runningThread(), false);
    expect((await act(later.context, page, state, pressEnter)).proceed).toBe(true);
    expect(later.requests).toHaveLength(0);
    expect((await permissionRulesStore.list())[0].uses).toBe(1);
  });

  it('never lets a saved rule answer a run that read outside content, and offers none on its card', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    await permissionRulesStore.allow({ kind: 'send', scope: TO_BOB, label: 'x' });
    // An agent run marked tainted, one whose starter said nothing (fails closed), and a user chat marked tainted
    for (const fields of [
      { origin: 'agent' as const, tainted: true },
      { origin: 'agent' as const },
      { origin: 'whatsapp' as const },
      { origin: 'user' as const, tainted: true },
    ]) {
      const tainted = answering(await runningThread(fields), true);
      expect((await act(tainted.context, page, state, pressEnter)).proceed).toBe(true);
      expect(tainted.requests).toHaveLength(1);
      expect(tainted.requests[0]!.always).toBeUndefined();
    }
    // The rule is untouched: not used, and the "Allow every time" click saved nothing new
    expect(await permissionRulesStore.list()).toHaveLength(1);
    expect((await permissionRulesStore.list())[0]!.uses).toBe(0);
  });

  it('still lets a saved rule answer an agent run that is known to be clean', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    await permissionRulesStore.allow({ kind: 'send', scope: TO_BOB, label: 'x' });
    // An agent's chat always asks (unattended), so the rule is what answers
    const clean = answering(await runningThread({ origin: 'agent', tainted: false }), false);
    expect((await act(clean.context, page, state, pressEnter)).proceed).toBe(true);
    expect(clean.requests).toHaveLength(0);
  });

  it('Allow once saves nothing, and a rule for one site does not cover another', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    const once = answering(await runningThread(), false);
    await act(once.context, page, state, pressEnter);
    expect(await permissionRulesStore.list()).toHaveLength(0);

    await permissionRulesStore.allow({
      kind: 'send',
      scope: sendScope('other.example/compose', ['bob@example.com'], null),
      label: 'x',
    });
    const next = answering(await runningThread(), false);
    await act(next.context, page, state, pressEnter);
    expect(next.requests).toHaveLength(1);
  });

  it('still asks when a retried run would send where an earlier run already sent, even with a rule', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    await permissionRulesStore.allow({ kind: 'send', scope: TO_BOB, label: 'x' });
    const threadId = await runningThread();
    const first = answering(threadId, false);
    const sent = await act(first.context, page, state, pressEnter);
    expect(first.requests).toHaveLength(0);
    await verifyCommit(first.context, page, sent.proceed ? sent.commit : null);

    // The run is retried and the model rewords the same message: the card comes back, with no Allow every time
    await tick();
    await restart(threadId);
    state.fields = [{ label: 'Message', value: 'See you at ten o’clock.' }];
    const retry = answering(threadId, true);
    await act(retry.context, page, state, pressEnter);
    expect(retry.requests).toHaveLength(1);
    expect(retry.requests[0].repeat?.status).toBe('earlier');
    expect(retry.requests[0].always).toBeUndefined();
    expect(await permissionRulesStore.list()).toHaveLength(1);
  });

  it('neither offers nor uses a rule when the focus could not be read (an iframe)', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    await permissionRulesStore.allow({ kind: 'submit', scope: 'mail.example/compose', label: 'x' });
    const framed = {
      ...page,
      evaluateInPage: async (fn: unknown, arg: unknown) =>
        fn === readFocus ? { where: 'frame', element: null } : page.evaluateInPage(fn as never, arg as never),
    } as unknown as Page;
    const run = answering(await runningThread(), true);
    await act(run.context, framed, state, pressEnter);
    expect(run.requests).toHaveLength(1);
    expect(run.requests[0].always).toBeUndefined();
    expect(await permissionRulesStore.list()).toHaveLength(1);
  });
  it('keeps a rule the caller names (a Drive folder), instead of one for the page it happens to be on', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    const named = { kind: 'submit' as const, scope: 'drive:folder-1', label: 'Create Google Docs in folder-1' };
    const first = answering(await runningThread(), true);
    await act(first.context, page, state, { ...pressEnter, rule: named });
    expect(first.requests[0].always).toMatchObject({ scope: 'drive:folder-1' });
    expect(await permissionRulesStore.find('submit', 'drive:folder-1')).not.toBeNull();
    expect(await permissionRulesStore.find('send', TO_BOB)).toBeNull();

    const next = answering(await runningThread(), false);
    await act(next.context, page, state, { ...pressEnter, rule: named });
    expect(next.requests).toHaveLength(0);

    // Another folder is another place
    const other = answering(await runningThread(), false);
    await act(other.context, page, state, { ...pressEnter, rule: { ...named, scope: 'drive:folder-2' } });
    expect(other.requests).toHaveLength(1);
  });

  it('ignores a named rule of a kind that is always asked, and falls back to the page', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    const run = answering(await runningThread(), true);
    await act(run.context, page, state, {
      ...pressEnter,
      rule: { kind: 'delete' as never, scope: 'drive:folder-1', label: 'x' },
    });
    expect(run.requests[0].always).toMatchObject({ kind: 'send', scope: TO_BOB });
    expect(await permissionRulesStore.find('delete' as never, 'drive:folder-1')).toBeNull();
  });

  it('a saved "send mail" rule does not answer for a new recipient (#462)', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    await permissionRulesStore.allow({ kind: 'send', scope: TO_BOB, label: 'x' });
    for (const recipients of [['carol@example.com'], ['bob@example.com', 'carol@example.com']]) {
      state.recipients = recipients;
      const run = answering(await runningThread(), false);
      await act(run.context, page, state, pressEnter);
      expect(run.requests).toHaveLength(1);
    }
    // Bob alone, in another workspace, is asked too
    state.recipients = ['bob@example.com'];
    const elsewhere = answering(await runningThread({ origin: 'user', workspaceId: 'ws-2' }), false);
    await act(elsewhere.context, page, state, pressEnter);
    expect(elsewhere.requests).toHaveLength(1);
    expect((await permissionRulesStore.list())[0]!.uses).toBe(0);
  });

  it('offers no rule, and uses none, when the recipients cannot all be read', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    for (const read of [{ recipients: [] }, { recipients: ['bob@example.com'], recipientsUnread: true }]) {
      Object.assign(state, read);
      const run = answering(await runningThread(), true);
      await act(run.context, page, state, pressEnter);
      expect(run.requests).toHaveLength(1);
      expect(run.requests[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('never offers a rule in a chat started from WhatsApp or by voice, but a rule he made may answer there', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    const voice = await threadStore.create({ origin: 'voice' });
    for (const fields of [
      { origin: 'whatsapp' as const, tainted: false },
      { origin: 'voice' as const },
      { origin: 'user' as const, voiceThreadId: voice.id },
    ]) {
      const run = answering(await runningThread(fields), true);
      await act(run.context, page, state, pressEnter);
      expect(run.requests).toHaveLength(1);
      expect(run.requests[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(0);

    await permissionRulesStore.allow({ kind: 'send', scope: TO_BOB, label: 'x' });
    const byVoice = answering(await runningThread({ origin: 'voice' }), false);
    await act(byVoice.context, page, state, pressEnter);
    expect(byVoice.requests).toHaveLength(0);
  });

  it('keeps a rule for this task only when that is what the user picked', async () => {
    const { permissionRulesStore } = await import('@extension/storage');
    const threadId = await runningThread();
    const first = answering(threadId, 'task');
    await act(first.context, page, state, pressEnter);
    const [rule] = await permissionRulesStore.list();
    expect(rule).toMatchObject({ taskId: threadId });
    expect(rule!.expiresAt).toBeGreaterThan(Date.now());

    // The same task again: no card. Another task: the card
    state.fields = [{ label: 'Message', value: 'And one more thing.' }];
    const same = answering(threadId, false);
    await act(same.context, page, state, pressEnter);
    expect(same.requests).toHaveLength(0);
    const other = answering(await runningThread(), false);
    await act(other.context, page, state, pressEnter);
    expect(other.requests).toHaveLength(1);
  });
});
