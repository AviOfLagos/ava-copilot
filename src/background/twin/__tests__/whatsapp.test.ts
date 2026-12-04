import { beforeEach, describe, expect, it, vi } from 'vitest';

const brain = vi.hoisted(() => ({
  twinStatus: vi.fn(),
  twinObserve: vi.fn(),
  twinGuidance: vi.fn(),
  twinRecord: vi.fn(),
}));
vi.mock('../../companion/client', () => ({ companionClient: brain }));
vi.mock('../../log', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() }),
}));

import {
  forgetTwinState,
  liveChat,
  offerWhatsappDraft,
  recordWhatsappSend,
  stampTime,
  stampTimes,
  twinStyleFor,
} from '../whatsapp';

/** What the extension tells the twin about a chat it read. Every name and message is made up. */

const NOW = new Date(2026, 11, 3, 12, 0).getTime();

describe('the time of a message read on the page', () => {
  it('reads a stamp whose day cannot be a month', () => {
    expect(stampTime('10:15, 29/11/2026', NOW)).toBe(new Date(2026, 10, 29, 10, 15).getTime());
    expect(stampTime('9:05 PM, 11/29/2026', NOW)).toBe(new Date(2026, 10, 29, 21, 5).getTime());
    expect(stampTime('12:30 am, 2026-11-29', NOW)).toBe(new Date(2026, 10, 29, 0, 30).getTime());
  });

  it('gives no time rather than guess which number is the day', () => {
    expect(stampTime('10:15, 3/4/2026', NOW)).toBeNull();
    expect(stampTime('', NOW)).toBeNull();
    expect(stampTime('yesterday', NOW)).toBeNull();
    expect(stampTime('10:15, 31/02/2026', NOW)).toBeNull();
  });

  it('does not read a clock it cannot be sure of', () => {
    // "Afternoon" in another script: read as 24-hour it would be nine in the morning
    expect(stampTime('下午9:05, 2026/11/29', NOW)).toBeNull();
    expect(stampTime('9:05 p. m., 29/11/2026', NOW)).toBe(new Date(2026, 10, 29, 21, 5).getTime());
  });

  it('settles day and month once for a read, so no batch is half timed', () => {
    const at = (day: number, month: number, hour = 10) => new Date(2026, month - 1, day, hour, 15).getTime();
    // One day above 12 says which number is the day for all of them
    expect(stampTimes(['10:15, 29/11/2026', '10:15, 2/12/2026', '10:15, 3/12/2026'], NOW)).toEqual([
      at(29, 11),
      at(2, 12),
      at(3, 12),
    ]);
    // Read as day/month the second would be before the first: the order of the messages says month/day
    expect(stampTimes(['10:15, 1/12/2026', '10:15, 2/11/2026'], new Date(2027, 0, 1).getTime())).toEqual([
      at(12, 1),
      at(11, 2),
    ]);
    expect(stampTimes(['10:15, 5/11/2026', '10:15, 1/12/2026'], NOW)).toEqual([at(5, 11), at(1, 12)]);
    // Nothing settles it: none is timed, never some
    expect(stampTimes(['10:15, 2/3/2026', '11:15, 2/3/2026'], NOW)).toEqual([null, null]);
    // One that cannot be read leaves all untimed
    expect(stampTimes(['10:15, 29/11/2026', ''], NOW)).toEqual([null, null]);
    expect(stampTimes(['10:15, 29/11/2026', undefined], NOW)).toEqual([null, null]);
    expect(stampTimes([], NOW)).toEqual([]);
  });

  it('lets "never from the future" settle it', () => {
    // 2 December or 12 February: both are past. 5 December or 12 May: only one is.
    expect(stampTime('10:15, 2/12/2026', NOW)).toBeNull();
    expect(stampTime('10:15, 12/5/2026', new Date(2026, 4, 20).getTime())).toBe(
      new Date(2026, 4, 12, 10, 15).getTime(),
    );
  });
});

