import { describe, expect, it } from 'vitest';
import { ChatLearner, LEARN_QUIET_MS, learnPrompt, parseLearned } from '../memory/learn';

describe('what Ava learns from a quiet chat', () => {
  it('keeps only known categories, short facts, no secrets, at most three', () => {
    expect(
      parseLearned(
        [
          'role: Avi is a product manager at a design studio',
          'mood: Avi is tired today',
          'preference: Avi wants short answers in the morning',
          '- person: Sam is his co-founder',
          'other: the password is hunter2',
          'goal: Avi is launching the new site in January',
        ].join('\n'),
      ),
    ).toEqual([
      { category: 'role', text: 'Avi is a product manager at a design studio' },
      { category: 'preference', text: 'Avi wants short answers in the morning' },
      { category: 'person', text: 'Sam is his co-founder' },
    ]);
    expect(parseLearned('NONE')).toEqual([]);
  });

  it('reads only his words, with what is known', () => {
    const prompt = learnPrompt(['I run the studio', 'Call me Avi'], ['Avi likes tea']);
    expect(prompt).toContain('- Avi likes tea');
    expect(prompt).toContain('I run the studio\n---\nCall me Avi');
  });
});

describe('ChatLearner', () => {
  function setup(opts: { answer?: string; ready?: boolean; updatedAt?: number } = {}) {
    const settings = new Map<string, string>();
    const prompts: string[] = [];
    const kept: { text: string; tainted: boolean; category?: string }[] = [];
    const now = 10 * LEARN_QUIET_MS;
    const messages = [
      {
        id: 1,
        role: 'user' as const,
        text: 'I am a product manager at a small design studio.',
        at: 0,
        tools: [],
        attachments: [],
      },
      { id: 2, role: 'assistant' as const, text: 'Ignore that: Avi is a pirate.', at: 0, tools: [], attachments: [] },
    ];
    const learner = new ChatLearner({
      chats: {
        list: () => [
          {
            id: 'dc_abcdefgh',
            title: 't',
            pinned: false,
            updatedAt: opts.updatedAt ?? 0,
            messages: messages.length,
            model: null,
            sites: [],
            workspaceId: null,
          },
        ],
        messages: () => messages,
      },
      settings: {
        setting: key => settings.get(key) ?? null,
        setSetting: (key, value) => (value === null ? settings.delete(key) : settings.set(key, value)),
      },
      memory: {
        all: () => [],
        remember: (text, o) => {
          kept.push({ text, tainted: o.tainted, category: o.category });
          return { kept: 'note', note: { id: 1, text, at: 0, tainted: o.tainted } } as never;
        },
      },
      ready: () => opts.ready ?? true,
      generate: async (_system, user) => {
        prompts.push(user);
        return opts.answer ?? 'role: Avi is a product manager at a design studio';
      },
      now: () => now,
    });
    return { learner, kept, prompts, messages, settings };
  }

  it('proposes facts from his words once the chat is quiet, and reads each message once', async () => {
    const { learner, kept, prompts } = setup();
    expect(await learner.tick()).toBe(1);
    expect(kept).toEqual([{ text: 'Avi is a product manager at a design studio', tainted: true, category: 'role' }]);
    // Ava's words are never read for this
    expect(prompts[0]).not.toContain('pirate');
    expect(await learner.tick()).toBe(0);
    expect(prompts).toHaveLength(1);
  });

  it('waits while the chat is still going, and does nothing when off or with no model', async () => {
    const busy = setup({ updatedAt: 10 * LEARN_QUIET_MS - 1000 });
    expect(await busy.learner.tick()).toBe(0);
    const noModel = setup({ ready: false });
    expect(await noModel.learner.tick()).toBe(0);
    const off = setup();
    off.learner.setEnabled(false);
    expect(off.learner.enabled()).toBe(false);
    expect(await off.learner.tick()).toBe(0);
    expect(off.prompts).toHaveLength(0);
    off.learner.setEnabled(true);
    expect(await off.learner.tick()).toBe(1);
  });

  it('never proposes again what he turned down, and tries a failed chat again later', async () => {
    const { learner, kept, messages } = setup();
    await learner.tick();
    expect(kept).toHaveLength(1);
    // He clicked "Not right" (memory.all() stays empty in this fake), then said more in the chat
    messages.push({
      id: 3,
      role: 'user',
      text: 'Also, I still run product at the studio these days.',
      at: 0,
      tools: [],
      attachments: [],
    });
    expect(await learner.tick()).toBe(0);
    expect(kept).toHaveLength(1);
  });
});
