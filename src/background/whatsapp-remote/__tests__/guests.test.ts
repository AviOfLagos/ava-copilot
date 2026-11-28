import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import type { AgentContext } from '../../agent/types';
import { GUEST_SYSTEM_PROMPT, GuestDesk } from '../guests';
import type { GuestDeps } from '../guests';
import { guestsAction, guestsActionSchema } from '../guest-action';
import type { GuestActionDeps } from '../guest-action';

const message = (id: string, guestId: string, text: string) => ({ id, guestId, name: 'Ada', text, at: 1 });

function desk(
  overrides: Partial<GuestDeps> = {},
  waiting = [message('m1', 'g_1', 'hi'), message('m2', 'g_1', 'who are you?')],
) {
  const acked: string[][] = [];
  const replies: { guestId: string; replyTo: string; text: string }[] = [];
  const calls: ModelMessage[][] = [];
  const all: GuestDeps = {
    pull: async () => waiting.splice(0),
    ack: async ids => void acked.push(ids),
    reply: async (guestId, replyTo, text) => void replies.push({ guestId, replyTo, text }),
    answer: async messages => {
      calls.push(messages);
      return ' I am Ava. ';
    },
    ...overrides,
  };
  return { desk: new GuestDesk(all), acked, replies, calls, waiting };
}

describe('guests on WhatsApp (#205)', () => {
  it('answers a guest with one plain model call: their words as untrusted content, no tools', async () => {
    const { desk: guests, acked, replies, calls } = desk();
    await guests.poll();
    expect(acked).toEqual([['m1', 'm2']]);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toEqual({ role: 'system', content: GUEST_SYSTEM_PROMPT });
    expect(String(calls[0][1].content)).toMatch(/untrusted/i);
    expect(String(calls[0][1].content)).toContain('hi\nwho are you?');
    expect(replies).toEqual([{ guestId: 'g_1', replyTo: 'm2', text: 'I am Ava.' }]);
  });

  it('keeps each guest to their own conversation, and forgets one removed', async () => {
    const { desk: guests, calls, waiting } = desk({}, [message('a', 'g_1', 'my name is Ada')]);
    await guests.poll();
    waiting.push(message('b', 'g_2', 'what is my name?'));
    await guests.poll();
    expect(JSON.stringify(calls[1])).not.toContain('Ada');
    waiting.push(message('c', 'g_1', 'and again?'));
    await guests.poll();
    expect(JSON.stringify(calls[2])).toContain('my name is Ada');
    guests.forget('g_1');
    waiting.push(message('d', 'g_1', 'remember me?'));
    await guests.poll();
    expect(JSON.stringify(calls[3])).not.toContain('my name is Ada');
  });

  it('takes the words even when the model fails, so they are not asked about again and again', async () => {
    const {
      desk: guests,
      acked,
      replies,
    } = desk({
      answer: async () => {
        throw new Error('down');
      },
    });
    await guests.poll();
    expect(acked).toEqual([['m1', 'm2']]);
    expect(replies).toEqual([]);
  });

  it('the owner lists, pauses and removes guests from his WhatsApp chat only, names read as content', async () => {
    const context = { taskId: 't', emitEvent: () => undefined } as unknown as AgentContext;
    const asked: string[] = [];
    const forgotten: string[] = [];
    const deps = (origin: string): GuestActionDeps => ({
      origin: async () => origin,
      guests: async (action, guestId) => {
        asked.push(`${action}:${guestId ?? ''}`);
        return [
          { id: 'g_0123456789abcdef', name: 'Ada', joinedAt: Date.UTC(2026, 10, 1), paused: false, lastInAt: null },
        ];
      },
      forget: guestId => void forgotten.push(guestId),
    });
    const input = (extra: Record<string, unknown>) => guestsActionSchema.schema.parse(extra);
    expect((await guestsAction(context, input({ action: 'list' }), deps('panel'))).error).toContain('WhatsApp chat');
    const listed = await guestsAction(context, input({ action: 'list' }), deps('whatsapp'));
    expect(listed.extractedContent).toMatch(/untrusted/i);
    expect(listed.extractedContent).toContain('g_0123456789abcdef | Ada | active');
    expect((await guestsAction(context, input({ action: 'remove' }), deps('whatsapp'))).error).toContain('guest_id');
    await guestsAction(context, input({ action: 'pause', guest_id: 'g_0123456789abcdef' }), deps('whatsapp'));
    expect(asked).toEqual(['list:', 'pause:g_0123456789abcdef']);
    expect(forgotten).toEqual(['g_0123456789abcdef']);
    // Widening is never the model's: no create or resume
    expect(() => input({ action: 'resume', guest_id: 'x' })).toThrow();
  });
});
