import { describe, expect, it } from 'vitest';
import { askedBy, findByName, guessWorkspace, inQuietHours } from '../whatsapp/group-rules';

// When a message in a group asks Ava, quiet hours, a group by its name, and a workspace a group's name suggests.

const AVA = { ids: new Set(['2348011111111@c.us', '424242@lid']), ownAccount: false, own: ['her-1'] };
const facts = (text: string, extra: { mentions?: string[]; quotedId?: string | null } = {}) => ({
  text,
  mentions: extra.mentions ?? [],
  quotedId: extra.quotedId ?? null,
});

describe('a message asking Ava in a group', () => {
  it('knows an @mention of her by either id, @lid included', () => {
    expect(askedBy(facts('@424242 what time?', { mentions: ['424242@lid'] }), AVA)).toBe('mention');
    expect(askedBy(facts('@2348011111111 hi', { mentions: ['2348011111111@c.us'] }), AVA)).toBe('mention');
    // The words carry the @ but the list is missing: the digits of her @lid id are enough
    expect(askedBy(facts('@424242 still there?'), AVA)).toBe('mention');
  });

  it('does not take someone else’s mention for hers', () => {
    expect(askedBy(facts('@31313 hi', { mentions: ['31313@lid'] }), AVA)).toBeNull();
    expect(askedBy(facts('@4242420 hi'), AVA)).toBeNull();
  });

  it('hears her name as a word, never inside another one', () => {
    for (const text of ['Ava, what is the plan?', 'hey ava can you help', 'thanks @Ava!', 'AVA?']) {
      expect(askedBy(facts(text), AVA)).toBe('name');
    }
    for (const text of ['I write Java', 'the lava cooled', 'Avalanche risk today', 'avatar looks nice']) {
      expect(askedBy(facts(text), AVA)).toBeNull();
    }
  });

  it('hears a reply to one of her messages, and nothing else as asking her', () => {
    expect(askedBy(facts('and then?', { quotedId: 'her-1' }), AVA)).toBe('reply');
    expect(askedBy(facts('and then?', { quotedId: 'someone-else' }), AVA)).toBeNull();
    expect(askedBy(facts('see you all tomorrow'), AVA)).toBeNull();
  });

  it('on his own account, an @mention of the account is of him: only her name or a reply calls her', () => {
    const own = { ...AVA, ownAccount: true };
    expect(askedBy(facts('@424242 are you coming?', { mentions: ['424242@lid'] }), own)).toBeNull();
    expect(askedBy(facts('@424242 are you coming?'), own)).toBeNull();
    expect(askedBy(facts('Ava, summarise this'), own)).toBe('name');
    expect(askedBy(facts('more', { quotedId: 'her-1' }), own)).toBe('reply');
  });
});

describe('quiet hours', () => {
  const at = (hours: number, minutes = 0) => new Date(2026, 11, 13, hours, minutes).getTime();

  it('holds inside a window, also one past midnight, and never when none is set', () => {
    expect(inQuietHours(at(23), '22:00', '07:00')).toBe(true);
    expect(inQuietHours(at(6, 59), '22:00', '07:00')).toBe(true);
    expect(inQuietHours(at(7), '22:00', '07:00')).toBe(false);
    expect(inQuietHours(at(13), '12:00', '14:00')).toBe(true);
    expect(inQuietHours(at(15), '12:00', '14:00')).toBe(false);
    expect(inQuietHours(at(3), null, null)).toBe(false);
    expect(inQuietHours(at(3), '05:00', '05:00')).toBe(false);
  });
});

describe('a group by the name he said', () => {
  const groups = [{ name: 'Solar Team' }, { name: 'Solar Investors 2026' }, { name: 'Family' }, { name: 'Team lunch' }];

  it('finds the group he means, best first, without the words around a name', () => {
    expect(findByName(groups, 'the Solar team group').map(group => group.name)).toEqual([
      'Solar Team',
      'Solar Investors 2026',
      'Team lunch',
    ]);
    expect(findByName(groups, 'family chat')[0].name).toBe('Family');
    expect(findByName(groups, 'the cycling club')).toEqual([]);
    expect(findByName(groups, 'the group')).toEqual([]);
  });
});

describe('a workspace a group’s name suggests', () => {
  const workspaces = [
    { id: 'ws-solar', name: 'Solar', keywords: ['panels'] },
    { id: 'ws-home', name: 'Home', keywords: [] },
  ];

  it('suggests one only when exactly one workspace is named in it', () => {
    expect(guessWorkspace('Solar Team', workspaces)).toBe('ws-solar');
    expect(guessWorkspace('Panels supply chat', workspaces)).toBe('ws-solar');
    expect(guessWorkspace('Homework help', workspaces)).toBeNull();
    expect(guessWorkspace('Solar at home', workspaces)).toBeNull();
    expect(guessWorkspace('Book club', workspaces)).toBeNull();
  });
});
