import { describe, expect, it } from 'vitest';
import { alwaysAsks, configRefusal, rulesMayAnswer, runRefusal, UNATTENDED_ORIGINS, userAtComputer } from '../origins';

type Origin = 'user' | 'voice' | 'agent' | 'workflow' | 'brief' | 'whatsapp' | 'brain';
const KINDS = [
  'click',
  'fill',
  'send',
  'publish',
  'submit',
  'tool',
  'team',
  'workflow',
  'delete',
  'purchase',
  'permission',
] as const;

describe('rulesMayAnswer', () => {
  // Own chats at the computer: any kind while clean; once tainted, no kind at all
  it.each(['user', 'voice'] as Origin[])(
    '%s chat: a rule answers while clean, and never after outside content',
    origin => {
      for (const kind of KINDS) {
        expect(rulesMayAnswer({ origin }, kind)).toBe(true);
        expect(rulesMayAnswer({ origin, tainted: false }, kind)).toBe(true);
        expect(rulesMayAnswer({ origin, tainted: true }, kind)).toBe(false);
      }
      // No kind given, tainted: closed
      expect(rulesMayAnswer({ origin, tainted: true })).toBe(false);
      expect(rulesMayAnswer({ origin })).toBe(true);
    },
  );

  it("a chat with no origin counts as the user's", () => {
    expect(rulesMayAnswer({}, 'send')).toBe(true);
    expect(rulesMayAnswer({ tainted: true }, 'send')).toBe(false);
  });

  // Agent, routine, brief, WhatsApp: only when the starter said clean, and never once tainted
  it.each(['agent', 'workflow', 'brief', 'whatsapp', 'brain'] as Origin[])(
    '%s chat: no rule unless known clean',
    origin => {
      for (const kind of KINDS) {
        expect(rulesMayAnswer({ origin }, kind)).toBe(false);
        expect(rulesMayAnswer({ origin, tainted: true }, kind)).toBe(false);
        expect(rulesMayAnswer({ origin, tainted: false }, kind)).toBe(true);
      }
    },
  );

  it('fails closed for a chat that cannot be read', () => {
    for (const kind of KINDS) expect(rulesMayAnswer(undefined, kind)).toBe(false);
  });
});

// A task Ava Brain's model handed the browser (D7a): the model's words, so it runs like an agent's
describe("a 'brain' chat", () => {
  it('always asks, is not him at the computer, and cannot run or change agents', () => {
    const chat = { origin: 'brain' as const };
    expect(alwaysAsks(chat)).toBe(true);
    expect(userAtComputer(chat)).toBe(false);
    expect(runRefusal(chat, 'An agent')).not.toBeNull();
    expect(configRefusal(chat, 'An agent')).not.toBeNull();
    expect(UNATTENDED_ORIGINS.has('brain')).toBe(true);
  });
});
