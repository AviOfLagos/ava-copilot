import { describe, expect, it } from 'vitest';
import { chatTitle, parseWhatsappExport, whoIsMe } from '../whatsapp';

describe('WhatsApp export text', () => {
  it('reads the iPhone shape, with seconds, a continued line and what the app wrote itself', () => {
    const parsed = parseWhatsappExport(
      [
        '[05/01/2026, 09:14:02] Ada Obi: ‎Messages and calls are end-to-end encrypted.',
        '[05/01/2026, 09:15:10] Ada Obi: are you coming today?',
        '[05/01/2026, 09:16:45] Dayo Bello: yes',
        'i dey come',
        '[05/01/2026, 09:17:00] Ada Obi: ‎image omitted',
      ].join('\n'),
    );
    expect(parsed.lines.map(line => line.kind)).toEqual(['system', 'text', 'text', 'media']);
    expect(parsed.lines[2].text).toBe('yes\ni dey come');
    expect(new Date(parsed.lines[1].at).getSeconds()).toBe(10);
    expect(parsed.senders).toEqual(['Ada Obi', 'Dayo Bello']);
  });

  it('reads the Android shape, a 12-hour clock and a line with no sender', () => {
    const parsed = parseWhatsappExport(
      [
        '05/01/2026, 9:14 pm - Messages and calls are end-to-end encrypted. Learn more.',
        '05/01/2026, 9:15 pm - Ada Obi: how far',
        '05/01/2026, 12:05 am - Dayo Bello: i dey',
        '06/01/2026, 12:30 pm - Ada Obi: <Media omitted>',
      ].join('\n'),
    );
    expect(parsed.lines.map(line => line.kind)).toEqual(['system', 'text', 'text', 'media']);
    expect(new Date(parsed.lines[1].at).getHours()).toBe(21);
    expect(new Date(parsed.lines[2].at).getHours()).toBe(0);
    expect(new Date(parsed.lines[3].at).getHours()).toBe(12);
  });

  it('works out which number is the day', () => {
    const dayFirst = parseWhatsappExport('25/01/2026, 10:00 - Ada: hi\n26/01/2026, 10:00 - Ada: hello');
    expect(new Date(dayFirst.lines[0].at).getMonth()).toBe(0);
    const monthFirst = parseWhatsappExport('1/25/26, 10:00 - Ada: hi\n1/26/26, 10:00 - Ada: hello');
    expect(new Date(monthFirst.lines[0].at).getDate()).toBe(25);
    // Every date fits both orders: the one in which time never runs backwards is taken
    const unclear = parseWhatsappExport(
      '1/2/26, 10:00 - Ada: one\n1/3/26, 10:00 - Ada: two\n2/1/26, 10:00 - Ada: three',
    );
    expect(new Date(unclear.lines[2].at).getMonth()).toBe(1);
  });

  it('never guesses which side is the user', () => {
    const chat = {
      title: null,
      parsed: parseWhatsappExport('05/01/2026, 10:00 - Ada Obi: hi\n05/01/2026, 10:01 - Dayo Bello: hello'),
    };
    expect(whoIsMe(chat, []).known).toBe(false);
    expect(whoIsMe({ ...chat, title: 'Ada Obi' }, [])).toEqual({ me: 'Dayo Bello', group: false, known: true });
    expect(whoIsMe(chat, ['dayo bello']).me).toBe('Dayo Bello');
    // Named after no one who wrote in it: a group, and still not known without the user's name
    expect(whoIsMe({ ...chat, title: 'House Plans' }, []).known).toBe(false);
    expect(whoIsMe({ ...chat, title: 'House Plans' }, ['Dayo Bello'])).toEqual({
      me: 'Dayo Bello',
      group: true,
      known: true,
    });
  });

  it('finds the chat name in the file name', () => {
    expect(chatTitle('WhatsApp Chat with Ada Obi.txt')).toBe('Ada Obi');
    expect(chatTitle('WhatsApp Chat - Ada Obi (2).zip')).toBe('Ada Obi');
    expect(chatTitle('notes.txt')).toBeNull();
  });
});
