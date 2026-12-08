import { describe, expect, it } from 'vitest';
import { parseAsk } from '../chat/AskCard';
import { calendarState, outcomeLabel, placeLabel, reasonsLine } from '../views/settings-permissions/text';

describe('Permissions in the window', () => {
  it('reads an ask note as a card: what Ava would do, with its inputs, and the code', () => {
    const text =
      'Ava asks before she does this:\nKeep a note, with:\n{"note":"likes tea"}\n\nReply YES 0420 to allow it, or NO 0420. The code works once, for 10 minutes.';
    expect(parseAsk(text)).toEqual({ action: 'Keep a note, with:\n{"note":"likes tea"}', code: '0420' });
    expect(parseAsk('Waiting for your click in the browser.')).toBeNull();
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
