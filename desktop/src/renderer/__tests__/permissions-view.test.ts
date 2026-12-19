import { describe, expect, it } from 'vitest';
import type { InteractionView } from '@protocol';
import { answered, questionOutcome, replyOf, startPicks } from '../chat/QuestionCard';
import { ASK_AGAIN, closesIn, outcomeText } from '../chat/AskCard';
import { chatRows, newRequests } from '../chat';
import type { ChatLine } from '../chat';
import {
  calendarState,
  outcomeLabel,
  placeLabel,
  reasonsLine,
  ruleEnds,
  ruleTarget,
  ruleUse,
  unsetBrowser,
} from '../views/settings-permissions/text';

describe('Permissions in the window', () => {
  it('shows "Use your browser" as chats only until he sets Always, so picking Always is a change he can make', () => {
    const tool = {
      name: 'use_browser',
      label: 'Use your browser',
      kind: 'act' as const,
      description: '',
      policy: 'always' as const,
      set: false,
      at: null,
      locked: false,
    };
    expect(unsetBrowser(tool)).toBe(true);
    expect(unsetBrowser({ ...tool, set: true, at: 1 })).toBe(false);
    expect(unsetBrowser({ ...tool, name: 'remember' })).toBe(false);
    expect(unsetBrowser({ ...tool, policy: 'ask' })).toBe(false);
  });

  const request = (over: Partial<InteractionView> = {}): InteractionView => ({
    id: 'int_aaaaaaaa01',
    kind: 'approval',
    origin: { kind: 'chat' },
    status: 'open',
    createdAt: 150,
    expiresAt: 150 + 600_000,
    settledAt: null,
    approval: { action: 'Keep a note, with:\n{"note":"likes tea"}', code: '0420', canAlways: true },
    answer: null,
    ...over,
  });
  const you = (at: number): ChatLine => ({ id: `y${at}`, role: 'you', text: 'hi', at });
  const askNote: ChatLine = { id: 'n1', role: 'note', tone: 'hold', text: 'Reply YES 0420', at: 151, ask: true };

  it('puts a kept request in its place by time, as a card in place of the ask’s words', () => {
    const rows = chatRows([you(100), askNote, you(200)], [request()]);
    expect(rows.map(row => (row.kind === 'request' ? row.request.id : row.line.id))).toEqual([
      'y100',
      'int_aaaaaaaa01',
      'y200',
    ]);
    // Asked after the newest line: the card comes last
    expect(chatRows([you(100)], [request({ createdAt: 500 })]).at(-1)).toMatchObject({ kind: 'request' });
  });

  it('keeps the ask as a plain note when Ava Brain keeps no records (an older one)', () => {
    const rows = chatRows([you(100), askNote], null);
    expect(rows).toEqual([
      { kind: 'line', line: you(100), index: 0 },
      { kind: 'line', line: askNote, index: 1 },
    ]);
  });

  it('says what became of a request, so the card reads the same after a reload', () => {
    const at = 1_000;
    expect(outcomeText(request({ status: 'answered', answer: { via: 'window', choice: 'once', at } }))).toBe(
      'You allowed it once.',
    );
    expect(outcomeText(request({ status: 'answered', answer: { via: 'window', choice: 'always', at } }))).toMatch(
      /always.*Settings › Permissions/,
    );
    expect(outcomeText(request({ status: 'denied', answer: { via: 'typed-code', choice: 'deny', at } }))).toBe(
      'You said no.',
    );
    expect(outcomeText(request({ status: 'expired', settledAt: at }))).toMatch(/^Ran out at .*Nothing was done\.$/);
    expect(outcomeText(request({ status: 'withdrawn' }))).toMatch(/Nothing was done/);
  });

  it('says what a job answer and a site rule did, in plain words', () => {
    const at = 1_000;
    expect(outcomeText(request({ status: 'answered', answer: { via: 'window', choice: 'job', at } }))).toBe(
      'You allowed it until Ava finished that answer.',
    );
    const rule = {
      tool: 'read_web_page',
      label: 'Read a web page',
      scope: 'example.com',
      createdAt: 0,
      uses: 0,
      expiresAt: null as number | null,
    };
    expect(ruleUse({ ...rule, lastUsedAt: null })).toBe('Not used yet');
    expect(ruleUse({ ...rule, uses: 1, lastUsedAt: 86_400_000 * 9.5 }, 86_400_000 * 10)).toBe(
      'Used 1 time, last today',
    );
    expect(ruleUse({ ...rule, uses: 4, lastUsedAt: 0 }, 86_400_000 * 3)).toBe('Used 4 times, last 3 days ago');
    expect(reasonsLine({ job: 2 })).toBe('2 went ahead: allowed for that job');
    // A rule ends on its own (#169), and a rule for every use reads so
    expect(ruleEnds({ ...rule, lastUsedAt: null, expiresAt: 86_400_000 * 30 }, 0)).toBe('Ends in 30 days');
    expect(ruleEnds({ ...rule, lastUsedAt: null, expiresAt: 1000 }, 0)).toBe('Ends today');
    expect(ruleTarget({ ...rule, lastUsedAt: null, scope: '*' })).toBe('Every time');
    expect(reasonsLine({ protected: 1, unconfirmed: 2 })).toBe(
      '1 blocked: a protected file or folder · 2 blocked: a setting change you did not confirm',
    );
  });

  it('counts down only in the last two minutes of an open request', () => {
    const open = request({ createdAt: 0, expiresAt: 600_000 });
    expect(closesIn(open, 400_000)).toBeNull();
    expect(closesIn(open, 500_000)).toBe('Closes in 1:40');
    expect(closesIn(open, 599_100)).toBe('Closes in 0:01');
    expect(closesIn(open, 600_000)).toBeNull();
    expect(closesIn(request({ status: 'expired', expiresAt: 600_000 }), 500_000)).toBeNull();
  });

  it('asks again with a fixed sentence: nothing a model wrote comes back as his words', () => {
    expect(ASK_AGAIN).toBe('Please try that again. Your last request ran out before I answered.');
  });

  it('tells him once of a request that opened while the window was not in front', () => {
    const told = new Set<string>();
    const open = request();
    expect(newRequests([open], told, false).map(item => item.id)).toEqual(['int_aaaaaaaa01']);
    expect(newRequests([open], told, false)).toEqual([]);
    // In front: the card tells him, and it is not announced later either
    const other = request({ id: 'int_aaaaaaaa02' });
    expect(newRequests([other], told, true)).toEqual([]);
    expect(newRequests([other], told, false)).toEqual([]);
    expect(newRequests([request({ id: 'int_aaaaaaaa03', status: 'expired' })], told, false)).toEqual([]);
    expect(newRequests(null, told, false)).toEqual([]);
    // What already waited when the chat was first read is not news
    const waiting = request({ id: 'int_aaaaaaaa04' });
    expect(newRequests([waiting], told, false, true)).toEqual([]);
    expect(newRequests([waiting], told, false)).toEqual([]);
  });

  it('says what happened and where, in plain words', () => {
    const entry = {
      id: 1,
      at: 1,
      conversation: 'wa:owner',
      tool: 'remember',
      summary: '',
      outcome: 'allowed-once',
      reason: null,
    };
    expect(outcomeLabel(entry)).toBe('You allowed it once');
    expect(placeLabel('wa:owner')).toBe('WhatsApp');
    expect(placeLabel('dc_abc')).toBe('Ava window');
    expect(placeLabel('job:job_12345678')).toBe('A job');
    expect(calendarState('not_determined')).toBe('not-determined');
    expect(calendarState('write_only')).toBe('denied');
  });

  it('says why calls went as they did, from counts only (#176)', () => {
    expect(reasonsLine({})).toBeNull();
    expect(reasonsLine({ asked: 3, rule: 12, tainted: 1, unknown: 4 })).toBe(
      '12 went ahead on your Always allow · 3 asked you first · 1 not done: read outside content',
    );
  });
});

