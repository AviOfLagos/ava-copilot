import { describe, expect, it } from 'vitest';
import { liveChat, stampTime } from '../whatsapp';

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
  const me = (text: string) => ({ from: 'me' as const, text, sender: 'Dayo', stamp: '' });

  it('is one person when every message of theirs carries the chat’s name', () => {
    const chat = liveChat('Kemi Ade', [them('are you coming?', 'kemi ade', '10:15, 29/11/2026'), me('yes o')], NOW);
    expect(chat).toMatchObject({ platform: 'whatsapp', chat: 'Kemi Ade', group: false });
    expect(chat!.messages).toEqual([
      { mine: false, text: 'are you coming?', at: new Date(2026, 10, 29, 10, 15).getTime() },
      { mine: true, text: 'yes o', at: null },
    ]);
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

  it('is not handed over when the page does not say who sent what', () => {
    expect(liveChat('Kemi Ade', [them('hello', ''), me('hi')], NOW)).toBeNull();
    expect(liveChat('Kemi Ade', [me('hi')], NOW)).toBeNull();
    expect(liveChat('  ', [them('hello')], NOW)).toBeNull();
    expect(liveChat('Kemi Ade', [them('   ')], NOW)).toBeNull();
  });
});
