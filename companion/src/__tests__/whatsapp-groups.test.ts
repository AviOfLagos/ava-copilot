import { afterEach, describe, expect, it } from 'vitest';
import { memoryLogger } from '../log';
import type {
  WaDriver,
  WaEvents,
  WaGroup,
  WaIncoming,
  WaMember,
  WaMedia,
  WaPresence,
  WaQuote,
  WaRef,
  WaVoice,
} from '../whatsapp/driver';
import { inviteCodeOf, OWN_MARK, WhatsAppService } from '../whatsapp/service';
import { GROUP_REPLIES_PER_HOUR, withoutMentions } from '../whatsapp/groups';
import { tempDir } from './helpers';

// Ava in WhatsApp groups (#20): only groups he turned on, answers only when asked, counts only.

const ME = '2348011111111';
const SELF = `${ME}@c.us`;
const AVA_LID = '424242@lid';
const PHONE = '2348022222222';
const PHONE_CHAT = '77777@lid';
const CLUB = '120363000000000001@g.us';
const OTHER = '120363000000000002@g.us';

class FakeDriver implements WaDriver {
  groupList: WaGroup[] = [];
  async groups() {
    return this.groupList;
  }
  admin: string[] = [];
  memberList: WaMember[] = [];
  async joinGroup(code: string) {
    this.admin.push(`join:${code}`);
    return null;
  }
  async leaveGroup(chatId: string) {
    this.admin.push(`leave:${chatId}`);
  }
  async members() {
    return this.memberList;
  }
  async changeMembers(chatId: string, ids: string[], change: string) {
    this.admin.push(`${change}:${chatId}:${ids.join(',')}`);
  }
  async renameGroup(chatId: string, name: string) {
    this.admin.push(`rename:${chatId}:${name}`);
  }
  events: WaEvents | null = null;
  sent: { chatId: string; text: string; quote?: WaQuote }[] = [];
  voices: { chatId: string; voice: WaVoice; quote?: WaQuote }[] = [];
  reactions: { message: WaRef; emoji: string }[] = [];
  media: { how: 'image' | 'document'; chatId: string; media: WaMedia }[] = [];
  edits: { message: WaRef; text: string }[] = [];
  removed: WaRef[] = [];
  presences: { chatId: string; state: WaPresence }[] = [];
  next = 0;

  async start(events: WaEvents) {
    this.events = events;
  }
  async sendText(chatId: string, text: string, options?: { quote?: WaQuote }) {
    this.sent.push({
      chatId,
      text: text.replaceAll(OWN_MARK, ''),
      ...(options?.quote ? { quote: options.quote } : {}),
    });
    return `sent-${++this.next}`;
  }
  async sendVoice(chatId: string, voice: WaVoice, options?: { quote?: WaQuote }) {
    this.voices.push({ chatId, voice, ...(options?.quote ? { quote: options.quote } : {}) });
    return `voice-${++this.next}`;
  }
  async sendImage(chatId: string, media: WaMedia) {
    this.media.push({ how: 'image', chatId, media });
    return `image-${++this.next}`;
  }
  async sendDocument(chatId: string, media: WaMedia) {
    this.media.push({ how: 'document', chatId, media });
    return `doc-${++this.next}`;
  }
  async react(message: WaRef, emoji: string) {
    this.reactions.push({ message, emoji });
  }
  async edit(message: WaRef, text: string) {
    this.edits.push({ message, text });
  }
  async remove(message: WaRef) {
    this.removed.push(message);
  }
  async presence(chatId: string, state: WaPresence) {
    this.presences.push({ chatId, state });
  }
  async stop() {}
  deliver(message: Partial<WaIncoming>) {
    this.events!.message({
      id: `m-${Math.random()}`,
      chatId: SELF,
      fromMe: true,
      isGroup: false,
      type: 'chat',
      body: 'hello',
      at: 9_999_999_999,
      senderNumber: null,
      forwarded: false,
      ...message,
    });
  }
}

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  while (dirs.length) dirs.pop()!.remove();
});

