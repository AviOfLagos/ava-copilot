import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHAT_WATCHER_CONFIG } from '@src/shared/lib/chat-watcher';
import { SeenMessages } from '../seen';

const state = vi.hoisted(() => ({
  config: null as unknown,
  header: 'Family',
  calls: [] as string[],
  reply: 'It opens a fix PR when CI fails.',
  reads: 0,
}));

vi.mock('@extension/storage', () => ({ chatWatcherStore: { getConfig: async () => state.config } }));
vi.mock('../../agent/messages/utils', () => ({ wrapUntrustedContent: (t: string) => t }));
vi.mock('../../llm/generate', () => ({
  generatePlainText: async () => {
    state.calls.push('model');
    return state.reply;
  },
}));
vi.mock('../../models/light', () => ({ lightModel: async () => ({ chatModel: {} }) }));
vi.mock('../../inbox/store', () => ({ addInboxItem: async () => undefined }));
vi.mock('../../log', () => ({ createLogger: () => ({ info() {}, warning() {}, error() {} }) }));
vi.mock('../../whatsapp/selectors', () => ({ whatsappSelectors: async () => ({}) }));
vi.mock('../../whatsapp/page', () => ({ readOpenChat: 'readOpenChat' }));
vi.mock('../observer', () => ({ installObserver: 'installObserver', typeIfChat: 'typeIfChat' }));
vi.mock('../../whatsapp/tab', () => ({
  findWhatsappTab: async () => ({ id: 7 }),
  probeTab: async () => ({ state: 'chat_open', header: state.header, composerText: '', outgoing: 0 }),
  runInTab: async (_tab: number, fn: string, arg: { send?: boolean }) => {
    state.calls.push(fn === 'typeIfChat' ? (arg.send ? 'sendReply' : 'draftReply') : fn);
    if (fn === 'readOpenChat')
      return [{ from: 'them', sender: 'Tomi', stamp: `t${++state.reads}`, text: 'Ava, how does suture work?' }];
    return { ok: true, text: '' };
  },
}));

const chrome = { storage: { session: { get: async () => ({}), set: async () => undefined } } };
vi.stubGlobal('chrome', chrome);

const config = (mode: 'draft' | 'auto' = 'draft') => ({
  ...DEFAULT_CHAT_WATCHER_CONFIG,
  chats: [{ platform: 'whatsapp-web', chatId: 'Ellum Devs - same', mode, knowledge: 'Suture fixes tests.' }],
});

describe('watcher on the WhatsApp Web tab', () => {
  beforeEach(() => {
    state.calls.length = 0;
    state.config = config();
    vi.resetModules();
  });

  it('never reads a chat that is not on the list', async () => {
    state.header = 'Family';
    const { onPoke } = await import('../watch');
    await onPoke();
    expect(state.calls).toEqual([]);
  });

  it('reads nothing while the kill switch is on', async () => {
    state.header = 'Ellum Devs - same';
    state.config = { ...config(), off: true };
    const { onPoke } = await import('../watch');
    await onPoke();
    expect(state.calls).toEqual([]);
  });

  it("marks a chat's existing messages as seen on first sight and answers only what arrives after", async () => {
    state.header = 'Ellum Devs - same';
    const { onPoke } = await import('../watch');
    await onPoke(); // first sight: history, no answer
    expect(state.calls).toEqual(['readOpenChat']);
    state.calls.length = 0;
    await onPoke(); // a new message (new stamp)
    expect(state.calls).toEqual(['readOpenChat', 'model', 'draftReply']);
  });

  it('does not type if the kill switch is flipped while the reply is being written', async () => {
    state.header = 'Ellum Devs - same';
    const mod = await import('../watch');
    await mod.onPoke();
    state.reply = 'It opens a fix PR.';
    const original = state.config;
    // The model call flips the switch, as an owner pausing mid-reply would
    const gen = await import('../../llm/generate');
    const spy = vi.spyOn(gen, 'generatePlainText').mockImplementation(async () => {
      state.config = { ...(original as object), off: true };
      return 'It opens a fix PR.';
    });
    state.calls.length = 0;
    await mod.onPoke();
    expect(state.calls).not.toContain('draftReply');
    expect(state.calls).not.toContain('sendReply');
    spy.mockRestore();
  });

  it('draft mode types the reply but never clicks send; auto mode clicks send', async () => {
    state.header = 'Ellum Devs - same';
    let mod = await import('../watch');
    await mod.onPoke();
    await mod.onPoke();
    expect(state.calls).not.toContain('sendReply');
    vi.resetModules();
    state.calls.length = 0;
    state.config = config('auto');
    mod = await import('../watch');
    await mod.onPoke();
    await mod.onPoke();
    expect(state.calls).toContain('sendReply');
  });
});

describe('SeenMessages', () => {
  it('seeds on first sight, then returns only new messages once', () => {
    const seen = new SeenMessages();
    const a = { sender: 'A', stamp: '1', text: 'old' };
    const b = { sender: 'A', stamp: '2', text: 'new' };
    expect(seen.fresh('c', [a])).toEqual([]);
    expect(seen.fresh('c', [a, b])).toEqual([b]);
    expect(seen.fresh('c', [a, b])).toEqual([]);
  });
  it('survives a restart through toJSON', () => {
    const seen = new SeenMessages();
    seen.fresh('c', [{ text: 'x' }]);
    expect(new SeenMessages(seen.toJSON()).fresh('c', [{ text: 'x' }, { text: 'y' }])).toEqual([{ text: 'y' }]);
  });
});
