import { describe, expect, it } from 'vitest';
import {
  CLOUD_SEES,
  addedLine,
  ago,
  appName,
  basisLine,
  candidateLine,
  copiedLine,
  freshLine,
  heldMark,
  keptLine,
  neverLine,
  learnedLine,
  noDraftLine,
  personLine,
  questionLine,
  quizLine,
  scopeName,
  sensitiveLine,
  sourceLine,
  versionLine,
  waitingKind,
  waitingTitle,
  whyLine,
  writerLine,
} from '../views/twin/twin-text';

/** The Twin page's words. Every name here is made up. */

const settings = {
  enabled: true,
  autoImport: false,
  cloudDrafts: false,
  hostPeople: true,
  myNames: [],
  dialCode: '',
};
const counts = { sources: 1, people: 3, conversations: 3, messages: 40, mine: 21, pairs: 12, questions: 0 };
const person = (over: Record<string, unknown> = {}) => ({
  id: 1,
  name: 'Kemi Ade',
  group: 'friend' as const,
  never: false,
  covered: false,
  mine: 12,
  theirs: 10,
  lastAt: null,
  handles: [{ platform: 'WhatsApp', kind: 'phone', display: '+234 800 555 0101' }],
  ...over,
});

describe('the Twin page’s words', () => {
  it('says what it learned from, or what to do first', () => {
    const model = { version: 2, builtAt: 0, messages: 21 };
    expect(learnedLine({ settings: { ...settings, enabled: false }, counts, model } as never)).toMatch(/^Off\./);
    expect(learnedLine({ settings, counts: { ...counts, mine: 0 }, model: null } as never)).toContain(
      'nothing learned yet',
    );
    expect(learnedLine({ settings, counts, model } as never)).toBe(
      'Learned from 21 messages of yours to 3 people. Style version 2.',
    );
    // Messages read, no style made yet: never "nothing learned" above a filled "How you write" (#352)
    expect(learnedLine({ settings, counts, model: null } as never)).toBe(
      'Learned from 21 messages of yours to 3 people.',
    );
  });

  it('describes a source and when it was read', () => {
    const base = { id: 1, label: 'chats.zip', cloud: false, error: null, conversations: 2, messages: 30, mine: 1 };
    const now = 10 * 3_600_000;
    expect(
      sourceLine({ ...base, kind: 'whatsapp_export', status: 'ok', readAt: now - 2 * 3_600_000 } as never, now),
    ).toBe('WhatsApp export · 2 chats, 1 message of yours · read 2 h ago');
    expect(
      sourceLine({ ...base, kind: 'instagram', status: 'failed', error: 'not a zip', readAt: null } as never, now),
    ).toBe('Instagram export · Could not read it: not a zip');
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now - 26 * 3_600_000, now)).toBe('yesterday');
  });

  it('sums up what adding exports did', () => {
    expect(addedLine({ chats: 2, mine: 31, failed: [], questions: 1, read: 1 })).toBe(
      'Read 2 chats with 31 messages of yours. 1 question for you under People.',
    );
    expect(addedLine({ chats: 0, mine: 0, failed: [], questions: 0, read: 1 })).toBe('Read it. Nothing new in it.');
    expect(addedLine({ chats: 0, mine: 0, failed: ['That is not a chat export.'], questions: 0, read: 1 })).toBe(
      'Could not read 1 file: That is not a chat export.',
    );
  });

  it('asks about two people in plain words, with the reason', () => {
    const question = {
      id: 7,
      a: person(),
      b: person({ id: 2, name: 'Kemi A', handles: [{ platform: 'Instagram', kind: 'username', display: '@kemi.a' }] }),
      why: ['a username made of the name'],
    };
    expect(questionLine(question as never)).toBe(
      'Is Kemi Ade (+234 800 555 0101) on WhatsApp the same person as Kemi A (@kemi.a) on Instagram?',
    );
    expect(whyLine(question as never)).toBe('Asked because of a username made of the name.');
    expect(personLine(person() as never)).toBe('WhatsApp · 12 messages from you');
    expect(personLine(person({ handles: [], mine: 0 }) as never)).toBe('No app yet');
  });

  it('is honest about a quiz score from a few rounds', () => {
    expect(quizLine({ asked: 0, fooled: 0, rate: null, low: null, high: null })).toBe('No rounds yet.');
    expect(quizLine({ asked: 4, fooled: 2, rate: 0.5, low: 0.15, high: 0.85 })).toBe(
      'It fooled you 2 of 4 times. Play 6 more for a number worth trusting.',
    );
    expect(quizLine({ asked: 20, fooled: 9, rate: 0.45, low: 0.26, high: 0.66 })).toContain(
      '(45%; with this many rounds, the truth is between 26% and 66%)',
    );
  });

  it('says who writes a draft and what a cloud model would see', () => {
    expect(writerLine('none', false)).toContain('No model is used');
    expect(writerLine('cloud', false)).toContain('Your cloud model sees nothing');
    expect(writerLine('cloud', true)).toContain('only for chats from the sources you opened to it under “Teach it”');
    expect(writerLine('local', true)).toContain('at an address on this Mac');
    expect(CLOUD_SEES).toContain('short phrases you use with everyone');
    expect(neverLine({ never: true, covered: false })).toContain('Ava never writes as you to them');
    expect(neverLine({ never: true, covered: true })).toContain('until you answer the question');
    expect(neverLine({ never: false, covered: false })).toBe('');
    // Everything that leaves, named: the person's name and the chat's last messages too
    expect(CLOUD_SEES).toContain('the name of the person');
    expect(CLOUD_SEES).toContain('the last messages of that chat (theirs and yours)');
    // "Stays on this Mac" is only said while it is true
    expect(keptLine('cloud', false)).toContain('stays on this Mac');
    expect(keptLine('local', true)).toContain('stays on this Mac');
    expect(keptLine(null, false)).toContain('stays on this Mac');
    expect(keptLine('cloud', true)).not.toContain('stays on this Mac');
    expect(keptLine('cloud', true)).toContain('your cloud model is sent what a draft needs');
    expect(candidateLine({ predictor: 'retrieval' }, 'cloud')).toBe('What you said before, in a moment like this');
    expect(candidateLine({ predictor: 'styled' }, 'cloud')).toContain('cloud model');
    expect(candidateLine({ predictor: 'styled' }, 'local')).toContain('on this Mac');
  });

  it('explains a missing draft and marks a sensitive one', () => {
    expect(noDraftLine('never_twin')).toContain('does not write as you to this person');
    expect(noDraftLine('nothing_similar')).toContain('it learns it');
    expect(sensitiveLine(null)).toBeNull();
    expect(sensitiveLine('money')).toContain('about money');
  });

  it('names a scope and says when a card leans on a wider one', () => {
    expect(scopeName('all')).toBe('Everyone');
    expect(scopeName('group:work')).toBe('Work');
    expect(scopeName('person:1', [person()] as never)).toBe('Kemi Ade');
    expect(basisLine({ messages: 40, basis: 'person:1' }, 'person:1')).toBe('From 40 messages of yours here.');
    expect(basisLine({ messages: 3, basis: 'group:friend' }, 'person:1')).toBe(
      'From 3 messages of yours here. That is few, so it leans on how you write to friends.',
    );
    expect(
      versionLine({ messages: 21, note: 'first read' }, { drafts: 4, used: 2, edited: 1, rejected: 1, notMe: 0 }),
    ).toBe('21 messages · first read · 3 of 4 drafts used');
    expect(
      versionLine({ messages: 21, note: '' }, { drafts: 4, used: 2, edited: 1, rejected: 1, notMe: 0, seen: 2 }),
    ).toBe('21 messages · 3 of 4 drafts used · 2 read from what you sent');
  });
});