async function linked(
  options: {
    limit?: number;
    phone?: boolean;
    home?: string;
    workspaces?: { id: string; name: string; keywords?: string[] }[];
  } = {},
) {
  const dir = tempDir();
  dirs.push(dir);
  let now = 1_000_000;
  const driver = new FakeDriver();
  const service = new WhatsAppService({
    dataDir: dir.path,
    log: memoryLogger(),
    driver: () => driver,
    findBrowser: () => null,
    now: () => now,
    limitPerHour: options.limit,
    home: options.home,
    workspaces: options.workspaces ? () => options.workspaces! : undefined,
  });
  await service.init();
  service.setQuietHours('00:00', '00:00');
  await service.link();
  driver.events!.ready({ number: ME, selfIds: [SELF, AVA_LID] });
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  if (options.phone) {
    // His own phone writes to Ava's number: that chat is his
    service.setOwner(PHONE);
    driver.deliver({ id: 'hello', chatId: PHONE_CHAT, fromMe: false, body: 'hi', senderNumber: PHONE });
    await settle();
    service.ack(['hello']);
  }
  return { driver, service, settle, advance: (ms: number) => void (now += ms) };
}

const said = (chatId: string, body: string, extra: Partial<WaIncoming> = {}) => ({
  id: `g-${Math.random()}`,
  chatId,
  isGroup: true,
  fromMe: false,
  body,
  participant: '31313@lid',
  senderName: 'Ada',
  ...extra,
});

async function withGroups(options: Parameters<typeof linked>[0] = {}) {
  const setup = await linked({ phone: true, ...options });
  setup.driver.groupList = [
    { chatId: CLUB, name: 'Book club', size: 12 },
    { chatId: OTHER, name: 'Family', size: 5 },
  ];
  const groups = await setup.service.groupList({ action: 'list' });
  return { ...setup, groups, club: groups.find(group => group.name === 'Book club')! };
}

