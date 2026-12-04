import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeZip, scratch } from '../../__tests__/support';
import { openTwin } from '../../index';
import type { Twin } from '../../index';
import { automatic } from '../messenger';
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

  it('reads one exported chat: words only, with the user’s name learned from it', async () => {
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

  it('tells the sides apart by account number when both people show the same name', async () => {
    const chat = tgChat(5550001, 'Dayo Bello', 'personal_chat', [
      [5550001, 'Dayo Bello', 'namesake! how far'],
      ['me', 'Dayo Bello', 'i dey o'],
      [5550001, 'Dayo Bello', 'we should meet'],
    ]);
    const report = await twin.sources.add(files.write('ChatExport_2026-01-06/result.json', JSON.stringify(chat)));
    expect(report.imported[0]).toMatchObject({ conversations: 1, messages: 3, mine: 1 });
  });

  it('reads nothing as the user’s when the numbers of a chat do not add up', async () => {
    // The chat's number is not the other person's (an old export, an offset id): who is who cannot be told
    const off = { ...adaChat, id: 4295517297 };
    const path = files.write('ChatExport_2026-01-07/result.json', JSON.stringify(off));
    await expect(twin.sources.add(path)).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
    expect(twin.settings.get().myNames).toEqual([]);
    // A third account in a chat with one person is as bad
    const third = { ...adaChat, messages: [...adaChat.messages, ...tgMessages([[5550009, 'Kemi Ojo', 'hello']])] };
    await expect(
      twin.sources.add(files.write('ChatExport_2026-01-08/result.json', JSON.stringify(third))),
    ).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
  });

  it('reads the older bare account numbers, and no one’s words from a message with no sender or a channel’s', async () => {
    const lines = tgMessages([
      [5550001, 'Ada Obi', 'are you coming today?'],
      ['me', 'Dayo Bello', 'yes i dey come'],
    ]).map(message => ({ ...message, from_id: Number(message.from_id.slice(4)) }));
    const chat = {
      ...adaChat,
      messages: [
        ...lines,
        { id: 50, type: 'message', date_unixtime: String(START + 500), from: 'Ada Obi', text: 'no sender on this one' },
        {
          id: 51,
          type: 'message',
          date_unixtime: String(START + 560),
          from: 'Daily News',
          from_id: 'channel3330001',
          text: 'a channel post',
        },
      ],
    };
    const account = {
      personal_information: { user_id: ME, first_name: 'Dayo', last_name: 'Bello' },
      chats: { list: [chat] },
    };
    const report = await twin.sources.add(files.write('DataExport_2026-01-09/result.json', JSON.stringify(account)));
    expect(report.imported[0]).toMatchObject({ conversations: 1, messages: 2, mine: 1 });
    expect(twin.people.list().people.map(person => person.name)).toEqual(['Ada Obi']);
  });

  it('keeps a person’s chat and a group apart when they carry the same number, and finds the user with no profile', async () => {
    const account = {
      chats: {
        list: [
          tgChat(4440001, 'House Plans', 'private_group', [
            [5550001, 'Ada Obi', 'who is bringing drinks?'],
            ['me', 'Dayo Bello', 'ok noted'],
            [3330001, 'House Plans', 'posted as the group', { from_id: 'channel4440001' }],
          ]),
          tgChat(4440001, 'Tolu Bankole', 'personal_chat', [
            [4440001, 'Tolu Bankole', 'did you get it?'],
            ['me', 'Dayo Bello', 'yes, thank you'],
          ]),
          adaChat,
        ],
      },
    };
    const report = await twin.sources.add(files.write('DataExport_2026-01-10/result.json', JSON.stringify(account)));
    // The user's account is the one that wrote in both chats with one person; the group is read the first time
    expect(report.imported[0]).toMatchObject({ conversations: 3, mine: 5 });
    const names = twin.people.list().people.map(person => person.name);
    expect(names).toEqual(expect.arrayContaining(['Tolu Bankole', 'Ada Obi']));
    expect(names).not.toEqual(expect.arrayContaining(['House Plans']));
  });

  it('does not pick between two accounts in a group that both carry the user’s name', async () => {
    const group = tgChat(4440002, 'Old Boys', 'private_supergroup', [
      [5550001, 'Ada Obi', 'who is around?'],
      ['me', 'Dayo Bello', 'me'],
      [5550077, 'Dayo Bello', 'me too'],
    ]);
    twin.settings.set({ myNames: ['Dayo Bello'] });
    await expect(
      twin.sources.add(files.write('ChatExport_2026-01-11/result.json', JSON.stringify(group))),
    ).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
  });

  it('reads a chat only the user wrote in, once it knows which account is theirs', async () => {
    const quiet = tgChat(5550044, 'Bola Ige', 'personal_chat', [
      ['me', 'Dayo Bello', 'hello bola'],
      ['me', 'Dayo Bello', 'are you there?'],
    ]);
    // Alone, the one account in it could be either person
    const alone = files.write('ChatExport_2026-01-13/result.json', JSON.stringify(quiet));
    await expect(twin.sources.add(alone)).rejects.toMatchObject({ code: 'needs_name' });
    twin.settings.set({ myNames: ['Dayo Bello'] });
    expect((await twin.sources.add(alone)).imported[0]).toMatchObject({ conversations: 1, messages: 2, mine: 2 });
    // In the export of a whole account the account is stated
    const account = {
      personal_information: { user_id: ME, first_name: 'Dayo', last_name: 'Bello' },
      chats: { list: [{ ...quiet, id: 5550045, name: 'Chidi Okoro' }] },
    };
    const whole = files.write('DataExport_2026-01-13/result.json', JSON.stringify(account));
    expect((await twin.sources.add(whole)).imported[0]).toMatchObject({ conversations: 1, messages: 2, mine: 2 });
  });

  it('reads a group exported beside a chat with one person the first time, by the account that chat shows', async () => {
    files.write('tg/ChatExport_2026-01-14/result.json', JSON.stringify(adaChat));
    files.write(
      'tg/ChatExport_2026-01-15/result.json',
      JSON.stringify(
        tgChat(4440009, 'Old Boys', 'private_supergroup', [
          [5550001, 'Ada Obi', 'who is around?'],
          ['me', 'Someone Else', 'me'],
          [5550077, 'Dayo Bello', 'me too'],
        ]),
      ),
    );
    const report = await twin.sources.add(`${files.dir}/tg`);
    expect(report.failed).toEqual([]);
    // The group's one message of the user's is theirs by account, whatever name it was sent under
    expect(report.imported[0]).toMatchObject({ conversations: 2, messages: 9, mine: 4 });
    expect((await twin.sources.add(`${files.dir}/tg`)).imported[0].messages).toBe(0);
  });

  it('takes no account on the numbers alone when two exports disagree about whose they are', async () => {
    files.write('two/ChatExport_2026-01-18/result.json', JSON.stringify(adaChat));
    // Someone else's export of their own chat, added in the same folder
    files.write(
      'two/ChatExport_2026-01-19/result.json',
      JSON.stringify(
        tgChat(5550002, 'Bola Ige', 'personal_chat', [
          [5550002, 'Bola Ige', 'did it arrive?'],
          [8880003, 'Femi Cole', 'yes, this morning'],
        ]),
      ),
    );
    await expect(twin.sources.add(`${files.dir}/two`)).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
    expect(twin.settings.get().myNames).toEqual([]);
    twin.settings.set({ myNames: ['Dayo Bello'] });
    // The chat the user's name is in is read; the other is no one's the twin knows
    const report = await twin.sources.add(`${files.dir}/two`);
    expect(report.imported[0]).toMatchObject({ conversations: 1, messages: 6, mine: 3 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    expect(twin.people.list().people.map(person => person.name)).not.toEqual(expect.arrayContaining(['Bola Ige']));
  });

  it('does not read the other person’s export of a chat as the user’s', async () => {
    twin.settings.set({ myNames: ['Dayo Bello'] });
    // Ada's export of her chat with the user: the chat is named for the user and carries their number
    const theirs = tgChat(ME, 'Dayo Bello', 'personal_chat', [
      ['me', 'Dayo Bello', 'are you coming today?'],
      [5550001, 'Ada Obi', 'yes i dey come'],
    ]);
    const path = files.write('ChatExport_2026-01-20/result.json', JSON.stringify(theirs));
    await expect(twin.sources.add(path)).rejects.toThrow(/carries your name/);
    expect(twin.status().messages).toBe(0);
    // Beside a chat of the user's own it is still not read: its number is the user's, so it is not their export
    files.write('mix/ChatExport_2026-01-21/result.json', JSON.stringify(theirs));
    files.write('mix/ChatExport_2026-01-22/result.json', JSON.stringify(adaChat));
    const report = await twin.sources.add(`${files.dir}/mix`);
    expect(report.imported[0]).toMatchObject({ conversations: 1, messages: 6, mine: 3 });
  });

  it('reads a lone group beside a whole-account export the first time, by the account that export states', async () => {
    files.write(
      'all/DataExport_2026-01-16/result.json',
      JSON.stringify({
        personal_information: { user_id: ME, first_name: 'Dayo', last_name: 'Bello' },
        chats: { list: [adaChat] },
      }),
    );
    files.write(
      'all/ChatExport_2026-01-17/result.json',
      JSON.stringify(
        tgChat(4440009, 'Old Boys', 'private_supergroup', [
          [5550001, 'Ada Obi', 'who is around?'],
          ['me', 'Someone Else', 'me'],
          [5550077, 'Dayo Bello', 'me too'],
        ]),
      ),
    );
    const report = await twin.sources.add(`${files.dir}/all`);
    expect(report.failed).toEqual([]);
    expect(report.imported[0]).toMatchObject({ conversations: 2, messages: 9, mine: 4 });
    expect(twin.settings.get().myNames).toContain('Dayo Bello');
  });

  it('gives a message with no unix time the same time on every read', async () => {
    const chat = {
      ...adaChat,
      messages: adaChat.messages.slice(0, 2).map(message => ({ ...message, date_unixtime: undefined })),
    };
    const path = files.write('ChatExport_2026-01-12/result.json', JSON.stringify(chat));
    const zone = process.env.TZ;
    try {
      process.env.TZ = 'Africa/Lagos';
      expect((await twin.sources.add(path)).imported[0].messages).toBe(2);
      process.env.TZ = 'America/New_York';
      expect((await twin.sources.add(path)).imported[0].messages).toBe(0);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('takes a lone result.json only when it has a chat’s shape', async () => {
    const other = files.write('other/result.json', JSON.stringify({ ok: true, items: [1, 2, 3] }));
    expect(await twin.sources.detect(other)).toBeNull();
    await expect(twin.sources.add(other)).rejects.toMatchObject({ code: 'unreadable' });
    files.write('build/out/result.json', JSON.stringify({ name: 'x', type: 'personal_chat', id: 1, messages: [] }));
    expect(await twin.sources.detect(`${files.dir}/build`)).toBeNull();
    const bare = files.write('bare/result.json', JSON.stringify(adaChat));
    expect(await twin.sources.detect(bare)).toMatchObject({ kind: 'telegram' });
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
        ['Tolu Bankole', 'Kemi Ojo', 'Dayo Bello'],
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
    // Three chats: the closed account's is left out. The user is the one name in every chat, and no one else is
    // in half of them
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
        'Kemi Ojo_56.json': secure('Kemi Ojo', [['Kemi Ojo', 'see you on sunday']]),
        'media/1.jpg': Buffer.from([1, 2, 3]),
      }),
    );
    expect(await twin.sources.detect(zip)).toMatchObject({ kind: 'messenger' });
    const report = await twin.sources.add(zip);
    // Three chats: the one name in all of them is the user
    expect(report.imported[0]).toMatchObject({ conversations: 3, mine: 2 });
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
    expect(twin.status().mine).toBe(2);
    expect(twin.people.list().people.map(person => person.name)).toEqual(
      expect.arrayContaining(['Tolu Bankole', 'Sam Ade']),
    );
  });

  it('does not take a JSON file that only looks like one by its name', async () => {
    const path = files.write('report_2026.json', JSON.stringify({ participants: ['a'], messages: [{ id: 1 }] }));
    expect(await twin.sources.detect(path)).toBeNull();
    const empty = files.write('x_1.json', JSON.stringify({ participants: [], messages: [] }));
    expect(await twin.sources.detect(empty)).toBeNull();
  });

  const pair = (them: string, me = 'Dayo Bello') =>
    fbThread(
      [them, me],
      [
        [me, 'i dey'],
        [them, 'how far'],
        [them, 'you there?'],
      ],
    );
  const inbox = (folder: string, content: string) =>
    files.write(`fb/your_facebook_activity/messages/inbox/${folder}/message_1.json`, content);

  it('refuses when a name it has for the user is in fewer chats than someone else’s, until the export says whose it is', async () => {
    // "Sam Ade" is a name the twin has for the user (from another app), and also a friend here
    twin.settings.set({ myNames: ['Sam Ade'] });
    inbox('sam_1', pair('Sam Ade'));
    inbox('kemi_2', pair('Kemi Ojo'));
    // It asks for a name: the page then offers the box for one, and an export in Downloads is tried again
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toMatchObject({ code: 'needs_name' });
    inbox('tolu_3', pair('Tolu Bankole'));
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toThrow(/profile information/);
    expect(twin.status().messages).toBe(0);
    files.write(
      'fb/personal_information/profile_information/profile_information.json',
      JSON.stringify({ profile_v2: { name: { full_name: 'Dayo Bello' } } }),
    );
    const report = await twin.sources.add(`${files.dir}/fb`);
    // All three chats, each with one message of the user's: Sam's words are Sam's
    expect(report.imported[0]).toMatchObject({ conversations: 3, messages: 9, mine: 3 });
  });

  it('does not take a friend who is in every chat for the user, in a chat the user left', async () => {
    inbox('sam_1', pair('Sam Ade'));
    inbox('plans_2', fbThread(['Sam Ade', 'Tolu Bankole', 'Dayo Bello'], [['Tolu Bankole', 'who is in?']]));
    inbox('old_3', fbThread(['Sam Ade', 'Kemi Ojo'], [['Kemi Ojo', 'long time']]));
    // Sam is in all three and the user in two: nothing says which of them the export belongs to
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toMatchObject({ code: 'needs_name' });
    twin.settings.set({ myNames: ['Dayo Bello'] });
    // With the right name known Sam is still in more chats: only the export's profile file settles that
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toThrow(/profile information/);
    expect(twin.status().messages).toBe(0);
    expect(twin.settings.get().myNames).toEqual(['Dayo Bello']);
  });

  it('does not take a friend who is in every chat for the user, when the user left two of them', async () => {
    inbox('sam_1', pair('Sam Ade'));
    inbox('plans_2', fbThread(['Sam Ade', 'Tolu Bankole', 'Dayo Bello'], [['Tolu Bankole', 'who is in?']]));
    inbox('trip_3', fbThread(['Sam Ade', 'Kemi Ojo', 'Dayo Bello'], [['Kemi Ojo', 'i booked it']]));
    inbox('old_4', fbThread(['Sam Ade', 'Kemi Ojo'], [['Kemi Ojo', 'long time']]));
    inbox('older_5', fbThread(['Sam Ade', 'Tolu Bankole'], [['Sam Ade', 'still here?']]));
    // Sam is the one name in all five, and the user is in three: more than half, so Sam is not taken
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
    expect(twin.settings.get().myNames).toEqual([]);
  });

  it('reads the export once the name the app shows the user under is added beside another of theirs', async () => {
    // "Sam Ade" is the user's name on another app, and a friend's here
    twin.settings.set({ myNames: ['Sam Ade'] });
    inbox('sam_1', pair('Sam Ade'));
    inbox('kemi_2', pair('Kemi Ojo'));
    inbox('tolu_3', pair('Tolu Bankole'));
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toThrow(/under another name/);
    twin.settings.set({ myNames: ['Sam Ade', 'Dayo Bello'] });
    const report = await twin.sources.add(`${files.dir}/fb`);
    // Sam's two messages in his own chat stay his
    expect(report.imported[0]).toMatchObject({ conversations: 3, messages: 9, mine: 3 });
    expect(twin.settings.get().myNames).toEqual(['Sam Ade', 'Dayo Bello']);
  });

  it('asks rather than take the one name two chats share', async () => {
    inbox('sam_1', pair('Sam Ade'));
    // A group the user left: they are not listed in it, and Sam is in both chats
    inbox('plans_2', fbThread(['Sam Ade', 'Kemi Ojo'], [['Kemi Ojo', 'who is in?']]));
    await expect(twin.sources.add(`${files.dir}/fb`)).rejects.toMatchObject({ code: 'needs_name' });
    expect(twin.status().messages).toBe(0);
    expect(twin.settings.get().myNames).toEqual([]);
  });

  it('never reads a group as one person, nor a namesake’s words as the user’s', async () => {
    twin.settings.set({ myNames: ['Dayo Bello'] });
    // Someone who left still wrote in it: two other people, so a group
    inbox(
      'kemi_1',
      fbThread(
        ['Kemi Ojo', 'Dayo Bello'],
        [
          ['Sam Ade', 'i am leaving this group'],
          ['Kemi Ojo', 'ok'],
          ['Dayo Bello', 'bye sam'],
        ],
      ),
    );
    // Two people called Dayo Bello: which wrote what cannot be told
    inbox('twins_2', fbThread(['Dayo Bello', 'Dayo Bello', 'Tolu Bankole'], [['Dayo Bello', 'which of us is this']]));
    const report = await twin.sources.add(`${files.dir}/fb`);
    expect(report.imported[0]).toMatchObject({ conversations: 1, messages: 3, mine: 1 });
    // No one-to-one chat was made of the group: nobody is waiting, nobody has a chat of their own
    expect(twin.people.list().people.every(person => !/Tolu/.test(person.name))).toBe(true);
    expect(twin.status().mine).toBe(1);
  });

  it('reads Facebook’s and Instagram’s chats each once when one folder holds both exports', async () => {
    twin.settings.set({ myNames: ['Dayo Bello'] });
    files.write('both/instagram-dayo/your_instagram_activity/messages/inbox/sam_1/message_1.json', pair('Sam Ade'));
    files.write('both/facebook-dayo/your_facebook_activity/messages/inbox/kemi_2/message_1.json', pair('Kemi Ojo'));
    const report = await twin.sources.add(`${files.dir}/both`);
    expect(report.failed).toEqual([]);
    expect(report.imported.map(each => [each.source.kind, each.messages]).sort()).toEqual([
      ['instagram', 3],
      ['messenger', 3],
    ]);
    // Adding the Facebook folder on its own later finds nothing new
    expect((await twin.sources.add(`${files.dir}/both/facebook-dayo`)).imported[0].messages).toBe(0);
    expect(twin.status().messages).toBe(6);
  });

  it('tells the two exports apart when the folder they are kept in is itself called messages', async () => {
    twin.settings.set({ myNames: ['Dayo Bello'] });
    files.write(
      'keep/messages/instagram-dayo/your_instagram_activity/messages/inbox/sam_1/message_1.json',
      pair('Sam Ade'),
    );
    files.write(
      'keep/messages/facebook-dayo/your_facebook_activity/messages/inbox/kemi_2/message_1.json',
      pair('Kemi Ojo'),
    );
    const report = await twin.sources.add(`${files.dir}/keep`);
    expect(report.failed).toEqual([]);
    expect(report.imported.map(each => [each.source.kind, each.messages]).sort()).toEqual([
      ['instagram', 3],
      ['messenger', 3],
    ]);
  });

  it('reads an Instagram chat as Instagram’s whatever the person in it is called', async () => {
    twin.settings.set({ myNames: ['Dayo Bello'] });
    files.write('ig/your_instagram_activity/messages/inbox/facebook_123/message_1.json', pair('Facebook Fan'));
    files.write('ig/your_instagram_activity/messages/inbox/sam_1/message_1.json', pair('Sam Ade'));
    expect(await twin.sources.detect(`${files.dir}/ig`)).toMatchObject({ kind: 'instagram' });
    const report = await twin.sources.add(`${files.dir}/ig`);
    expect(report.imported.map(each => [each.source.kind, each.conversations])).toEqual([['instagram', 2]]);
  });

  it('knows the lines Facebook writes from the ones people do', () => {
    const people = ['Zoë Ade', 'Dayo Bello'];
    for (const line of [
      'Zoë Ade left the group.',
      'You sent an attachment.',
      'Zoë Ade reacted 😂 to your message',
      'Dayo Bello missed your call.',
      'You missed a call from Zoë Ade.',
      'You are now connected on Messenger.',
      'Zoë Ade removed Sam Ade from the group.',
      'Zoë left the group.',
    ]) {
      expect(automatic(line, people), line).toBe(true);
    }
    for (const line of [
      'sorry i missed your call',
      'I left the group because of the noise',
      'you sent it already?',
      'liked it',
    ]) {
      expect(automatic(line, people), line).toBe(false);
    }
  });

  it('reads a time written in seconds as that time, not as 1970', async () => {
    twin.settings.set({ myNames: ['Dayo Bello'] });
    const zip = files.write(
      'messages.zip',
      makeZip({
        'Tolu Bankole_12.json': JSON.stringify({
          participants: ['Tolu Bankole', 'Dayo Bello'],
          threadName: 'Tolu Bankole_12',
          messages: [
            { senderName: 'Tolu Bankole', text: 'did you get it?', timestamp: START, type: 'text', media: [] },
            { senderName: 'Dayo Bello', text: 'yes, thank you', timestamp: START + 60, type: 'text', media: [] },
          ],
        }),
      }),
    );
    await twin.sources.add(zip);
    const [tolu] = twin.people.list().people;
    expect(tolu.lastAt).toBeGreaterThan(START * 1000 - 1);
  });
});
