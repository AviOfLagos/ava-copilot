import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scratch, waExport } from '../../__tests__/support';
import { openTwin } from '../../index';
import type { SeenContact, Twin } from '../../index';
import { normalizePhone } from '../../text';
import { usernameFromName } from '../linker';
import { statedHandle } from '../stated';

let files: ReturnType<typeof scratch>;
let twin: Twin;

beforeEach(() => {
  files = scratch();
  twin = openTwin({ file: ':memory:' });
  twin.settings.set({ myNames: ['Dayo Bello'], dialCode: '234' });
});
afterEach(() => {
  twin.close();
  files.done();
});

const card = (name: string, phone: string, extra: Partial<SeenContact> = {}): SeenContact => ({
  name,
  handles: [{ platform: 'contacts', kind: 'phone', value: phone }, ...(extra.handles ?? [])],
  hints: extra.hints,
});
const cards = (list: SeenContact[]) => twin.sources.addPeople({ kind: 'test_cards', label: 'Test cards' }, list);
const chatWith = (title: string, theirs = 'hello') =>
  twin.sources.add(
    files.write(
      `WhatsApp Chat with ${title}.txt`,
      waExport([
        [title, theirs],
        ['Dayo Bello', 'hi'],
      ]),
    ),
  );
const names = () =>
  twin.people
    .list()
    .people.map(person => person.name)
    .sort();

describe('handles', () => {
  it('writes one number one way', () => {
    expect(normalizePhone('0800 555 0101', '234')).toBe('+2348005550101');
    expect(normalizePhone('+234 (800) 555-0101')).toBe('+2348005550101');
    expect(normalizePhone('2348005550101', '234')).toBe('+2348005550101');
    expect(normalizePhone('Ada Obi')).toBeNull();
    expect(normalizePhone('12')).toBeNull();
  });

  it('knows a username made from a name', () => {
    expect(usernameFromName('tunde_kareem', ['tunde', 'kareem'])).toBe('full');
    expect(usernameFromName('tundekareem', ['tunde', 'kareem'])).toBe('full');
    expect(usernameFromName('tunde_k', ['tunde', 'kareem'])).toBe('full');
    expect(usernameFromName('tunde99', ['tunde', 'kareem'])).toBe('partial');
    // A shared surname is a family, not a person
    expect(usernameFromName('bisikareem', ['tunde', 'kareem'])).toBeNull();
    expect(usernameFromName('coolguy', ['tunde', 'kareem'])).toBeNull();
  });

  it('hears a handle only when the person says it is theirs', () => {
    expect(statedHandle('my ig is @tunde_k')).toEqual({ platform: 'instagram', username: 'tunde_k' });
    expect(statedHandle('follow @brightline on ig')).toBeNull();
  });
});