describe('WhatsApp groups', () => {
  it('lists the groups, all off, by an id of their own', async () => {
    const { groups } = await withGroups();
    expect(groups.map(group => [group.name, group.size, group.on])).toEqual([
      ['Book club', 12, false],
      ['Family', 5, false],
    ]);
    expect(groups[0].id).toMatch(/^w_[0-9a-f]{16}$/);
    expect(JSON.stringify(groups)).not.toContain('@g.us');
  });

  it('asks WhatsApp for the groups one fetch at a time, and waits a minute after one fails', async () => {
    const { driver, service, advance } = await linked({ phone: true });
    let calls = 0;
    let failing = true;
    driver.groups = async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 5));
      if (failing) throw new Error('rate-overlimit');
      return [{ chatId: CLUB, name: 'Book club', size: 12 }];
    };
    // Two reads at once share one fetch
    await Promise.all([service.groupList({ action: 'list' }), service.groupList({ action: 'list' })]);
    expect(calls).toBe(1);
    // After it failed, reads within the minute do not ask again
    advance(30_000);
    expect(await service.groupList({ action: 'list' })).toEqual([]);
    expect(calls).toBe(1);
    advance(31_000);
    failing = false;
    expect((await service.groupList({ action: 'list' })).map(group => group.name)).toEqual(['Book club']);
    expect(calls).toBe(2);
  });

  it('reads nothing from a group that is off', async () => {
    const { driver, service, settle } = await withGroups();
    driver.deliver(said(CLUB, '@424242 hi Ava', { mentions: [AVA_LID] }));
    await settle();
    expect(service.groupPull()).toEqual([]);
    expect(service.pull()).toEqual([]);
    expect((await service.groupList({ action: 'list' }))[0].days).toEqual([]);
  });

  it('counts every message in a group that is on, and keeps only what asks Ava', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    driver.deliver(said(CLUB, 'anyone read chapter 3?'));
    driver.deliver(said(CLUB, 'not yet', { participant: '32323@lid' }));
    driver.deliver(said(CLUB, '@424242 what is chapter 3 about?', { mentions: [AVA_LID] }));
    driver.deliver(said(OTHER, '@424242 hello', { mentions: [AVA_LID] }));
    await settle();
    expect(service.groupPull()).toMatchObject([
      { groupId: club.id, group: 'Book club', name: 'Ada', text: 'what is chapter 3 about?' },
    ]);
    // Never in his queue, and nothing from the group that is off
    expect(service.pull()).toEqual([]);
    const [day] = (await service.groupList({ action: 'list' }))[0].days;
    expect(day).toMatchObject({ messages: 3, active: 2, questions: 2, mentions: 1, answered: 0 });
    expect(day.hours.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('answers in the group only a message that asked her, within its hour, and hears a reply to her', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    driver.deliver(said(CLUB, '@424242 what is chapter 3 about?', { id: 'ask-1', mentions: [AVA_LID] }));
    await settle();
    // No message to answer: refused, whoever holds the token
    await expect(service.groupReply({ groupId: club.id, replyTo: 'made-up', text: 'spam' })).rejects.toThrow(
      /asked her/,
    );
    await service.groupReply({ groupId: club.id, replyTo: 'ask-1', text: 'Chapter 3 is about the storm.' });
    expect(driver.sent.at(-1)?.chatId).toBe(CLUB);
    driver.deliver(said(CLUB, 'and chapter 4?', { id: 'ask-2', quotedId: `sent-${driver.next}` }));
    // A reply to anyone else's message is not to her, even when it quotes her number
    driver.deliver(said(CLUB, 'nice', { quotedId: 'someone-else', quotedParticipant: AVA_LID }));
    await settle();
    expect(service.groupPull().map(item => item.text)).toEqual(['what is chapter 3 about?', 'and chapter 4?']);
    // Answers at the same moment cannot pass the hour together
    const many = Array.from({ length: GROUP_REPLIES_PER_HOUR + 3 }, (_, n) =>
      service.groupReply({ groupId: club.id, replyTo: 'ask-2', text: `answer ${n}` }).then(
        () => true,
        () => false,
      ),
    );
    expect((await Promise.all(many)).filter(Boolean)).toHaveLength(GROUP_REPLIES_PER_HOUR - 1);
    // His own sends are untouched by the group's hour
    await expect(service.send({ text: 'for him', kind: 'reply' } as never)).resolves.toBeDefined();
  });

  it('on his own account: only her name or a reply to her calls her, his own words too, and she signs as Ava', async () => {
    const { driver, service, settle } = await linked();
    driver.groupList = [{ chatId: CLUB, name: 'Book club', size: 12 }];
    const [club] = await service.groupList({ action: 'list' });
    await service.groupList({ action: 'on', groupId: club.id });
    // An @mention of the account is of him, not her
    driver.deliver(said(CLUB, '@424242 are you coming tonight?', { mentions: [AVA_LID] }));
    driver.deliver(said(CLUB, 'Ava, what is chapter 3 about?', { id: 'by-name' }));
    // He asks her himself, in the group, from his phone
    driver.deliver(said(CLUB, 'ava remind us of the date', { id: 'his', fromMe: true, senderName: 'Me' }));
    await settle();
    expect(service.groupPull().map(item => item.id)).toEqual(['by-name', 'his']);
    await service.groupReply({ groupId: club.id, replyTo: 'by-name', text: 'The storm.' });
    expect(driver.sent.at(-1)?.text).toBe('Ava: The storm.');
    // Her own answer coming back to the account (it says her name) is never taken as asking her
    driver.deliver(said(CLUB, `Ava: The storm.${OWN_MARK}`, { id: 'echo', fromMe: true }));
    await settle();
    expect(service.groupPull().map(item => item.id)).toEqual(['by-name', 'his']);
  });

  it('on his own account, a group that answers people never answers his own unasked messages', async () => {
    const { driver, service, settle } = await linked();
    driver.groupList = [{ chatId: CLUB, name: 'Book club', size: 12 }];
    const [club] = await service.groupList({ action: 'list' });
    await service.groupList({ action: 'on', groupId: club.id });
    await service.groupList({ action: 'mode', groupId: club.id, mode: 'answer' });
    driver.deliver(said(CLUB, 'running 10 min late', { id: 'his-plain', fromMe: true }));
    driver.deliver(said(CLUB, 'Ava, what time did we say?', { id: 'his-asked', fromMe: true }));
    driver.deliver(said(CLUB, 'what time again?', { id: 'theirs' }));
    await settle();
    expect(service.groupPull().map(item => item.id)).toEqual(['his-asked', 'theirs']);
  });

  it('never takes an Ava’s answer as asking her, whoever sent it: two Avas in a group do not loop', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    await service.groupList({ action: 'mode', groupId: club.id, mode: 'answer' });
    // Another member's Ava, with the mark or with her prefix only
    driver.deliver(said(CLUB, `Ava: It is at 10.${OWN_MARK}`, { id: 'other-ava-1' }));
    driver.deliver(said(CLUB, 'Ava: Ava, are you there?', { id: 'other-ava-2' }));
    driver.deliver(said(CLUB, 'Ava, where is it?', { id: 'person' }));
    await settle();
    expect(service.groupPull().map(item => item.id)).toEqual(['person']);
  });

  it('back to quiet, an answer already on its way to an unasked message is refused', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    await service.groupList({ action: 'mode', groupId: club.id, mode: 'answer' });
    driver.deliver(said(CLUB, 'what time do we meet?', { id: 'unasked' }));
    driver.deliver(said(CLUB, 'Ava, and where?', { id: 'asked' }));
    await settle();
    await service.groupList({ action: 'mode', groupId: club.id, mode: 'quiet' });
    await expect(service.groupReply({ groupId: club.id, replyTo: 'unasked', text: 'At 10.' })).rejects.toThrow(
      /asked her/,
    );
    await expect(
      service.groupReply({ groupId: club.id, replyTo: 'asked', text: 'At the park.' }),
    ).resolves.toBeDefined();
  });

  it('stays quiet by default, answers people only in a group set to, and quiet again drops what waited unasked', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    driver.deliver(said(CLUB, 'anyone up for Saturday?', { id: 'plain-1' }));
    await settle();
    expect(service.groupPull()).toEqual([]);
    const [after] = await service.groupList({ action: 'mode', groupId: club.id, mode: 'answer' });
    expect(after.mode).toBe('answer');
    driver.deliver(said(CLUB, 'what time do we meet?', { id: 'plain-2' }));
    driver.deliver(said(CLUB, '@424242 and where?', { id: 'asked', mentions: [AVA_LID] }));
    await settle();
    expect(service.groupPull().map(item => [item.id, item.addressed, item.mode])).toEqual([
      ['plain-2', false, 'answer'],
      ['asked', true, 'answer'],
    ]);
    // An answer to anyone there now goes out
    await service.groupReply({ groupId: club.id, replyTo: 'plain-2', text: 'At 10.' });
    expect(driver.sent.at(-1)).toMatchObject({ chatId: CLUB, text: 'At 10.' });
    await service.groupList({ action: 'mode', groupId: club.id, mode: 'quiet' });
    expect(service.groupPull().map(item => item.id)).toEqual(['asked']);
    // Turning it off goes back to quiet as well
    await service.groupList({ action: 'mode', groupId: club.id, mode: 'answer' });
    const [off] = await service.groupList({ action: 'off', groupId: club.id });
    expect(off.mode).toBe('quiet');
  });

  it('keeps its own answers an hour and its quiet hours, in which it takes and sends nothing', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    await service.groupList({ action: 'limits', groupId: club.id, repliesPerHour: 2 });
    driver.deliver(said(CLUB, 'Ava, one?', { id: 'q' }));
    await settle();
    await service.groupReply({ groupId: club.id, replyTo: 'q', text: 'one' });
    await service.groupReply({ groupId: club.id, replyTo: 'q', text: 'two' });
    await expect(service.groupReply({ groupId: club.id, replyTo: 'q', text: 'three' })).rejects.toThrow(/this hour/);
    await expect(service.groupList({ action: 'limits', groupId: club.id, repliesPerHour: 99 })).rejects.toThrow();
    await expect(service.groupList({ action: 'limits', groupId: club.id, quietStart: '22:00' })).rejects.toThrow(
      /Quiet hours/,
    );
    // Quiet all day: a mention is counted, not taken, and nothing is sent
    const [quiet] = await service.groupList({
      action: 'limits',
      groupId: club.id,
      quietStart: '00:00',
      quietEnd: '23:59',
    });
    expect([quiet.quietStart, quiet.quietEnd]).toEqual(['00:00', '23:59']);
    service.groupAck(['q']);
    driver.deliver(said(CLUB, 'Ava, still there?', { id: 'late' }));
    await settle();
    expect(service.groupPull()).toEqual([]);
    await expect(service.groupReply({ groupId: club.id, replyTo: 'q', text: 'four' })).rejects.toThrow(/quiet hours/);
  });

  it('puts a group in General until he confirms a workspace; only a confirmed one goes with its messages', async () => {
    const workspaces = [
      { id: 'ws-books', name: 'Books', keywords: ['book'] },
      { id: 'ws-home', name: 'Home' },
    ];
    const { driver, service, settle, club, advance } = await withGroups({ workspaces });
    // The name suggests one, which is not yet his choice
    expect([club.workspaceId, club.workspaceConfirmed]).toEqual(['ws-books', false]);
    await service.groupList({ action: 'on', groupId: club.id });
    driver.deliver(said(CLUB, 'Ava, any news?', { id: 'n1' }));
    await settle();
    expect(service.groupPull()[0].workspaceId).toBeNull();
    service.groupAck(['n1']);
    await expect(service.groupList({ action: 'workspace', groupId: club.id, workspaceId: 'ws-gone' })).rejects.toThrow(
      /no workspace/,
    );
    const [placed] = await service.groupList({ action: 'workspace', groupId: club.id, workspaceId: 'ws-home' });
    expect([placed.workspaceId, placed.workspaceConfirmed]).toEqual(['ws-home', true]);
    driver.deliver(said(CLUB, 'Ava, and now?', { id: 'n2' }));
    await settle();
    expect(service.groupPull()[0].workspaceId).toBe('ws-home');
    // A new look at the groups keeps his choice over the name's suggestion
    driver.groupList = [{ chatId: CLUB, name: 'Book club', size: 13 }];
    advance(61_000);
    const [kept] = await service.groupList({ action: 'list' });
    expect([kept.workspaceId, kept.workspaceConfirmed]).toEqual(['ws-home', true]);
    const [general] = await service.groupList({ action: 'workspace', groupId: club.id, workspaceId: null });
    expect([general.workspaceId, general.workspaceConfirmed]).toEqual([null, false]);
  });

  it('finds a group by the name he says', async () => {
    const { service } = await withGroups();
    expect((await service.groupFind('the book club group')).map(group => group.name)).toEqual(['Book club']);
    expect(await service.groupFind('solar team')).toEqual([]);
  });

  it('turning a group off forgets its counts and what waited; a group off takes no answer', async () => {
    const { driver, service, settle, club } = await withGroups();
    await service.groupList({ action: 'on', groupId: club.id });
    driver.deliver(said(CLUB, '@424242 hi', { mentions: [AVA_LID] }));
    await settle();
    await service.groupList({ action: 'off', groupId: club.id });
    expect(service.groupPull()).toEqual([]);
    await expect(service.groupReply({ groupId: club.id, replyTo: 'x', text: 'hi' })).rejects.toThrow(/off/);
    expect((await service.groupList({ action: 'list' }))[0]).toMatchObject({ on: false, lastInAt: null, days: [] });
  });

  it('joins by invite link and leaves, only on his request, and forgets a group it left', async () => {
    const { driver, service, club } = await withGroups();
    const admin = (request: Record<string, unknown>) => service.groupAdmin(request as never);
    await expect(admin({ action: 'join', invite: 'https://example.com/x' })).rejects.toThrow(/invite link/);
    await admin({ action: 'join', invite: 'https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQr12' });
    await admin({ action: 'leave', groupId: club.id });
    expect(driver.admin).toEqual(['join:AbCdEfGhIjKlMnOpQr12', `leave:${CLUB}`]);
  });

  it('lists members under ids of its own, never changes her place or his, and renames', async () => {
    const { driver, service, club } = await withGroups();
    driver.memberList = [
      { id: AVA_LID, admin: true },
      { id: `${PHONE}@c.us`, admin: true },
      { id: '2348033334444@c.us', admin: false },
      { id: '31313@lid', admin: false },
    ];
    const { members = [] } = await service.groupAdmin({ action: 'members', groupId: club.id });
    expect(members.map(member => [member.label.startsWith('+') ? member.label : 'hidden', member.ava])).toEqual([
      ['hidden', true],
      [`+${PHONE}`, false],
      ['+2348033334444', false],
      ['hidden', false],
    ]);
    expect(JSON.stringify(members)).not.toContain('@');
    const remove = (id: string) => service.groupAdmin({ action: 'remove', groupId: club.id, memberIds: [id] });
    await expect(remove(members[0].id)).rejects.toThrow(/her own place/);
    await expect(remove(members[1].id)).rejects.toThrow(/or yours/);
    await expect(remove('m_0000000000000000')).rejects.toThrow(/old/);
    await remove(members[3].id);
    await service.groupAdmin({ action: 'rename', groupId: club.id, text: 'Book club 2027' });
    expect(driver.admin).toEqual([`remove:${CLUB}:31313@lid`, `rename:${CLUB}:Book club 2027`]);
  });

  it('knows him by the phone id beside a @lid one, and never offers to change him', async () => {
    const { driver, service, club } = await withGroups();
    driver.memberList = [
      { id: '50505@lid', phone: `${PHONE}@c.us`, admin: false },
      { id: '60606@lid', phone: '2348055556666@c.us', admin: false },
    ];
    const { members = [] } = await service.groupAdmin({ action: 'members', groupId: club.id });
    expect(members.map(member => [member.label, member.owner])).toEqual([
      [`+${PHONE}`, true],
      ['+2348055556666', false],
    ]);
    await expect(
      service.groupAdmin({ action: 'remove', groupId: club.id, memberIds: [members[0].id] }),
    ).rejects.toThrow(/or yours/);
    expect(driver.admin).toEqual([]);
  });

  it('counts people joining and leaving a group that is on', async () => {
    const { driver, service, club } = await withGroups();
    driver.events!.groupMembers?.({ chatId: CLUB, count: 2, action: 'add' });
    await service.groupList({ action: 'on', groupId: club.id });
    driver.events!.groupMembers?.({ chatId: CLUB, count: 3, action: 'add' });
    driver.events!.groupMembers?.({ chatId: CLUB, count: 1, action: 'remove' });
    const [day] = (await service.groupList({ action: 'list' }))[0].days;
    expect(day).toMatchObject({ joins: 3, leaves: 1 });
  });

  it('reads an invite code from a link or alone', () => {
    expect(inviteCodeOf(' chat.whatsapp.com/AbCdEfGhIjKlMnOpQr12?mode=r ')).toBe('AbCdEfGhIjKlMnOpQr12');
    expect(inviteCodeOf('AbCdEfGhIjKlMnOpQr12')).toBe('AbCdEfGhIjKlMnOpQr12');
    expect(inviteCodeOf('https://chat.whatsapp.com.evil.test/AbCdEfGhIjKlMnOpQr12')).toBeNull();
  });

  it('takes the @mentions out of their words', () => {
    expect(withoutMentions('@424242   what time is it?')).toBe('what time is it?');
  });
});
