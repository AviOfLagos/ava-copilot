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

import { forgetTwinState, liveChat, recordWhatsappSend, stampTime, stampTimes, twinStyleFor } from '../whatsapp';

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

  it('sends nothing of a chat while the twin is off, and asks again only after a while', async () => {
    brain.twinStatus.mockResolvedValue({ ok: true, on: false });
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBeNull();
    expect(await twinStyleFor('Kemi Ade', read, NOW + 60_000)).toBeNull();
    expect(brain.twinStatus).toHaveBeenCalledTimes(1);
    expect(brain.twinStatus).toHaveBeenCalledWith();
    expect(brain.twinObserve).not.toHaveBeenCalled();
    expect(brain.twinGuidance).not.toHaveBeenCalled();
    // He turned it on meanwhile: noticed once the answer is old
    brain.twinStatus.mockResolvedValue({ ok: true, on: true });
    expect(await twinStyleFor('Kemi Ade', read, NOW + 3 * 60_000)).toBe('- Writes short, in lower case.');
  });

  it('sends nothing, and breaks nothing, when Ava Brain is away', async () => {
    brain.twinStatus.mockRejectedValue(new Error('not paired'));
    expect(await twinStyleFor('Kemi Ade', read, NOW)).toBeNull();
    expect(brain.twinObserve).not.toHaveBeenCalled();
    brain.twinStatus.mockResolvedValue({ ok: true, on: true });
    brain.twinObserve.mockRejectedValue(new Error('down'));
    brain.twinGuidance.mockRejectedValue(new Error('down'));
    expect(await twinStyleFor('Kemi Ade', read, NOW + 3 * 60_000)).toBeNull();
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

  it('teaches a sent reply with what it answered: as drafted, or as he changed it', async () => {
    await twinStyleFor('Kemi Ade', read, NOW);
    await recordWhatsappSend('Kemi Ade', 'On my way with it.', 'On my way with it.', NOW + 60_000);
    expect(brain.twinRecord).toHaveBeenLastCalledWith({
      platform: 'whatsapp',
      chat: 'Kemi Ade',
      incoming: 'bring the flyer',
      offered: 'On my way with it.',
      kind: 'used',
      final: 'On my way with it.',
    });
    await recordWhatsappSend('Kemi Ade', 'On my way with it.', 'on my way o', NOW + 60_000);
    expect(brain.twinRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ offered: 'On my way with it.', kind: 'edited', final: 'on my way o' }),
    );
  });

  it('teaches nothing it would have to guess', async () => {
    // A chat not read: what the reply answered is not known
    await recordWhatsappSend('Kemi Ade', 'hello', 'hello', NOW);
    await twinStyleFor('Kemi Ade', read, NOW);
    // Read too long ago
    await recordWhatsappSend('Kemi Ade', 'hello', 'hello', NOW + 31 * 60_000);
    // Nothing stood in the box
    await recordWhatsappSend('Kemi Ade', 'hello', '  ', NOW + 60_000);
    // Several lines, changed: the box does not give its lines
    await recordWhatsappSend('Kemi Ade', 'hello\nsee you at 5', 'hello see you at 6', NOW + 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
    // Several lines, unchanged: sent as drafted, with its lines
    await recordWhatsappSend(
      'Kemi Ade',
      'hello\nsee you at 5',
      'hellosee you at 5'.replace('hello', 'hello '),
      NOW + 60_000,
    );
    expect(brain.twinRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'used', final: 'hello\nsee you at 5' }),
    );
  });

  it('teaches nothing from a reply in a group', async () => {
    const group = [...read, { from: 'them' as const, text: 'me too', sender: 'Tobi Ojo', stamp: '10:18, 29/11/2026' }];
    await twinStyleFor('Choir Friends', group, NOW);
    await recordWhatsappSend('Choir Friends', 'hello all', 'hello all', NOW + 60_000);
    expect(brain.twinRecord).not.toHaveBeenCalled();
  });
});
