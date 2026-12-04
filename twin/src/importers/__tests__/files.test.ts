import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeZip, scratch, waExport } from '../../__tests__/support';
import { openTwin } from '../../index';
import type { Twin } from '../../index';
import { repairText } from '../instagram';
import { parseVcards } from '../vcard';

let files: ReturnType<typeof scratch>;
let twin: Twin;

beforeEach(() => {
  files = scratch();
  twin = openTwin({ file: ':memory:' });
});
afterEach(() => {
  twin.close();
  files.done();
});

const chat = waExport([
  ['Ada Obi', 'are you coming today?'],
  ['Dayo Bello', 'yes i dey come'],
  ['Ada Obi', 'ok'],
]);

describe('reading exports from disk', () => {
  it('reads a WhatsApp export inside a zip, and adds nothing the second time', async () => {
    const path = files.write(
      'WhatsApp Chat - Ada Obi.zip',
      makeZip({ '_chat.txt': chat, 'IMG-0001.jpg': Buffer.from([1, 2, 3]) }),
    );
    expect(await twin.sources.detect(path)).toMatchObject({ kind: 'whatsapp_export' });
    const first = await twin.sources.add(path);
    expect(first.imported[0]).toMatchObject({ messages: 3, mine: 1, conversations: 1 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    const again = await twin.sources.add(path);
    expect(again.imported[0].messages).toBe(0);
    expect(twin.sources.list()).toHaveLength(1);
    expect(twin.status()).toMatchObject({ messages: 3, mine: 1, people: 1 });
  });

  it('asks for the user’s name instead of guessing a side', async () => {
    const path = files.write('chat.txt', chat);
    await expect(twin.sources.add(path)).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
    twin.settings.set({ myNames: ['Dayo Bello'] });
    expect((await twin.sources.add(path)).imported[0].mine).toBe(1);
  });

  it('reads a folder of several exports, the group last so it knows who the user is', async () => {
    files.write(
      'exports/WhatsApp Chat with House Plans.txt',
      waExport([
        ['Ada Obi', 'who is bringing drinks?'],
        ['Kemi Ojo', 'me'],
        ['Dayo Bello', 'ok noted'],
      ]),
    );
    files.write('exports/WhatsApp Chat with Ada Obi.txt', chat);
    files.write('exports/people.vcf', 'BEGIN:VCARD\nVERSION:3.0\nFN:Kemi Ojo\nTEL:+234 800 555 0199\nEND:VCARD\n');
    const report = await twin.sources.add(`${files.dir}/exports`);
    expect(report.failed).toEqual([]);
    expect(report.imported.map(each => each.source.kind).sort()).toEqual(['contacts', 'whatsapp_export']);
    expect(twin.status()).toMatchObject({ messages: 6, mine: 2 });
    // Kemi's card and her name in the group are one person
    expect(twin.people.resolve('Kemi Ojo')).toMatchObject({
      person: { handles: expect.arrayContaining([expect.objectContaining({ kind: 'phone' })]) },
    });
  });

  it('reads Instagram’s JSON, repairing its spelled-out bytes', async () => {
    const meta = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
    expect(repairText(meta('Zoë 😂'))).toBe('Zoë 😂');
    expect(repairText('plain')).toBe('plain');
    const thread = (name: string, lines: [string, string][]) =>
      JSON.stringify({
        participants: [{ name: meta(name) }, { name: 'Dayo Bello' }],
        messages: lines.map(([sender, content], index) => ({
          sender_name: meta(sender),
          timestamp_ms: 1767600000000 - index * 60000,
          content: meta(content),
        })),
      });
    files.write(
      'ig/your_instagram_activity/messages/inbox/zoe_1/message_1.json',
      thread('Zoë ✨', [
        ['Dayo Bello', 'lol true 😂'],
        ['Zoë ✨', 'that show was mad'],
        ['Zoë ✨', 'Zoë ✨ liked a message'],
      ]),
    );
    files.write(
      'ig/your_instagram_activity/messages/inbox/sam_2/message_1.json',
      thread('Sam Ade', [
        ['Sam Ade', 'hey'],
        ['Dayo Bello', 'hi'],
      ]),
    );
    // Three chats: the one name in all of them is the user (two would not be enough to say)
    files.write(
      'ig/your_instagram_activity/messages/inbox/kemi_3/message_1.json',
      thread('Kemi Ojo', [['Kemi Ojo', 'see you on sunday']]),
    );
    files.write(
      'ig/connections/followers_and_following/followers_1.json',
      JSON.stringify([
        { string_list_data: [{ href: 'https://www.instagram.com/sam.ade', value: 'sam.ade', timestamp: 1 }] },
      ]),
    );
    const report = await twin.sources.add(`${files.dir}/ig`);
    expect(report.imported[0]).toMatchObject({ messages: 5, mine: 2, conversations: 3 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    expect(twin.people.list().people.map(person => person.name)).toEqual(
      expect.arrayContaining(['Zoë ✨', 'Sam Ade', 'Kemi Ojo', '@sam.ade']),
    );
    // A username made from a name is a question, never a silent join
    expect(twin.people.questions().map(question => question.signals)).toEqual([['username_from_name']]);
  });

  it('says so when an Instagram export is HTML, and when a file is nothing it knows', async () => {
    files.write('ig/messages/inbox/sam_2/message_1.html', '<html></html>');
    await expect(twin.sources.add(`${files.dir}/ig`)).rejects.toThrow(/JSON/);
    await expect(twin.sources.add(files.write('notes.txt', 'buy milk\ncall the bank\n'))).rejects.toMatchObject({
      code: 'unreadable',
    });
    await expect(twin.sources.add(`${files.dir}/missing`)).rejects.toMatchObject({ code: 'unreadable' });
  });

  it('reads contact cards with folded lines, labels and a social profile', () => {
    const cards = parseVcards(
      [
        'BEGIN:VCARD',
        'VERSION:3.0',
        'N:Kareem;Tunde;;;',
        'FN:Tunde Kareem',
        'item1.TEL;type=CELL:0800 555 0101',
        'EMAIL;type=INTERNET:tunde@example.com',
        'ORG:Brightline Works;',
        'X-SOCIALPROFILE;type=instagram;x-user=tunde_k:https://instagram.com/',
        ' tunde_k',
        'END:VCARD',
        'BEGIN:VCARD',
        'FN:Name Only',
        'END:VCARD',
      ].join('\r\n'),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe('Tunde Kareem');
    expect(cards[0].handles.map(handle => `${handle.platform}:${handle.kind}:${handle.value}`)).toEqual([
      'contacts:phone:0800 555 0101',
      'contacts:email:tunde@example.com',
      'instagram:username:tunde_k',
    ]);
    expect(cards[0].hints).toEqual(['org: Brightline Works']);
  });
});
