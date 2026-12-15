import { describe, expect, it } from 'vitest';
import type { ChatToolStep, InteractionView } from '@protocol';
import type { ChatLine } from '../chat';
import { choiceKey, choicesFor } from '../chat/AskCard';
import { chatContext, contextEmpty, contextPaneOpen, foundIn, keepContextPane } from '../chat/context';
import { parseInline } from '../chat/markdown';

// Sample data only: invented people and files
const step = (name: string, output: unknown, input: unknown = {}, ok = true): ChatToolStep => ({
  id: `${name}-${Math.random()}`,
  name,
  input: JSON.stringify(input),
  output: typeof output === 'string' ? output : JSON.stringify(output),
  ok,
});
const ava = (id: string, tools: ChatToolStep[]): ChatLine => ({ id, role: 'ava', text: 'Done.', at: 1, tools });
const you = (id: string): ChatLine => ({ id, role: 'you', text: 'What is left?', at: 1 });

const request = (over: Partial<InteractionView> = {}): InteractionView => ({
  id: 'int_1',
  kind: 'approval',
  origin: { kind: 'chat' },
  status: 'open',
  createdAt: 1,
  expiresAt: 999,
  settledAt: null,
  approval: { action: 'Send a WhatsApp message, with:\nHi', code: '1234', canAlways: false },
  answer: null,
  ...over,
});

describe('the context pane', () => {
  it('lists what the newest answer used, and the people and tasks the chat touched', () => {
    const lines = [
      you('1'),
      ava('2', [
        step('find_people', {
          found: [{ id: 'p1', title: 'Rosa Field', text: 'Runs the venue\nContacts: rosa@x.example' }],
        }),
      ]),
      you('3'),
      ava('4', [
        step('search_knowledge', { found: [{ id: 'k1', title: 'Launch brief.pdf' }] }),
        step('read_web_page', 'Page text', { url: 'https://northwind.example/beta' }),
        step('list_tasks', { found: [{ id: 't1', title: 'Draft launch email', facts: { status: 'doing' } }] }),
        step('add_task', { added: true, id: 't2' }, { title: 'Book the venue call' }),
      ]),
    ];
    const context = chatContext(lines, [request()]);
    expect(context.used).toMatchObject([
      { title: 'Launch brief.pdf', detail: 'Knowledge' },
      { title: 'northwind.example/beta', detail: 'Web page' },
    ]);
    expect(context.people).toMatchObject([{ title: 'Rosa Field', detail: 'Runs the venue' }]);
    expect(context.tasks).toMatchObject([
      { title: 'Book the venue call', detail: 'Added by Ava · To do' },
      { title: 'Draft launch email', detail: 'Ava · working on it' },
    ]);
    expect(context.waiting).toMatchObject([
      { title: 'Send a WhatsApp message, with:', detail: 'Waits for your click' },
    ]);
  });

  it('leaves out failed steps, settled requests and duplicates', () => {
    const found = { found: [{ id: 'p1', title: 'Rosa Field' }] };
    const lines = [
      ava('1', [step('find_people', found), step('find_people', found), step('find_people', found, {}, false)]),
    ];
    const context = chatContext(lines, [request({ status: 'answered' })]);
    expect(context.people).toHaveLength(1);
    expect(context.waiting).toEqual([]);
    expect(contextEmpty(chatContext([you('1')], []))).toBe(true);
  });

  it('still reads the titles of an answer cut short', () => {
    const cut = '{"found":[{"id":"k1","title":"Pricing \\"v2\\" notes","text":"…"},{"id":"k2","title":"Launch pl';
    expect(foundIn(cut)).toEqual([{ title: 'Pricing "v2" notes' }]);
    expect(foundIn('not json')).toEqual([]);
  });

  it('is open unless he closed it, and remembers', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    expect(contextPaneOpen(storage)).toBe(true);
    keepContextPane(false, storage);
    expect(contextPaneOpen(storage)).toBe(false);
  });
});

describe('the permission block', () => {
  it('numbers the choices the request offers, Deny last', () => {
    expect(choicesFor(request())).toEqual(['once', 'deny']);
    const all = request({ approval: { action: 'x', code: null, canAlways: true, canJob: true } });
    expect(choicesFor(all)).toEqual(['once', 'job', 'always', 'deny']);
  });

  it('numbers nothing that must be held or answered in Brave', () => {
    const card = { ask: 'Delete?', effect: 'Gone', final: true, where: null, payload: '', payloadCut: false, why: 'x' };
    expect(
      choicesFor(request({ approval: { action: 'x', code: null, canAlways: false, card: { ...card, hold: true } } })),
    ).toEqual([]);
    expect(choicesFor(request({ browser: { handover: false, canAnswer: true } }))).toEqual([]);
  });

  it('takes only a bare number key', () => {
    const key = (k: string, mods = {}) => ({
      key: k,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    });
    expect(choiceKey(key('1'))).toBe(0);
    expect(choiceKey(key('3'))).toBe(2);
    expect(choiceKey(key('0'))).toBeNull();
    expect(choiceKey(key('1', { metaKey: true }))).toBeNull();
    expect(choiceKey(key('a'))).toBeNull();
  });
});

describe('@ references', () => {
  it('shows @names as references, but not email addresses', () => {
    expect(parseInline('Ask @Rosa about it.')).toEqual([
      { kind: 'text', text: 'Ask ' },
      { kind: 'ref', text: '@Rosa' },
      { kind: 'text', text: ' about it.' },
    ]);
    expect(parseInline('Mail rosa@x.example').every(node => node.kind === 'text')).toBe(true);
  });
});