describe('when the Twin page reads its lists again', () => {
  const held = (over: Record<string, unknown> = {}) =>
    heldMark({ counts, model: { version: 2, builtAt: 0, messages: 21 }, sources: [{}], ...over } as never);

  it('keeps one mark while nothing the twin holds has changed', () => {
    expect(held()).toBe(held());
    // Pairs are counted lazily: not a change he made
    expect(held({ counts: { ...counts, pairs: 0 } })).toBe(held());
  });

  it('changes the mark when an export is read or removed, people change, or the style is built again', () => {
    expect(held({ counts: { ...counts, mine: 22 } })).not.toBe(held());
    expect(held({ counts: { ...counts, people: 2 } })).not.toBe(held());
    expect(held({ counts: { ...counts, questions: 1 } })).not.toBe(held());
    expect(held({ model: { version: 3, builtAt: 0, messages: 21 } })).not.toBe(held());
    expect(held({ model: null })).not.toBe(held());
    expect(held({ sources: [] })).not.toBe(held());
  });
});

describe('who is waiting, in words', () => {
  const now = new Date(2026, 11, 4, 12, 0).getTime();
  const hour = 3600_000;

  it('counts them, and names the step', () => {
    expect(waitingTitle(1)).toBe('1 person is waiting on you');
    expect(waitingTitle(3)).toBe('3 people are waiting on you');
    expect(waitingKind({ kind: 'reply', to: null })).toBe('Waiting for your reply');
    expect(waitingKind({ kind: 'follow_up', to: null })).toBe('Follow up');
    expect(waitingKind({ kind: 'move_app', to: 'instagram' })).toBe('Try Instagram');
    expect(appName('whatsapp')).toBe('WhatsApp');
    expect(appName('signal')).toBe('Signal');
  });

  it('promises to learn from what he sends only for a draft that answers someone', () => {
    expect(copiedLine(true)).toMatch(/Nothing was sent.*learns from what you really sent/);
    expect(copiedLine(false)).toBe('Copied. Nothing was sent.');
  });

  it('says so when the chat was last read long enough ago that he may have answered', () => {
    expect(freshLine({ readAt: now - hour }, now)).toBeNull();
    expect(freshLine({ readAt: now - 3 * 24 * hour }, now)).toBe(
      'Ava last read this chat 3 days ago: you may have answered since.',
    );
    expect(freshLine({ readAt: null }, now)).toMatch(/cannot say/);
  });
});