describe('a chat handed to the twin', () => {
  const them = (text: string, sender = 'Kemi Ade', stamp = '') => ({ from: 'them' as const, text, sender, stamp });
  const me = (text: string, stamp = '', sender = 'Dayo') => ({ from: 'me' as const, text, sender, stamp });

  it('is one person when every message of theirs carries the chat’s name', () => {
    const chat = liveChat(
      'Kemi Ade',
      [them('are you coming?', 'kemi ade', '10:15, 29/11/2026'), me('yes o', '10:16, 29/11/2026')],
      NOW,
    );
    expect(chat).toMatchObject({ platform: 'whatsapp', chat: 'Kemi Ade', group: false });
    expect(chat!.messages).toEqual([
      { mine: false, text: 'are you coming?', at: new Date(2026, 10, 29, 10, 15).getTime() },
      { mine: true, text: 'yes o', at: new Date(2026, 10, 29, 10, 16).getTime() },
    ]);
  });

  it('takes a name written two ways on the page for the same name', () => {
    // A mark that does not show, a non-breaking space and an emoji the header draws as a picture
    const chat = liveChat('Kemi Ade', [them('hello', '\u202aKemi\u00a0Ade 🌸\u202c')], NOW);
    expect(chat!.group).toBe(false);
  });

  it('lets go of a contact’s emoji only when the chat’s own name has none', () => {
    // A flag on their messages that the title does not draw: still the one person
    expect(liveChat('Kemi Ade', [them('hello', 'Kemi Ade 🇬🇧')], NOW)!.group).toBe(false);
    expect(liveChat('Kemi Ade 🇬🇧', [them('hello', 'Kemi Ade 🇬🇧')], NOW)!.group).toBe(false);
    // A group named after one of its people, with an emoji: not that person, even when only they spoke
    expect(liveChat('Ada 💍', [them('hello', 'Ada')], NOW)!.group).toBe(true);
  });

  it('is a group as soon as someone else speaks in it, and says who', () => {
    const chat = liveChat(
      'Choir Friends',
      [them('hello', 'Kemi Ade'), them('hi all', 'Tobi Ojo'), me('good morning')],
      NOW,
    );
    expect(chat!.group).toBe(true);
    expect(chat!.messages.map(message => message.sender)).toEqual(['Kemi Ade', 'Tobi Ojo', undefined]);
  });

  it('never hands over a bubble the page names no sender for: a photo, a voice note, a deleted message', () => {
    // What is read of such a bubble is its time and labels, on either side
    const chat = liveChat(
      'Kemi Ade',
      [
        them('10:14', ''),
        them('are you coming?'),
        me('10:15', '', ''),
        me('You deleted this message10:16', '', ''),
        me('yes o'),
      ],
      NOW,
    );
    expect(chat!.messages.map(message => [message.mine, message.text])).toEqual([
      [false, 'are you coming?'],
      [true, 'yes o'],
    ]);
    // But it says where one stood: the twin must not take the two messages around it for neighbours
    expect(chat!.messages.map(message => message.gap ?? false)).toEqual([true, true]);
    const plain = liveChat('Kemi Ade', [them('are you coming?'), me('yes o'), them('10:20', ''), them('ok')], NOW);
    expect(plain!.messages.map(message => message.gap ?? false)).toEqual([false, false, true]);
  });

  it('is not handed over when the page does not say who sent what', () => {
    expect(liveChat('Kemi Ade', [them('hello', ''), me('hi')], NOW)).toBeNull();
    expect(liveChat('Kemi Ade', [me('hi')], NOW)).toBeNull();
    expect(liveChat('  ', [them('hello')], NOW)).toBeNull();
    expect(liveChat('Kemi Ade', [them('   ')], NOW)).toBeNull();
  });
});

