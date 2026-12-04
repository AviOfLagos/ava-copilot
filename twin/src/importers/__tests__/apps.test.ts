import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeZip, scratch } from '../../__tests__/support';
import { openTwin } from '../../index';
import type { Twin } from '../../index';
import { telegramText } from '../telegram';

/** Telegram and Messenger exports. Every name, number and message is made up. */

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

const START = 1767600000;
const ME = 7770002;

type Line = [from: 'me' | number, name: string, text: unknown, extra?: Record<string, unknown>];

/** Messages as Telegram Desktop writes them: one a minute. */
function tgMessages(lines: Line[]) {
  return lines.map(([from, name, text, extra], index) => ({
    id: index + 1,
    type: 'message',
    date: new Date((START + index * 60) * 1000).toISOString().slice(0, 19),
    date_unixtime: String(START + index * 60),
    from: name,
    from_id: `user${from === 'me' ? ME : from}`,
    text,
    ...extra,
  }));
}

const tgChat = (id: number, name: string, type: string, lines: Line[]) => ({
  name,
  type,
  id,
  messages: tgMessages(lines),
});

const adaChat = tgChat(5550001, 'Ada Obi', 'personal_chat', [
  [5550001, 'Ada Obi', 'are you coming today?'],
  ['me', 'Dayo Bello', 'yes i dey come'],
  [5550001, 'Ada Obi', ['see ', { type: 'link', text: 'https://example.com/map' }, ' for the place']],
  ['me', 'Dayo Bello', '', { photo: '(File not included. Change data exporting settings to download.)' }],
  [5550001, 'Ada Obi', 'a joke someone sent', { forwarded_from: 'Kemi Ojo' }],
  ['me', 'Dayo Bello', 'ok'],
]);