describe('who is the same person', () => {
  it('joins a card and a chat saved under the card’s name, and a number seen twice', async () => {
    cards([card('Ada Obi', '0800 555 0101'), card('Ada Work Line', '+234 800 555 0101')]);
    expect(names()).toEqual(['Ada Obi']);
    await chatWith('Ada Obi');
    const [ada] = twin.people.list().people;
    expect(twin.people.list().total).toBe(1);
    expect(ada.handles.map(handle => handle.platform).sort()).toEqual(['contacts', 'contacts', 'contacts', 'whatsapp']);
    expect(twin.people.questions()).toEqual([]);
  });

  it('keeps two cards with one name apart, and asks', () => {
    cards([card('Tunde', '0800 555 0111'), card('Tunde', '0800 555 0222')]);
    expect(twin.people.list().total).toBe(2);
    const [question] = twin.people.questions();
    expect(question.signals).toEqual(['same_card_name']);
    twin.people.answer(question.id, 'same');
    expect(twin.people.list().total).toBe(1);
    expect(twin.people.list().people[0].handles.filter(handle => handle.kind === 'name')).toHaveLength(1);
  });

  it('asks about a first name against a full name, and never again after "different"', async () => {
    cards([card('Chidi Okafor', '0800 555 0333')]);
    files.write(
      'ig/messages/inbox/chidi_1/message_1.json',
      JSON.stringify({
        participants: [{ name: 'Chidi' }, { name: 'Dayo Bello' }],
        messages: [{ sender_name: 'Chidi', timestamp_ms: 1767600000000, content: 'yo' }],
      }),
    );
    await twin.sources.add(`${files.dir}/ig`);
    expect(twin.people.list().total).toBe(2);
    const [question] = twin.people.questions();
    expect(question.signals).toEqual(['same_first_name']);
    twin.people.answer(question.id, 'different');
    cards([card('Chidi Okafor', '0800 555 0333')]);
    await twin.sources.add(`${files.dir}/ig`);
    expect(twin.people.questions()).toEqual([]);
    expect(twin.people.list().total).toBe(2);
    // The user can still join them by hand, and that outranks the earlier answer
    const [a, b] = twin.people.list().people;
    twin.people.merge(a.id, b.id);
    expect(twin.people.list().total).toBe(1);
  });

  it('does not take two people with different saved names for one because the names look alike', () => {
    cards([card('Zainab N', '0800 555 0401'), card('Zainab O', '0800 555 0402')]);
    expect(twin.people.list().total).toBe(2);
    expect(twin.people.questions()).toEqual([]);
  });

  it('joins on a handle the person stated, and unlink undoes it for good', async () => {
    files.write(
      'ig/connections/followers_and_following/followers_1.json',
      JSON.stringify([{ string_list_data: [{ value: 'the.real.funke' }] }]),
    );
    await twin.sources.add(`${files.dir}/ig`);
    await chatWith('Funke Lawal', 'my ig is @the.real.funke');
    expect(twin.people.list().total).toBe(1);
    const [funke] = twin.people.list().people;
    const username = funke.handles.find(handle => handle.kind === 'username')!;
    expect(username.how).toBe('stated');
    const { person, from } = twin.people.unlink(username.id);
    expect(person.handles).toHaveLength(1);
    expect(from.handles.map(handle => handle.kind)).toEqual(['name']);
    await chatWith('Funke Lawal', 'my ig is @the.real.funke');
    expect(twin.people.list().total).toBe(2);
  });

  it('keeps a host’s own people apart when only their names are known, and finds them again by the host’s id', () => {
    const ava = (hostId: string, name: string): SeenContact => ({ platform: 'ava', name, handles: [], hostId });
    twin.sources.addPeople({ kind: 'ava_people', label: 'Ava People' }, [ava('p1', 'Sam Ade'), ava('p2', 'Sam Ade')]);
    expect(twin.people.list().total).toBe(2);
    twin.sources.addPeople({ kind: 'ava_people', label: 'Ava People' }, [
      { ...ava('p1', 'Sam Ade'), handles: [{ platform: 'ava', kind: 'email', value: 'sam@example.com' }] },
    ]);
    expect(twin.people.list().total).toBe(2);
    expect(twin.people.resolve('sam@example.com')).toMatchObject({ person: { avaId: 'p1' } });
    expect(twin.people.resolve('Sam Ade')).toHaveProperty('candidates');
  });

  it('places people in a group from their name, their card and how the user writes to them', async () => {
    cards([
      card('Mummy', '0800 555 0501'),
      card('Ngozi Eze', '0800 555 0502', { hints: ['org: Brightline Works'] }),
      card('Bisi Customer', '0800 555 0503'),
    ]);
    const groups = Object.fromEntries(twin.people.list().people.map(person => [person.name, person.group]));
    expect(groups).toEqual({ Mummy: 'family', 'Ngozi Eze': 'work', 'Bisi Customer': 'customer' });
    const mum = twin.people.list().people.find(person => person.name === 'Mummy')!;
    expect(twin.people.setGroup(mum.id, 'friend')).toMatchObject({ group: 'friend', groupBy: 'user' });
    twin.voice.rebuild();
    expect(twin.people.get(mum.id).group).toBe('friend');
  });
});