describe('what leaves the extension', () => {
  const read = [
    { from: 'them' as const, text: 'are you coming?', sender: 'Kemi Ade', stamp: '10:15, 29/11/2026' },
    { from: 'me' as const, text: 'yes o', sender: 'Dayo', stamp: '10:16, 29/11/2026' },
    { from: 'them' as const, text: 'bring the flyer', sender: 'Kemi Ade', stamp: '10:17, 29/11/2026' },
  ];
  const guidance = (text: string | null, on = true) => ({ ok: true, on, text, version: 1, sensitive: null });

  beforeEach(() => {
    forgetTwinState();
    for (const call of Object.values(brain)) call.mockReset();
    brain.twinStatus.mockResolvedValue({ ok: true, on: true });
    brain.twinObserve.mockResolvedValue({ ok: true, on: true, added: 3 });
    brain.twinGuidance.mockResolvedValue(guidance('- Writes short, in lower case.'));
    brain.twinRecord.mockResolvedValue({ ok: true, on: true, learned: true });
  });

  it('sends nothing of a chat while the twin is off, and asks again only after a short while', async () => {
    brain.twinStatus.mockResolvedValue({ ok: true, on: false });
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBeNull();
    expect(await twinStyleFor('Kemi Ade', read, NOW + 10_000)).toBeNull();
    expect(brain.twinStatus).toHaveBeenCalledTimes(1);
    expect(brain.twinStatus).toHaveBeenCalledWith();
    expect(brain.twinObserve).not.toHaveBeenCalled();
    expect(brain.twinGuidance).not.toHaveBeenCalled();
    // He turned it on meanwhile: noticed within the minute
    brain.twinStatus.mockResolvedValue({ ok: true, on: true });
    expect(await twinStyleFor('Kemi Ade', read, NOW + 40_000)).toBe('- Writes short, in lower case.');
  });

  it('never remembers that the twin is on: turned off, the very next read stays in the extension', async () => {
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBe('- Writes short, in lower case.');
    expect(brain.twinObserve).toHaveBeenCalledTimes(1);
    brain.twinStatus.mockResolvedValue({ ok: true, on: false });
    // The reply to the chat read while it was on is not told
    await recordWhatsappSend('Kemi Ade', 'On my way with it.', NOW + 1000);
    expect(brain.twinStatus).toHaveBeenCalledTimes(2);
    const group = [...read, { from: 'them' as const, text: 'me too', sender: 'Tobi Ojo', stamp: '10:18, 29/11/2026' }];
    expect(await twinStyleFor('Kemi Ade', read, NOW + 2000)).toBeNull();
    expect(await twinStyleFor('Choir Friends', group, NOW + 3000)).toBeNull();
    expect(brain.twinObserve).toHaveBeenCalledTimes(1);
    expect(brain.twinGuidance).toHaveBeenCalledTimes(1);
    expect(brain.twinRecord).not.toHaveBeenCalled();
  });

  it('stops asking for a while when an answer says the twin went off in between', async () => {
    brain.twinGuidance.mockResolvedValue(guidance(null, false));
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBeNull();
    expect(await twinStyleFor('Kemi Ade', read, NOW + 5000)).toBeNull();
    expect(brain.twinStatus).toHaveBeenCalledTimes(1);
    expect(brain.twinObserve).toHaveBeenCalledTimes(1);
  });

  it('sends nothing, and breaks nothing, when Ava Brain is away', async () => {
    brain.twinStatus.mockRejectedValue(new Error('not paired'));
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBeNull();
    expect(brain.twinObserve).not.toHaveBeenCalled();
    brain.twinStatus.mockResolvedValue({ ok: true, on: true });
    brain.twinObserve.mockRejectedValue(new Error('down'));
    brain.twinGuidance.mockRejectedValue(new Error('down'));
    expect(await twinStyleFor('Kemi Ade', read, NOW + 60_000)).toBeNull();
  });

  it('hands over a chat with one person, and asks how he writes to them about their last message', async () => {
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBe('- Writes short, in lower case.');
    expect(brain.twinObserve).toHaveBeenCalledWith(expect.objectContaining({ chat: 'Kemi Ade', group: false }));
    expect(brain.twinGuidance).toHaveBeenCalledWith({
      platform: 'whatsapp',
      chat: 'Kemi Ade',
      incoming: 'bring the flyer',
      cloud: true,
    });
  });

  it('gives a group no one person’s style, even when it is named like a contact', async () => {
    const group = [...read, { from: 'them' as const, text: 'me too', sender: 'Tobi Ojo', stamp: '10:18, 29/11/2026' }];
    expect(await twinStyleFor('Kemi Ade', group, NOW)).toBeNull();
    expect(brain.twinObserve).toHaveBeenCalledWith(expect.objectContaining({ group: true }));
    expect(brain.twinGuidance).not.toHaveBeenCalled();
  });

  it('asks for no style when the page did not say who wrote what', async () => {
    expect(await twinStyleFor('Kemi Ade', [{ from: 'them', text: 'hello' }], NOW)).toBeNull();
    expect(brain.twinStatus).not.toHaveBeenCalled();
  });

  it('teaches a reply sent as drafted, with what it answered, and only once', async () => {
    await twinStyleFor('Kemi Ade', read, NOW);
    await recordWhatsappSend('Kemi Ade', 'On my way with it.', NOW + 60_000);
    expect(brain.twinRecord).toHaveBeenCalledWith({
      platform: 'whatsapp',
      chat: 'Kemi Ade',
      incoming: 'bring the flyer',
      offered: 'On my way with it.',
      kind: 'used',
      final: 'On my way with it.',
    });
    // A second reply is not an answer to the same message
    await recordWhatsappSend('Kemi Ade', 'Outside now.', NOW + 90_000);
    expect(brain.twinRecord).toHaveBeenCalledTimes(1);
  });

  it('tells the twin a draft is in the box, and still knows what the send answers', async () => {
    await twinStyleFor('Kemi Ade', read, NOW);
    await offerWhatsappDraft('Kemi Ade', 'On my way with it.', NOW + 30_000);
    expect(brain.twinRecord).toHaveBeenCalledWith({
      platform: 'whatsapp',
      chat: 'Kemi Ade',
      incoming: 'bring the flyer',
      offered: 'On my way with it.',
      kind: 'offered',
    });
    await recordWhatsappSend('Kemi Ade', 'On my way with it.', NOW + 60_000);
    expect(brain.twinRecord).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'used' }));
    expect(brain.twinRecord).toHaveBeenCalledTimes(2);
  });

  it('offers nothing for a chat it did not just read to the end of their words', async () => {
    await offerWhatsappDraft('Kemi Ade', 'On my way with it.', NOW);
    await twinStyleFor('Kemi Ade', read, NOW);
    await offerWhatsappDraft('Tobi Ojo', 'On my way with it.', NOW + 1000);
    await offerWhatsappDraft('Kemi Ade', '  ', NOW + 1000);
    await offerWhatsappDraft('Kemi Ade', 'On my way with it.', NOW + 31 * 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
    brain.twinRecord.mockRejectedValue(new Error('down'));
    await twinStyleFor('Kemi Ade', read, NOW + 32 * 60_000);
    await expect(offerWhatsappDraft('Kemi Ade', 'On my way with it.', NOW + 33 * 60_000)).resolves.toBeUndefined();
  });

  it('teaches nothing it would have to guess', async () => {
    // A chat not read: what the reply answered is not known
    await recordWhatsappSend('Kemi Ade', 'hello', NOW);
    // Read too long ago
    await twinStyleFor('Kemi Ade', read, NOW);
    await recordWhatsappSend('Kemi Ade', 'hello', NOW + 31 * 60_000);
    // No words
    await twinStyleFor('Kemi Ade', read, NOW);
    await recordWhatsappSend('Kemi Ade', '   ', NOW + 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
  });

  it('pairs a reply only with words the read ended on', async () => {
    // He had answered already: a reply sent next answers nothing that was read
    await twinStyleFor('Kemi Ade', read.slice(0, 2), NOW);
    expect(brain.twinGuidance).toHaveBeenLastCalledWith(expect.objectContaining({ incoming: '' }));
    await recordWhatsappSend('Kemi Ade', 'running late', NOW + 60_000);
    // Her last bubble is a voice note, which the page names no sender for: the reply answers that, not her text
    await twinStyleFor('Kemi Ade', [...read, { from: 'them' as const, text: '0:12', stamp: '' }], NOW);
    await recordWhatsappSend('Kemi Ade', 'ok will listen', NOW + 60_000);
    // A read that ended on her words, then a later read that did not: the first is forgotten
    await twinStyleFor('Kemi Ade', read, NOW);
    await twinStyleFor('Kemi Ade', [...read, { from: 'me' as const, text: 'ok', sender: 'Dayo', stamp: '' }], NOW);
    await recordWhatsappSend('Kemi Ade', 'one more thing', NOW + 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
  });

  it('never files one chat’s message under another chat whose name looks alike', async () => {
    await twinStyleFor('Mum', [{ from: 'them', text: 'call me', sender: 'Mum', stamp: '' }], NOW);
    await recordWhatsappSend('mum', 'calling now', NOW + 60_000);
    await recordWhatsappSend('Mum 2', 'calling now', NOW + 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
    await recordWhatsappSend(' Mum ', 'calling now', NOW + 60_000);
    expect(brain.twinRecord).toHaveBeenCalledWith(expect.objectContaining({ chat: 'Mum', incoming: 'call me' }));
  });

  it('teaches nothing from a reply in a group, even one read as a person before', async () => {
    await twinStyleFor('Choir Friends', [{ from: 'them', text: 'hi', sender: 'Choir Friends', stamp: '' }], NOW);
    const group = [...read, { from: 'them' as const, text: 'me too', sender: 'Tobi Ojo', stamp: '10:18, 29/11/2026' }];
    await twinStyleFor('Choir Friends', group, NOW);
    await recordWhatsappSend('Choir Friends', 'hello all', NOW + 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
  });
});