describe('Question card (docs/agent-ui/spec.md §3.3)', () => {
  const asked = (over: Record<string, unknown> = {}): InteractionView => ({
    id: 'int_aaaaaaaa09',
    kind: 'question',
    origin: { kind: 'chat' },
    status: 'open',
    createdAt: 1000,
    expiresAt: 601_000,
    settledAt: null,
    answer: null,
    question: {
      questions: [
        {
          header: 'Day',
          question: 'Which day?',
          multiSelect: false,
          recommended: true,
          options: [
            { label: 'Tuesday', description: '' },
            { label: 'Friday', description: '' },
          ],
        },
        {
          header: 'Also',
          question: 'What else?',
          multiSelect: true,
          recommended: true,
          options: [
            { label: 'Tea', description: '' },
            { label: 'Cake', description: '' },
          ],
        },
      ],
    },
    ...over,
  });

  it('preselects the first choice only where Ava recommends it, and never for pick-many', () => {
    expect(startPicks(asked()).map(pick => pick.picked)).toEqual([[0], []]);
  });

  it('counts a question as answered by a choice, or by Other with words', () => {
    expect(answered({ picked: [1], other: false, text: '' })).toBe(true);
    expect(answered({ picked: [], other: false, text: '' })).toBe(false);
    expect(answered({ picked: [], other: true, text: '  ' })).toBe(false);
    expect(answered({ picked: [], other: true, text: 'Sunday' })).toBe(true);
    // Other ticked but left empty does not undo the choices he picked
    expect(answered({ picked: [0], other: true, text: '' })).toBe(true);
  });

  it('sends his picks by place, and Other only when ticked', () => {
    expect(
      replyOf([
        { picked: [1], other: false, text: 'left over' },
        { picked: [1, 0], other: true, text: ' Biscuits ' },
      ]),
    ).toEqual([{ picked: [1] }, { picked: [0, 1], other: 'Biscuits' }]);
  });

  it('says what became of it', () => {
    expect(questionOutcome(asked({ status: 'skipped' }))).toBe('You skipped this.');
    expect(questionOutcome(asked({ status: 'answered' }))).toBe('You answered.');
    expect(questionOutcome(asked({ status: 'expired', settledAt: 601_000 }))).toMatch(
      /^Ran out at .*without an answer\.$/,
    );
    expect(questionOutcome(asked({ status: 'withdrawn' }))).toBe('Ava stopped before you answered.');
  });
});