describe('Telegram export', () => {
  it('joins the parts of a message that has a link in it', () => {
    expect(telegramText('plain')).toBe('plain');
    expect(telegramText(['see ', { type: 'link', text: 'https://example.com' }, ' ok'])).toBe(
      'see https://example.com ok',
    );
    expect(telegramText(undefined)).toBe('');
  });

  it('reads one exported chat, telling the sides apart by account number and not by name', async () => {
    const chat = {
      ...adaChat,
      messages: [
        ...adaChat.messages,
        { id: 90, type: 'service', date_unixtime: String(START + 900), actor: 'Ada Obi', action: 'phone_call' },
      ],
    };
    const path = files.write('ChatExport_2026-01-05/result.json', JSON.stringify(chat));
    files.write('ChatExport_2026-01-05/photos/photo_1.jpg', Buffer.from([1, 2, 3]));
    const folder = `${files.dir}/ChatExport_2026-01-05`;
    expect(await twin.sources.detect(folder)).toMatchObject({ kind: 'telegram' });
    expect(await twin.sources.detect(path)).toMatchObject({ kind: 'telegram' });
    const report = await twin.sources.add(folder);
    expect(report.failed).toEqual([]);
    expect(report.imported[0]).toMatchObject({ conversations: 1, messages: 6, mine: 3 });
    // The user's name is learned from their own messages; no name was asked for
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    expect(twin.people.list().people.map(person => person.name)).toEqual(['Ada Obi']);
    // Words only: the photo, the forwarded joke and the call are kept out of what the twin learns from
    expect(twin.status()).toMatchObject({ mine: 2, people: 1 });
    expect((await twin.sources.add(folder)).imported[0].messages).toBe(0);
  });

  it('reads a whole-account export: chats with people and groups, its contacts, and nothing from channels or bots', async () => {
    const account = {
      about: 'made up',
      personal_information: { user_id: ME, first_name: 'Dayo', last_name: 'Bello', phone_number: '+234 800 555 0100' },
      contacts: {
        list: [
          { first_name: 'Ada', last_name: 'Obi', phone_number: '+234 800 555 0111', date_unixtime: '1' },
          { first_name: '', last_name: '', phone_number: '+234 800 555 0122' },
        ],
      },
      chats: {
        list: [
          adaChat,
          tgChat(4440001, 'House Plans', 'private_group', [
            [5550001, 'Ada Obi', 'who is bringing drinks?'],
            [5550003, 'Kemi Ojo', 'me'],
            ['me', 'Dayo Bello', 'ok noted'],
          ]),
          tgChat(3330001, 'Daily News', 'public_channel', [[3330001, 'Daily News', 'headline of the day']]),
          tgChat(2220001, 'Some Bot', 'bot_chat', [['me', 'Dayo Bello', '/start']]),
          tgChat(ME, '', 'saved_messages', [['me', 'Dayo Bello', 'note to self']]),
          // An account that was deleted: Telegram leaves no name
          { name: null, type: 'personal_chat', id: 1110001, messages: tgMessages([[1110001, '', 'hello']]) },
        ],
      },
    };
    const zip = files.write('DataExport_2026-01-05.zip', makeZip({ 'result.json': JSON.stringify(account) }));
    expect(await twin.sources.detect(zip)).toMatchObject({ kind: 'telegram' });
    const report = await twin.sources.add(zip);
    expect(report.imported[0]).toMatchObject({ conversations: 2, messages: 9, mine: 4 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    const names = twin.people.list().people.map(person => person.name);
    expect(names).toEqual(expect.arrayContaining(['Ada Obi', 'Kemi Ojo']));
    expect(names).not.toEqual(expect.arrayContaining(['Daily News']));
    expect(names).not.toEqual(expect.arrayContaining(['Some Bot']));
    // Her saved number and her Telegram name are one person
    expect(twin.people.resolve('Ada Obi')).toMatchObject({
      person: { handles: expect.arrayContaining([expect.objectContaining({ kind: 'phone' })]) },
    });
  });

  it('asks for the user’s name when a lone group names no one as them', async () => {
    const group = tgChat(4440001, 'House Plans', 'private_supergroup', [
      [5550001, 'Ada Obi', 'who is bringing drinks?'],
      ['me', 'Dayo Bello', 'ok noted'],
    ]);
    const path = files.write('ChatExport_2026-02-01/result.json', JSON.stringify(group));
    await expect(twin.sources.add(path)).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
    twin.settings.set({ myNames: ['Dayo Bello'] });
    expect((await twin.sources.add(path)).imported[0]).toMatchObject({ conversations: 1, mine: 1 });
  });

  it('does not take any result.json for a Telegram export', async () => {
    const path = files.write('result.json', JSON.stringify({ ok: true, items: [1, 2, 3] }));
    await expect(twin.sources.add(path)).rejects.toMatchObject({ code: 'unreadable' });
    files.write('build/out/result.json', JSON.stringify({ name: 'x', type: 'personal_chat', id: 1, messages: [] }));
    expect(await twin.sources.detect(`${files.dir}/build`)).toBeNull();
  });
});

const meta = (text: string) => Buffer.from(text, 'utf8').toString('latin1');

/** One chat file of Facebook's "Download your information". */
function fbThread(names: string[], lines: [sender: string, content: string, extra?: Record<string, unknown>][]) {
  return JSON.stringify({
    participants: names.map(name => ({ name: meta(name) })),
    title: meta(names[0]),
    thread_path: 'inbox/x',
    messages: lines.map(([sender, content, extra], index) => ({
      sender_name: meta(sender),
      timestamp_ms: START * 1000 - index * 60_000,
      ...(content ? { content: meta(content) } : {}),
      ...extra,
    })),
  });
}

describe('Messenger export', () => {
  const base = 'facebook-dayobello/your_facebook_activity/messages';
  const writeFacebook = () => {
    files.write(
      `${base}/inbox/zoe_1/message_1.json`,
      fbThread(
        ['Zoë Ade', 'Dayo Bello'],
        [
          ['Dayo Bello', 'lol true 😂'],
          ['Zoë Ade', 'that show was mad'],
          ['Zoë Ade', 'Zoë Ade reacted 😂 to your message '],
          ['Dayo Bello', '', { photos: [{ uri: 'photos/1.jpg' }] }],
          ['Zoë Ade', 'You missed a call from Zoë Ade.', { call_duration: 0 }],
        ],
      ),
    );
    files.write(
      `${base}/inbox/zoe_1/message_2.json`,
      fbThread(['Zoë Ade', 'Dayo Bello'], [['Zoë Ade', 'are you around on sunday?']]).replace(
        String(START * 1000),
        String(START * 1000 - 86_400_000),
      ),
    );
    files.write(
      `${base}/archived_threads/sam_2/message_1.json`,
      fbThread(
        ['Sam Ade', 'Dayo Bello'],
        [
          ['Sam Ade', 'hey'],
          ['Dayo Bello', 'hi'],
        ],
      ),
    );
    files.write(
      `${base}/inbox/plans_3/message_1.json`,
      fbThread(
        ['Sam Ade', 'Kemi Ojo', 'Dayo Bello'],
        [
          ['Kemi Ojo', 'who is in?'],
          ['Dayo Bello', 'i am in'],
        ],
      ),
    );
    files.write(
      `${base}/inbox/gone_4/message_1.json`,
      fbThread(['Facebook user', 'Dayo Bello'], [['Facebook user', 'hello']]),
    );
    return `${files.dir}/facebook-dayobello`;
  };

  it('reads Facebook’s JSON as Messenger, and Instagram’s reader leaves it alone', async () => {
    const folder = writeFacebook();
    expect(await twin.sources.detect(folder)).toMatchObject({ kind: 'messenger' });
    const report = await twin.sources.add(folder);
    expect(report.failed).toEqual([]);
    expect(report.imported.map(each => each.source.kind)).toEqual(['messenger']);
    // Three chats: the closed account's is left out. The user is the one name in every chat
    expect(report.imported[0]).toMatchObject({ conversations: 3, messages: 8, mine: 4 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    const names = twin.people.list().people.map(person => person.name);
    expect(names).toEqual(expect.arrayContaining(['Zoë Ade', 'Sam Ade', 'Kemi Ojo']));
    expect(names).not.toEqual(expect.arrayContaining(['Facebook user']));
    expect((await twin.sources.add(folder)).imported[0].messages).toBe(0);
  });

  it('takes the owner from the profile file when the export has one', async () => {
    files.write(
      'fb/your_facebook_activity/messages/inbox/sam_2/message_1.json',
      fbThread(
        ['Sam Ade', 'Dayo Bello'],
        [
          ['Sam Ade', 'hey'],
          ['Dayo Bello', 'hi'],
        ],
      ),
    );
    // One chat alone does not say which side is the user
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toMatchObject({ code: 'needs_name' });
    files.write(
      'fb/personal_information/profile_information/profile_information.json',
      JSON.stringify({ profile_v2: { name: { full_name: 'Dayo Bello', first_name: 'Dayo' } } }),
    );
    expect((await twin.sources.add(`${files.dir}/fb`)).imported[0]).toMatchObject({ conversations: 1, mine: 1 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
  });

  it('still reads an Instagram export as Instagram', async () => {
    files.write(
      'ig/your_instagram_activity/messages/inbox/sam_2/message_1.json',
      fbThread(
        ['Sam Ade', 'Dayo Bello'],
        [
          ['Sam Ade', 'hey'],
          ['Dayo Bello', 'hi'],
        ],
      ),
    );
    twin.settings.set({ myNames: ['Dayo Bello'] });
    const report = await twin.sources.add(`${files.dir}/ig`);
    expect(report.imported.map(each => each.source.kind)).toEqual(['instagram']);
  });

  it('reads the end-to-end encrypted chats from Messenger’s own download', async () => {
    const secure = (name: string, lines: [sender: string, text: string, extra?: Record<string, unknown>][]) =>
      JSON.stringify({
        participants: [name, 'Dayo Bello'],
        threadName: `${name}_12`,
        messages: lines.map(([senderName, text, extra], index) => ({
          isUnsent: false,
          media: [],
          reactions: [],
          senderName,
          text,
          timestamp: START * 1000 + index * 60_000,
          type: 'text',
          ...extra,
        })),
      });
    const zip = files.write(
      'messages.zip',
      makeZip({
        'Tolu Bankole_12.json': secure('Tolu Bankole', [
          ['Tolu Bankole', 'did you get it?'],
          ['Dayo Bello', 'yes, thank you'],
          ['Dayo Bello', 'wrong chat', { isUnsent: true }],
          ['Tolu Bankole', '', { media: [{ uri: 'media/1.jpg' }], type: 'media' }],
        ]),
        'Sam Ade_34.json': secure('Sam Ade', [
          ['Sam Ade', 'hey'],
          ['Dayo Bello', 'hi'],
        ]),
        'media/1.jpg': Buffer.from([1, 2, 3]),
      }),
    );
    expect(await twin.sources.detect(zip)).toMatchObject({ kind: 'messenger' });
    const report = await twin.sources.add(zip);
    expect(report.imported[0]).toMatchObject({ conversations: 2, mine: 2 });
    expect(twin.status().mine).toBe(2);
    expect(twin.people.list().people.map(person => person.name)).toEqual(
      expect.arrayContaining(['Tolu Bankole', 'Sam Ade']),
    );
  });

  it('does not take a JSON file that only looks like one by its name', async () => {
    const path = files.write('report_2026.json', JSON.stringify({ participants: ['a'], messages: [{ id: 1 }] }));
    expect(await twin.sources.detect(path)).toBeNull();
  });
});
